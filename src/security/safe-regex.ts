// Performs lightweight safe-regex checks for user-supplied patterns.
import { expectDefined } from "@openclaw/normalization-core";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { alternativesMayOverlap, escapeRegExpLiteral } from "./safe-regex-alternation.js";
type QuantifierRead = {
  consumed: number;
  minRepeat: number;
  maxRepeat: number | null;
};

type TokenState = {
  containsRepetition: boolean;
  hasAmbiguousAlternation: boolean;
  minLength: number;
  maxLength: number;
  /** Source slice for simple tokens; used for sequential unbounded overlap. */
  signature: string | null;
};

type ParseFrame = {
  lastToken: TokenState | null;
  containsRepetition: boolean;
  containsAmbiguousAlternation: boolean;
  hasAlternation: boolean;
  hasOverlappingAlternative: boolean;
  alternativeSources: string[];
  branchStart: number;
  branchMinLength: number;
  branchMaxLength: number;
  altMinLength: number | null;
  altMaxLength: number | null;
  /**
   * Signature of an unbounded-quantified simple token waiting for an adjacent
   * sequential partner (a*a*). Cleared once non-adjacent material appears.
   */
  priorUnboundedSignature: string | null;
  /** True after exactly one token was emitted following priorUnboundedSignature. */
  sawTokenAfterPriorUnbounded: boolean;
};

type PatternToken =
  | { kind: "simple-token"; start: number; end: number }
  | { kind: "group-open"; contentStart: number }
  | { kind: "group-close"; start: number }
  | { kind: "alternation"; start: number; end: number }
  | { kind: "quantifier"; quantifier: QuantifierRead };

const SAFE_REGEX_CACHE_MAX = 256;
const SAFE_REGEX_TEST_WINDOW = 2048;
export type SafeRegexRejectReason = "empty" | "unsafe-nested-repetition" | "invalid-regex";

export type SafeRegexCompileResult =
  | {
      regex: RegExp;
      source: string;
      flags: string;
      reason: null;
    }
  | {
      regex: null;
      source: string;
      flags: string;
      reason: SafeRegexRejectReason;
    };

const safeRegexCache = new Map<string, SafeRegexCompileResult>();

function createParseFrame(branchStart = 0): ParseFrame {
  return {
    lastToken: null,
    containsRepetition: false,
    containsAmbiguousAlternation: false,
    hasAlternation: false,
    hasOverlappingAlternative: false,
    alternativeSources: [],
    branchStart,
    branchMinLength: 0,
    branchMaxLength: 0,
    altMinLength: null,
    altMaxLength: null,
    priorUnboundedSignature: null,
    sawTokenAfterPriorUnbounded: false,
  };
}

function addLength(left: number, right: number): number {
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return Number.POSITIVE_INFINITY;
  }
  return left + right;
}

function multiplyLength(length: number, factor: number): number {
  if (!Number.isFinite(length)) {
    return factor === 0 ? 0 : Number.POSITIVE_INFINITY;
  }
  return length * factor;
}

function recordAlternative(
  frame: ParseFrame,
  source: string,
  branchEnd: number,
  ignoreCase: boolean,
): void {
  const branchSource = source.slice(frame.branchStart, branchEnd);
  if (
    frame.alternativeSources.some((alternative) =>
      alternativesMayOverlap(alternative, branchSource, ignoreCase),
    )
  ) {
    frame.hasOverlappingAlternative = true;
  }
  frame.alternativeSources.push(branchSource);
  if (frame.altMinLength === null || frame.altMaxLength === null) {
    frame.altMinLength = frame.branchMinLength;
    frame.altMaxLength = frame.branchMaxLength;
    return;
  }
  frame.altMinLength = Math.min(frame.altMinLength, frame.branchMinLength);
  frame.altMaxLength = Math.max(frame.altMaxLength, frame.branchMaxLength);
}

function readGroupContentStart(source: string, index: number): number {
  if (source[index + 1] !== "?") {
    return index + 1;
  }
  const marker = source[index + 2];
  if (marker === ":" || marker === "=" || marker === "!") {
    return index + 3;
  }
  if (marker !== "<") {
    return index + 1;
  }
  if (source[index + 3] === "=" || source[index + 3] === "!") {
    return index + 4;
  }
  const nameEnd = source.indexOf(">", index + 3);
  return nameEnd === -1 ? index + 1 : nameEnd + 1;
}

