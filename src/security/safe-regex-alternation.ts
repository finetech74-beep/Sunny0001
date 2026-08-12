// Alternation overlap analysis for safe-regex nested-repetition checks.
export function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Decode a single \uXXXX / \xXX / \u{...} escape at `index` (points at backslash).
 * Returns the code point string and next index, or null if not a known scalar escape.
 */
function readScalarEscape(
  source: string,
  index: number,
): { value: string; nextIndex: number } | null {
  if (source[index] !== "\\") {
    return null;
  }
  const kind = source[index + 1];
  if (kind === "u" && source[index + 2] === "{") {
    const close = source.indexOf("}", index + 3);
    if (close < 0) {
      return null;
    }
    const hex = source.slice(index + 3, close);
    if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) {
      return null;
    }
    const cp = Number.parseInt(hex, 16);
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) {
      return null;
    }
    return { value: String.fromCodePoint(cp), nextIndex: close + 1 };
  }
  if (kind === "u" && /^[0-9a-fA-F]{4}/.test(source.slice(index + 2, index + 6))) {
    const cp = Number.parseInt(source.slice(index + 2, index + 6), 16);
    return { value: String.fromCodePoint(cp), nextIndex: index + 6 };
  }
  if (kind === "x" && /^[0-9a-fA-F]{2}/.test(source.slice(index + 2, index + 4))) {
    const cp = Number.parseInt(source.slice(index + 2, index + 4), 16);
    return { value: String.fromCharCode(cp), nextIndex: index + 4 };
  }
  return null;
}

type AlternativeLiteral =
  | { kind: "broad" }
  | { kind: "literal"; value: string; startAnchor: boolean; endAnchor: boolean };

function readAlternativeLiteral(source: string): AlternativeLiteral {
  let value = "";
  let startAnchor = false;
  let endAnchor = false;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === "^") {
      // Leading start anchor only when nothing else has been emitted yet.
      if (value.length === 0 && !endAnchor) {
        startAnchor = true;
        continue;
      }
      return { kind: "broad" };
    }
    if (ch === "$") {
      // Trailing end anchor only at end of alternative body.
      if (index === source.length - 1) {
        endAnchor = true;
        continue;
      }
      return { kind: "broad" };
    }
    if (ch === "\\") {
      const scalar = readScalarEscape(source, index);
      if (scalar) {
        value += scalar.value;
        index = scalar.nextIndex - 1;
        continue;
      }
      const escaped = source[index + 1];
      if (escaped === "b" || escaped === "B") {
        index += 1;
        continue;
      }
      if (escaped !== undefined && !/[0-9A-Za-z]/.test(escaped)) {
        value += escaped;
        index += 1;
        continue;
      }
      return { kind: "broad" };
    }
    if (
      ch === "." ||
      ch === "[" ||
      ch === "(" ||
      ch === ")" ||
      ch === "|" ||
      ch === "*" ||
      ch === "+" ||
      ch === "?" ||
      ch === "{"
    ) {
      return { kind: "broad" };
    }
    value += ch;
  }
  return value.length === 0
    ? { kind: "broad" }
    : { kind: "literal", value, startAnchor, endAnchor };
}

function isSingleTokenAlternative(source: string): boolean {
  // True for one char, one escape, or one char-class after anchors.
  // Used so unions like ([\w]|[-.])+ are not treated as nested ReDoS.
  let tokens = 0;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === "^" || ch === "$") {
      continue;
    }
    if (ch === "\\") {
      tokens += 1;
      index += 1;
      if (tokens > 1) {
        return false;
      }
      continue;
    }
    if (ch === "[") {
      tokens += 1;
      if (tokens > 1) {
        return false;
      }
      let depth = 1;
      index += 1;
      while (index < source.length && depth > 0) {
        if (source[index] === "\\") {
          index += 2;
          continue;
        }
        if (source[index] === "[") {
          depth += 1;
        } else if (source[index] === "]") {
          depth -= 1;
        }
        index += 1;
      }
      index -= 1;
      continue;
    }
    if (
      ch === "(" ||
      ch === ")" ||
      ch === "|" ||
      ch === "*" ||
      ch === "+" ||
      ch === "?" ||
      ch === "{" ||
      ch === "."
    ) {
      return false;
    }
    tokens += 1;
    if (tokens > 1) {
      return false;
    }
  }
  return tokens === 1;
}

