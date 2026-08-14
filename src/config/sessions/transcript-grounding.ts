// Grounding pass for replayed assistant transcript text.
//
// A model can fabricate a media reference: it invents an absolute path under
// the managed media dir and then "describes" the attachment as if it were
// real. Replaying that text into later prompts makes the fabrication
// self-reinforcing. Legitimate inbound media never reaches prompts as a raw
// absolute path (media-note.ts normalizes managed refs to media://inbound/...),
// so an absolute managed-media path inside assistant text that does not
// resolve to a regular file is fabricated -- or expired, which is equally
// unusable. Redact only
// the path token and keep the surrounding prose; paths outside the managed
// media dir (code paths, host paths) are out of scope so ordinary technical
// conversation is never touched.
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { isPathInside } from "../../infra/path-guards.js";
import { resolveMediaStoreDir } from "../../media/store-paths.js";

// Test files assert the literal directly; keeping this module-local avoids
// an unused production export (knip --production).
const UNGROUNDED_MEDIA_PLACEHOLDER = "[unverified media reference removed]";

// Characters that end a path token inside prose. Mirrors how paths are
// commonly delimited in model output: whitespace, quotes, brackets, and the
// backtick of inline code spans.
const PATH_TOKEN_END = /[\s"'`<>)\]}]/;

// Sentence punctuation terminates an exact root token but remains outside the
// replacement. Descendant tokens consume it first, then trim it below, which
// preserves the same authored bytes for both token shapes.
const PATH_TRAILING_PUNCTUATION = /[.,;:!?]/;
// Periods are valid and common inside filenames, but the remaining sentence
// punctuation is a stronger prose boundary than a path character.
const PATH_DESCENDANT_PUNCTUATION = /[,;:!?]/;

type GroundingOptions = {
  /** Managed media root; defaults to the configured media store dir. */
  mediaDir?: string;
  /** Grounding probe (regular-file check), injectable for tests. */
  exists?: (candidate: string) => boolean;
  /** Filesystem case semantics; injectable for cross-platform tests. */
  caseInsensitivePaths?: boolean;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function managedRootRegExpSource(root: string): string {
  // A filesystem-equivalent `./` segment (or redundant separator) can appear
  // between any root component. Match that spelling before containment and
  // the file probe evaluate the authored candidate.
  return root.split("/").map(escapeRegExp).join("/+(?:\\./)*");
}

function isProsePunctuationBoundary(text: string, index: number): boolean {
  if (!PATH_TRAILING_PUNCTUATION.test(text.charAt(index))) {
    return false;
  }
  const next = text.charAt(index + 1);
  return next === "" || PATH_TOKEN_END.test(next);
}

// Grounded means "usable attachment": mirror the media store contract
// (openMediaStore opens root-scoped with symlinks:"reject" and returns a
// realPath), so a directory, special file, or symlink at the path is redacted.
// lstat on the leaf keeps a final-component symlink from laundering the ref via
// its target. Then require the leaf's PARENT realpath to stay inside the media
// root's realpath, so an intermediate directory symlink (e.g. <mediaDir>/evil ->
// /outside) cannot redirect the probe to an outside regular file and preserve a
// fabricated ref. realpath canonicalizes the macOS /var -> /private/var twin
// identically for root and candidate, so legitimate paths under the real media
// root stay grounded. Never throws; replay must not break.
function isGroundedRegularFile(candidate: string, mediaRootReal: string | null): boolean {
  try {
    if (!lstatSync(candidate, { throwIfNoEntry: false })?.isFile()) {
      return false;
    }
    if (!mediaRootReal) {
      return false;
    }
    const parentReal = realpathSync(path.dirname(candidate));
    return isPathInside(mediaRootReal, parentReal);
  } catch {
    return false;
  }
}

// Windows model output spells managed paths with backslashes. Matching runs on
// backslash-normalized copies (1:1 char mapping keeps indexes aligned with the
// original text), which also keeps the win32 branch exercisable on POSIX CI.
function normalizeSeparators(value: string): string {
  return value.replaceAll("\\", "/");
}

// Managed paths can use either the configured root spelling or its canonical
// realpath (including macOS's /var -> /private/var twin). Match all aliases so
// a symlinked state/config root cannot move fabricated refs outside the scan.
function managedMediaRoots(mediaDir: string, mediaRootReal: string | null): string[] {
  const roots = new Set<string>();
  for (const candidate of [mediaDir, mediaRootReal]) {
    if (!candidate) {
      continue;
    }
    const resolved = normalizeSeparators(candidate).replace(/\/+$/, "");
    roots.add(resolved);
    if (resolved.startsWith("/private/var/")) {
      roots.add(resolved.slice("/private".length));
    } else if (resolved.startsWith("/var/")) {
      roots.add(`/private${resolved}`);
    }
  }
  // Longest first so /private/var/... is consumed by its own root before the
  // bare /var/... twin can substring-match inside it.
  return [...roots].toSorted((a, b) => b.length - a.length);
}

// A root match must start a path token: the preceding character (if any) must
// not itself be part of a longer path or word, or /var/... would match inside
// /private/var/... and prose like "supervar/state" would false-positive.
function isPathTokenStart(text: string, index: number): boolean {
  if (index === 0) {
    return true;
  }
  return !/[\w./-]/.test(text.charAt(index - 1));
}

function findPathTokenEnd(text: string, start: number, enclosingQuote?: string): number {
  for (let i = start; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (enclosingQuote) {
      if (char === enclosingQuote) {
        return i;
      }
      continue;
    }
    if (PATH_TOKEN_END.test(char) || PATH_DESCENDANT_PUNCTUATION.test(char)) {
      return i;
    }
  }
  return text.length;
}

// Trailing sentence punctuation belongs to the prose, not the path.
function trimTrailingPunctuation(token: string): string {
  return token.replace(/[.,;:!?]+$/, "");
}

function enclosingQuoteAt(text: string, tokenStart: number): string | undefined {
  const preceding = text.charAt(tokenStart - 1);
  return preceding === '"' || preceding === "'" || preceding === "`" ? preceding : undefined;
}

function isWindowsStylePath(value: string): boolean {
  return /^[a-z]:\//i.test(value) || value.startsWith("//");
}

function normalizePathForContainment(value: string): string {
  return path.posix.normalize(normalizeSeparators(value));
}

function findManagedRootForCandidate(params: {
  candidate: string;
  roots: string[];
  hostCaseInsensitive: boolean;
}): { exactRoot: boolean } | undefined {
  const normalizedCandidate = normalizePathForContainment(params.candidate);
  for (const root of params.roots) {
    const normalizedRoot = normalizePathForContainment(root);
    const caseInsensitive = isWindowsStylePath(root) || params.hostCaseInsensitive;
    const containmentRoot = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot;
    const containmentCandidate = caseInsensitive
      ? normalizedCandidate.toLowerCase()
      : normalizedCandidate;
    if (isPathInside(containmentRoot, containmentCandidate)) {
      return { exactRoot: containmentCandidate === containmentRoot };
    }
  }
  return undefined;
}

// Literal root matching is necessary for managed roots containing spaces, but
// normalized aliases can hide that spelling behind `..`. Scan unquoted
// absolute tokens separately, normalize them, then apply the same containment
// and regular-file policy.
function redactNormalizedAbsoluteCandidates(params: {
  text: string;
  roots: string[];
  hostCaseInsensitive: boolean;
  exists: (candidate: string) => boolean;
}): string {
  const searchText = normalizeSeparators(params.text);
  const absoluteStartPattern = /(?<![\w./-])(?:[a-z]:\/+|\/+)/gi;
  let match: RegExpExecArray | null;
  let rebuilt = "";
  let cursor = 0;
  let changed = false;
  while ((match = absoluteStartPattern.exec(searchText)) !== null) {
    const tokenStart = match.index;
    if (tokenStart < cursor || !isPathTokenStart(searchText, tokenStart)) {
      continue;
    }
    const enclosingQuote = enclosingQuoteAt(searchText, tokenStart);
    const scannedEnd = findPathTokenEnd(searchText, tokenStart + match[0].length, enclosingQuote);
    const scannedToken = params.text.slice(tokenStart, scannedEnd);
    const token = enclosingQuote ? scannedToken : trimTrailingPunctuation(scannedToken);
    const tokenEnd = tokenStart + token.length;
    const managed = findManagedRootForCandidate({
      candidate: token,
      roots: params.roots,
      hostCaseInsensitive: params.hostCaseInsensitive,
    });
    if (!managed) {
      continue;
    }
    // `/media.jpg` is a sibling filename, not the media root followed by
    // punctuation. Exact-root punctuation needs a visible prose boundary.
    if (
      managed.exactRoot &&
      PATH_TRAILING_PUNCTUATION.test(searchText.charAt(tokenEnd)) &&
      !isProsePunctuationBoundary(searchText, tokenEnd)
    ) {
      continue;
    }
    if (!managed.exactRoot && params.exists(token)) {
      continue;
    }
    rebuilt += params.text.slice(cursor, tokenStart) + UNGROUNDED_MEDIA_PLACEHOLDER;
    cursor = tokenEnd;
    changed = true;
  }
  return changed ? rebuilt + params.text.slice(cursor) : params.text;
}

/**
 * Redacts absolute managed-media paths in assistant-authored text that do not
 * resolve to a real file. Returns the input unchanged (same reference) when
 * nothing needs redacting so callers can cheaply detect no-ops.
 */
export function redactUngroundedMediaRefs(text: string, options: GroundingOptions = {}): string {
  if (!text.includes("/") && !text.includes("\\")) {
    return text;
  }
  const mediaDir = options.mediaDir ?? resolveMediaStoreDir();
  // path.win32.isAbsolute accepts POSIX ("/x"), drive ("C:\x"), and UNC
  // shapes, so the guard behaves identically on every host platform.
  if (!mediaDir || !path.win32.isAbsolute(mediaDir)) {
    return text;
  }
  // Canonical media root for the default probe: realpath so an intermediate-dir
  // symlink escape is caught and the macOS /var -> /private/var twin still
  // matches. null when the dir does not resolve on disk, in which case nothing
  // can be grounded and every managed-media token is redacted.
  let mediaRootReal: string | null = null;
  try {
    mediaRootReal = realpathSync(mediaDir);
  } catch {
    mediaRootReal = null;
  }
  const exists =
    options.exists ?? ((candidate: string) => isGroundedRegularFile(candidate, mediaRootReal));
  const hostCaseInsensitive =
    options.caseInsensitivePaths ?? (process.platform === "darwin" || process.platform === "win32");
  const roots = managedMediaRoots(mediaDir, mediaRootReal);
  let result = redactNormalizedAbsoluteCandidates({
    text,
    roots,
    hostCaseInsensitive,
    exists,
  });
  for (const root of roots) {
    // Match against the separator-normalized copy; slice tokens from the
    // original so redaction and fs probes see the authored spelling.
    const searchText = normalizeSeparators(result);
    const caseInsensitive = isWindowsStylePath(root) || hostCaseInsensitive;
    // Default macOS and Windows filesystems resolve path casing
    // case-insensitively. Root matching and containment must agree so casing
    // can neither bypass grounding nor push a real file outside its root.
    const rootPattern = new RegExp(managedRootRegExpSource(root), caseInsensitive ? "gi" : "g");
    let match: RegExpExecArray | null;
    let rebuilt = "";
    let cursor = 0;
    let changed = false;
    while ((match = rootPattern.exec(searchText)) !== null) {
      const tokenStart = match.index;
      if (tokenStart < cursor || !isPathTokenStart(searchText, tokenStart)) {
        continue;
      }
      const rootEnd = tokenStart + match[0].length;
      const afterRoot = searchText.charAt(rootEnd);
      const exactRootToken =
        afterRoot === "" ||
        PATH_TOKEN_END.test(afterRoot) ||
        isProsePunctuationBoundary(searchText, rootEnd);
      // A managed root is a token only when it is exact or starts a descendant.
      // Do not redact longer path/word prefixes such as "media-backup".
      if (afterRoot !== "/" && !exactRootToken) {
        continue;
      }
      // Delimiters inside the configured root (for example a state dir with a
      // space) are already part of the matched prefix. Scan only the suffix so
      // redaction cannot split the root and leave a fabricated path fragment.
      const enclosingQuote = enclosingQuoteAt(searchText, tokenStart);
      const tokenEnd = exactRootToken
        ? rootEnd
        : findPathTokenEnd(searchText, rootEnd, enclosingQuote);
      const scannedToken = result.slice(tokenStart, tokenEnd);
      const token = enclosingQuote ? scannedToken : trimTrailingPunctuation(scannedToken);
      const normalizedToken = normalizeSeparators(token);
      // A token can start with the managed-media root yet use ".." to resolve
      // OUTSIDE it (e.g. "<mediaDir>/../../etc/passwd"). exists() would then
      // probe a real file beyond the sandbox and wrongly preserve a fabricated
      // ref, so require the resolved path to stay contained in the root before
      // trusting the probe; an escaping token is redacted like any ungrounded one.
      // The managed root itself is a directory, never a usable attachment,
      // even if an injected probe claims otherwise.
      const containmentRoot = caseInsensitive ? root.toLowerCase() : root;
      const containmentToken = caseInsensitive ? normalizedToken.toLowerCase() : normalizedToken;
      const contained = !exactRootToken && isPathInside(containmentRoot, containmentToken);
      if (contained && exists(token)) {
        continue;
      }
      rebuilt += result.slice(cursor, tokenStart) + UNGROUNDED_MEDIA_PLACEHOLDER;
      cursor = tokenStart + token.length;
      changed = true;
    }
    if (changed) {
      result = rebuilt + result.slice(cursor);
    }
  }
  return result;
}