function readQuantifier(source: string, index: number): QuantifierRead | null {
  const ch = source[index];
  const consumed = source[index + 1] === "?" ? 2 : 1;
  if (ch === "*") {
    return { consumed, minRepeat: 0, maxRepeat: null };
  }
  if (ch === "+") {
    return { consumed, minRepeat: 1, maxRepeat: null };
  }
  if (ch === "?") {
    return { consumed, minRepeat: 0, maxRepeat: 1 };
  }
  if (ch !== "{") {
    return null;
  }

  let i = index + 1;
  while (i < source.length && /\d/.test(source.charAt(i))) {
    i += 1;
  }
  if (i === index + 1) {
    return null;
  }

  const minRepeat = Number.parseInt(source.slice(index + 1, i), 10);
  let maxRepeat: number | null = minRepeat;
  if (source[i] === ",") {
    i += 1;
    const maxStart = i;
    while (i < source.length && /\d/.test(source.charAt(i))) {
      i += 1;
    }
    maxRepeat = i === maxStart ? null : Number.parseInt(source.slice(maxStart, i), 10);
  }

  if (source[i] !== "}") {
    return null;
  }
  i += 1;
  if (source[i] === "?") {
    i += 1;
  }
  if (maxRepeat !== null && maxRepeat < minRepeat) {
    return null;
  }

  return { consumed: i - index, minRepeat, maxRepeat };
}

function tokenizePattern(source: string): PatternToken[] {
  const tokens: PatternToken[] = [];
  let inCharClass = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];

    if (inCharClass) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === "]") {
        inCharClass = false;
      }
      continue;
    }

    if (ch === "\\") {
      const start = i;
      i += 1;
      tokens.push({ kind: "simple-token", start, end: i + 1 });
      continue;
    }

    if (ch === "[") {
      const start = i;
      inCharClass = true;
      // Consume class body so end index is correct; still emit one simple token.
      i += 1;
      while (i < source.length && inCharClass) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === "]") {
          inCharClass = false;
          i += 1;
          break;
        }
        i += 1;
      }
      tokens.push({ kind: "simple-token", start, end: i });
      i -= 1;
      continue;
    }

    if (ch === "(") {
      const contentStart = readGroupContentStart(source, i);
      tokens.push({ kind: "group-open", contentStart });
      i = contentStart - 1;
      continue;
    }

    if (ch === ")") {
      tokens.push({ kind: "group-close", start: i });
      continue;
    }

    if (ch === "|") {
      tokens.push({ kind: "alternation", start: i, end: i + 1 });
      continue;
    }

    const quantifier = readQuantifier(source, i);
    if (quantifier) {
      tokens.push({ kind: "quantifier", quantifier });
      i += quantifier.consumed - 1;
      continue;
    }

    tokens.push({ kind: "simple-token", start: i, end: i + 1 });
  }

  return tokens;
}

function sequentialUnboundedSignaturesOverlap(
  left: string,
  right: string,
  ignoreCase: boolean,
): boolean {
  // Sequential a*a* is about twin adjacent atoms. Equal source slices always
  // overlap. Distinct escapes/classes (e.g. \s vs \\) are not pure twins; other
  // paths cover nested groups and ambiguous alternation.
  if (left === right) {
    return true;
  }
  if (left === "." || right === ".") {
    return true;
  }
  // Single-char literals only (not escapes/classes): fold under `i` when set.
  if (
    left.length === 1 &&
    right.length === 1 &&
    left !== "\\" &&
    right !== "\\" &&
    !left.startsWith("[") &&
    !right.startsWith("[")
  ) {
    if (ignoreCase) {
      try {
        return new RegExp(`^${escapeRegExpLiteral(left)}$`, "iu").test(right);
      } catch {
        return true;
      }
    }
    return false;
  }
  return false;
}