export function alternativesMayOverlap(left: string, right: string, ignoreCase: boolean): boolean {
  const leftLit = readAlternativeLiteral(left);
  const rightLit = readAlternativeLiteral(right);
  if (leftLit.kind === "literal" && rightLit.kind === "literal") {
    // Opposite-end anchors are structurally exclusive under group repeat:
    // (^foo|foo$)+ is valid and accepted on main.
    if (
      (leftLit.startAnchor && !leftLit.endAnchor && rightLit.endAnchor && !rightLit.startAnchor) ||
      (rightLit.startAnchor && !rightLit.endAnchor && leftLit.endAnchor && !leftLit.startAnchor)
    ) {
      return false;
    }
    const a = leftLit.value;
    const b = rightLit.value;
    if (!ignoreCase) {
      // Equal or prefix (a vs aa) can both match unbounded repeats of the group.
      return a === b || a.startsWith(b) || b.startsWith(a);
    }
    // JS ignore-case matching is not String#toLowerCase (e.g. Σ vs ς).
    // Use RegExp /iu so case equivalence matches the authorization engine.
    try {
      const shorter = a.length <= b.length ? a : b;
      const longer = a.length <= b.length ? b : a;
      return new RegExp(`^${escapeRegExpLiteral(shorter)}`, "iu").test(longer);
    } catch {
      return true;
    }
  }
  // Single-token unions (class/escape/literal) are safe only when proven
  // disjoint. Overlapping classes like \w|\d still admit unbounded ambiguity.
  if (isSingleTokenAlternative(left) && isSingleTokenAlternative(right)) {
    return singleTokenAlternativesMayOverlap(left, right, ignoreCase);
  }
  // Mixed structure with broad components (e.g. aa|a.) can overlap under +.
  return true;
}

function stripAlternativeAnchors(source: string): string {
  let start = 0;
  let end = source.length;
  if (source[start] === "^") {
    start += 1;
  }
  if (end > start && source[end - 1] === "$") {
    end -= 1;
  }
  return source.slice(start, end);
}

/**
 * Probe whether two single-token alternatives can match the same character.
 * Fail closed on compile errors or unknown shapes.
 */

/** True if an alternative may match outside the finite ASCII+probe set. */
function alternativeHasUnprobedNonAscii(source: string): boolean {
  const body = stripAlternativeAnchors(source);
  // Decode known scalar escapes so \u0061 stays ASCII-probed (disjoint a|b).
  let decoded = "";
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] === "\\") {
      const scalar = readScalarEscape(body, index);
      if (scalar) {
        decoded += scalar.value;
        index = scalar.nextIndex - 1;
        continue;
      }
      // Unicode property escapes cannot be fully probed with a finite set.
      if (body[index + 1] === "p" || body[index + 1] === "P") {
        return true;
      }
      if (body[index + 1] === "u" && body[index + 2] === "{") {
        return true;
      }
      decoded += body[index];
      continue;
    }
    decoded += body[index];
  }
  // Avoid control-char regex (eslint no-control-regex); compare code units.
  for (let i = 0; i < decoded.length; i += 1) {
    if (decoded.charCodeAt(i) > 0x7f) {
      return true;
    }
  }
  return false;
}

function singleTokenAlternativesMayOverlap(
  left: string,
  right: string,
  ignoreCase: boolean,
): boolean {
  const flags = ignoreCase ? "ui" : "u";
  let leftRe: RegExp;
  let rightRe: RegExp;
  try {
    leftRe = new RegExp(`^(?:${stripAlternativeAnchors(left)})$`, flags);
    rightRe = new RegExp(`^(?:${stripAlternativeAnchors(right)})$`, flags);
  } catch {
    return true;
  }
  for (let code = 0; code < 128; code += 1) {
    const ch = String.fromCharCode(code);
    if (leftRe.test(ch) && rightRe.test(ch)) {
      return true;
    }
  }
  // Light non-ASCII probes for Unicode property / word-class overlap.
  for (const ch of ["\u00A0", "\u00E9", "\u4E2D"]) {
    if (leftRe.test(ch) && rightRe.test(ch)) {
      return true;
    }
  }
  // Finite probe cannot prove safety for unprobed Unicode alternatives
  // (e.g. /(?:[\u0100]|\u0100)+/). Fail closed so authorization cannot hang.
  if (alternativeHasUnprobedNonAscii(left) || alternativeHasUnprobedNonAscii(right)) {
    return true;
  }
  return false;
}