function analyzeTokensForNestedRepetition(
  source: string,
  tokens: PatternToken[],
  ignoreCase: boolean,
): boolean {
  const frames: ParseFrame[] = [createParseFrame()];

  const emitToken = (token: TokenState) => {
    const frame = expectDefined(frames[frames.length - 1], "frames entry at frames.length 1");
    // Sequential a*a* only applies to adjacent simple tokens. A second emit after
    // an unbounded quantifier means intervening material (e.g. \. between classes).
    if (frame.priorUnboundedSignature !== null) {
      if (frame.sawTokenAfterPriorUnbounded) {
        frame.priorUnboundedSignature = null;
        frame.sawTokenAfterPriorUnbounded = false;
      } else {
        frame.sawTokenAfterPriorUnbounded = true;
      }
    }
    frame.lastToken = token;
    if (token.containsRepetition) {
      frame.containsRepetition = true;
    }
    if (token.hasAmbiguousAlternation) {
      frame.containsAmbiguousAlternation = true;
    }
    frame.branchMinLength = addLength(frame.branchMinLength, token.minLength);
    frame.branchMaxLength = addLength(frame.branchMaxLength, token.maxLength);
  };

  const emitSimpleToken = (signature: string | null) => {
    emitToken({
      containsRepetition: false,
      hasAmbiguousAlternation: false,
      minLength: 1,
      maxLength: 1,
      signature,
    });
  };

  for (const token of tokens) {
    if (token.kind === "simple-token") {
      emitSimpleToken(source.slice(token.start, token.end));
      continue;
    }

    if (token.kind === "group-open") {
      frames.push(createParseFrame(token.contentStart));
      continue;
    }

    if (token.kind === "group-close") {
      if (frames.length > 1) {
        const frame = frames.pop() as ParseFrame;
        if (frame.hasAlternation) {
          recordAlternative(frame, source, token.start, ignoreCase);
        }
        const groupMinLength = frame.hasAlternation
          ? (frame.altMinLength ?? 0)
          : frame.branchMinLength;
        const groupMaxLength = frame.hasAlternation
          ? (frame.altMaxLength ?? 0)
          : frame.branchMaxLength;
        emitToken({
          containsRepetition: frame.containsRepetition,
          // Only mark ambiguous when alternatives may actually overlap.
          // Disjoint unequal lengths such as (a|bc)+ are safe and must remain
          // accepted (compatibility with main; Claw P1 on schema ReDoS guards).
          hasAmbiguousAlternation:
            frame.containsAmbiguousAlternation ||
            (frame.hasAlternation && frame.hasOverlappingAlternative),
          minLength: groupMinLength,
          maxLength: groupMaxLength,
          signature: null,
        });
      }
      continue;
    }

    if (token.kind === "alternation") {
      const frame = expectDefined(frames[frames.length - 1], "frames entry at frames.length 1");
      frame.hasAlternation = true;
      recordAlternative(frame, source, token.start, ignoreCase);
      frame.branchStart = token.end;
      frame.branchMinLength = 0;
      frame.branchMaxLength = 0;
      frame.lastToken = null;
      frame.priorUnboundedSignature = null;
      frame.sawTokenAfterPriorUnbounded = false;
      continue;
    }

    const frame = expectDefined(frames[frames.length - 1], "frames entry at frames.length 1");
    const previousToken = frame.lastToken;
    if (!previousToken) {
      continue;
    }
    if (previousToken.containsRepetition) {
      return true;
    }
    if (previousToken.hasAmbiguousAlternation && token.quantifier.maxRepeat === null) {
      return true;
    }
    // Sequential unbounded overlap (a*a*$): only when the second unbounded simple
    // token is adjacent (one emit after the prior unbounded quantifier). Patterns
    // like [A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,} keep the separator between classes.
    if (
      token.quantifier.maxRepeat === null &&
      previousToken.signature !== null &&
      frame.priorUnboundedSignature !== null &&
      frame.sawTokenAfterPriorUnbounded &&
      sequentialUnboundedSignaturesOverlap(
        frame.priorUnboundedSignature,
        previousToken.signature,
        ignoreCase,
      )
    ) {
      return true;
    }

    const previousMinLength = previousToken.minLength;
    const previousMaxLength = previousToken.maxLength;
    previousToken.minLength = multiplyLength(previousToken.minLength, token.quantifier.minRepeat);
    previousToken.maxLength =
      token.quantifier.maxRepeat === null
        ? Number.POSITIVE_INFINITY
        : multiplyLength(previousToken.maxLength, token.quantifier.maxRepeat);
    previousToken.containsRepetition = true;
    frame.containsRepetition = true;
    if (token.quantifier.maxRepeat === null && previousToken.signature !== null) {
      frame.priorUnboundedSignature = previousToken.signature;
      frame.sawTokenAfterPriorUnbounded = false;
    } else if (frame.sawTokenAfterPriorUnbounded) {
      // Bounded quantifier on the adjacent token ends the sequential chain.
      frame.priorUnboundedSignature = null;
      frame.sawTokenAfterPriorUnbounded = false;
    }
    frame.branchMinLength = frame.branchMinLength - previousMinLength + previousToken.minLength;

    const branchMaxBase =
      Number.isFinite(frame.branchMaxLength) && Number.isFinite(previousMaxLength)
        ? frame.branchMaxLength - previousMaxLength
        : Number.POSITIVE_INFINITY;
    frame.branchMaxLength = addLength(branchMaxBase, previousToken.maxLength);
  }

  return false;
}

function testRegexFromStart(regex: RegExp, value: string): boolean {
  regex.lastIndex = 0;
  return regex.test(value);
}

export function testRegexWithBoundedInput(
  regex: RegExp,
  input: string,
  maxWindow = SAFE_REGEX_TEST_WINDOW,
): boolean {
  if (maxWindow <= 0) {
    return false;
  }
  if (input.length <= maxWindow) {
    return testRegexFromStart(regex, input);
  }
  const head = input.slice(0, maxWindow);
  if (testRegexFromStart(regex, head)) {
    return true;
  }
  return testRegexFromStart(regex, input.slice(-maxWindow));
}

function hasUnsafeRepetition(source: string, flags: string): boolean {
  // Conservative parser: tokenize first, then check if repeated tokens/groups are repeated again.
  // Non-goal: complete regex AST support; keep strict enough for config safety checks.
  return analyzeTokensForNestedRepetition(source, tokenizePattern(source), flags.includes("i"));
}

export function compileSafeRegexDetailed(source: string, flags = ""): SafeRegexCompileResult {
  // Shared contract: trim nonblank source for every caller (plugins/config/cron/SDK).
  // Exec approvals that need raw source handle that on the exec path only.
  const trimmed = source.trim();
  if (!trimmed) {
    return { regex: null, source: trimmed, flags, reason: "empty" };
  }
  const cacheKey = `${flags}::${trimmed}`;
  if (safeRegexCache.has(cacheKey)) {
    return (
      safeRegexCache.get(cacheKey) ?? {
        regex: null,
        source: trimmed,
        flags,
        reason: "invalid-regex",
      }
    );
  }

  let result: SafeRegexCompileResult;
  if (hasUnsafeRepetition(trimmed, flags)) {
    result = { regex: null, source: trimmed, flags, reason: "unsafe-nested-repetition" };
  } else {
    try {
      result = { regex: new RegExp(trimmed, flags), source: trimmed, flags, reason: null };
    } catch {
      result = { regex: null, source: trimmed, flags, reason: "invalid-regex" };
    }
  }

  safeRegexCache.set(cacheKey, result);
  pruneMapToMaxSize(safeRegexCache, SAFE_REGEX_CACHE_MAX);
  return result;
}

export function compileSafeRegex(source: string, flags = ""): RegExp | null {
  return compileSafeRegexDetailed(source, flags).regex;
}

/**
 * Internal JSON Schema patternProperties compile path.
 * Preserves exact source semantics (no trim); not a public SDK contract.
 */
export function compileJsonSchemaPatternRegex(source: string, flags = ""): RegExp | null {
  return compileJsonSchemaPatternRegexDetailed(source, flags).regex;
}

/** Detailed variant for pre-validation guards (internal JSON Schema path only). */
export function compileJsonSchemaPatternRegexDetailed(
  source: string,
  flags = "",
): SafeRegexCompileResult {
  // Exact source: do not trim (whitespace-significant schema patterns).
  if (!source) {
    return { regex: null, source, flags, reason: "empty" };
  }
  const cacheKey = `exact::${flags}::${source}`;
  if (safeRegexCache.has(cacheKey)) {
    return (
      safeRegexCache.get(cacheKey) ?? {
        regex: null,
        source,
        flags,
        reason: "invalid-regex",
      }
    );
  }
  let result: SafeRegexCompileResult;
  if (hasUnsafeRepetition(source, flags)) {
    result = { regex: null, source, flags, reason: "unsafe-nested-repetition" };
  } else {
    try {
      result = { regex: new RegExp(source, flags), source, flags, reason: null };
    } catch {
      result = { regex: null, source, flags, reason: "invalid-regex" };
    }
  }
  safeRegexCache.set(cacheKey, result);
  pruneMapToMaxSize(safeRegexCache, SAFE_REGEX_CACHE_MAX);
  return result;
}
