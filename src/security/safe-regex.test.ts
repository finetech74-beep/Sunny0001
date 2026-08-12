// Covers safe-regex checks for risky user-supplied patterns.
import { describe, expect, it } from "vitest";
import {
  compileSafeRegex,
  compileSafeRegexDetailed,
  compileJsonSchemaPatternRegexDetailed,
  testRegexWithBoundedInput,
} from "./safe-regex.js";

function expectCompiledRegex(pattern: string, flags?: string): RegExp {
  const re = compileSafeRegex(pattern, flags);
  expect(re).toBeInstanceOf(RegExp);
  if (!re) {
    throw new Error(`Expected ${pattern} to compile safely`);
  }
  return re;
}

describe("safe regex", () => {
  it.each([
    ["(a+)+$", null],
    ["(a|aa)+$", null],
    ["(a|a)+$", null],
    ["(?:a|aa)+$", null],
    ["(?:a|a)+$", null],
    ["(?:(a|a))+$", null],
    ["(aa|a.)+$", null],
    ["([ab]|a.)+$", null],
    ["(a|b)+$", RegExp],
    ["(\\w|\\d)+$", null],
    ["^(\\w|\\d)+$", null],
    ["([\\w]|[-.])+$", RegExp],
    ["([a-z]|[0-9])+$", RegExp],
    ["(?:a|b)+$", RegExp],
    ["(aa|bb)+$", RegExp],
    ["^(ab|ac)+$", RegExp],
    // Disjoint unequal-length alts under + are not ReDoS (not length-diff alone).
    ["(a|bc)+$", RegExp],
    ["^(?:a|bc)+$", RegExp],
    ["(a|aa){2}$", RegExp],
    ["(a|a){2}$", RegExp],
    ["(aa|a.){2}$", RegExp],
  ] as const)("compiles %s safely", (pattern, expected) => {
    if (expected === null) {
      expect(compileSafeRegex(pattern)).toBeNull();
      return;
    }
    expect(compileSafeRegex(pattern)).toBeInstanceOf(expected);
  });

  it("rejects ignore-case overlapping alternatives with locale-independent folding", () => {
    // JS `i` matching is not process-locale dependent; Turkish locale must not
    // accept ^(I|i)+$ as disjoint.
    expect(compileSafeRegex("^(I|i)+$", "i")).toBeNull();
    expect(compileSafeRegexDetailed("^(I|i)+$", "i").reason).toBe("unsafe-nested-repetition");
  });

  it("rejects sequential unbounded overlapping repetitions (a*a*$)", () => {
    expect(compileSafeRegexDetailed("a*a*$").reason).toBe("unsafe-nested-repetition");
    expect(compileSafeRegexDetailed("a+a+").reason).toBe("unsafe-nested-repetition");
    expect(compileJsonSchemaPatternRegexDetailed("a*a*$").reason).toBe("unsafe-nested-repetition");
  });

  it("still accepts sequential unbounded on different single-char literals (a*b*)", () => {
    expect(compileSafeRegexDetailed("a*b*$").reason).toBeNull();
  });

  it("rejects adjacent sequential class quantifiers without a separator", () => {
    expect(compileSafeRegexDetailed("[ \\t]*[ \\t]*").reason).toBe("unsafe-nested-repetition");
  });

  it("accepts sequential class quantifiers when a fixed separator sits between them", () => {
    // Logging defaults use this JWT/token shape; non-adjacent {n,} must stay accepted.
    expect(
      compileSafeRegexDetailed(String.raw`[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`).reason,
    ).toBeNull();
  });

  it("preserves opposite-end anchored alternatives under group repeat", () => {
    // Current main accepts this; erasing ^/$ incorrectly treated both alts as foo.
    expect(compileSafeRegexDetailed("(^foo|foo$)+").reason).toBeNull();
    expect(compileSafeRegexDetailed("(^foo|foo$)+")?.regex).not.toBeNull();
  });

  it("compiles common safe filter regex", () => {
    const re = expectCompiledRegex("^agent:.*:discord:");
    expect(re.test("agent:main:discord:channel:123")).toBe(true);
    expect(re.test("agent:main:telegram:channel:123")).toBe(false);
  });

  it("supports explicit flags", () => {
    const re = expectCompiledRegex("token=([A-Za-z0-9]+)", "gi");
    expect("TOKEN=abcd1234".replace(re, "***")).toBe("***");
  });

  it("trims shared compiler source (whitespace contract for non-exec callers)", () => {
    const padded = compileSafeRegexDetailed(" a ");
    expect(padded.source).toBe("a");
    expect(padded.regex?.source).toBe("a");
    expect(padded.regex?.test("a")).toBe(true);

    // Shared trim turns "\ " into "\", which is invalid — that is intentional.
    // Exec path (compileExecArgPattern) keeps the original source.
    const escapedSpace = String.raw`\ `;
    const escapedResult = compileSafeRegexDetailed(escapedSpace);
    expect(escapedResult.reason).toBe("invalid-regex");
    expect(escapedResult.source).toBe("\\");
  });

  it.each([
    ["   ", "empty"],
    ["(a+)+$", "unsafe-nested-repetition"],
    ["(a|a)+$", "unsafe-nested-repetition"],
    ["(aa|a.)+$", "unsafe-nested-repetition"],
    ["(invalid", "invalid-regex"],
    ["^agent:main$", null],
  ] as const)("returns structured reject reason for %s", (pattern, expected) => {
    expect(compileSafeRegexDetailed(pattern).reason).toBe(expected);
  });

  it("fails closed on unprobed non-ASCII overlapping single-token alternatives", () => {
    // ASCII probe alone would miss U+0100 overlap; must reject as unsafe.
    const pattern = String.raw`^(?:[\u0100]|\u0100)+$`;
    const result = compileSafeRegexDetailed(pattern);
    expect(result.reason).toBe("unsafe-nested-repetition");
  });

  it("rejects Greek sigma case-fold ReDoS under ignore-case (Σ vs ς)", () => {
    // String#toLowerCase treats these as different; JS /i matches both.
    expect(compileSafeRegexDetailed("^(Σ|ς)+$", "i").reason).toBe("unsafe-nested-repetition");
    expect(compileSafeRegex("^(Σ|ς)+$", "i")).toBeNull();
  });

  it("accepts disjoint escaped ASCII alternatives (decoded scalar escapes)", () => {
    const pattern = String.raw`^(?:\u0061|\u0062)+$`;
    const result = compileSafeRegexDetailed(pattern);
    expect(result.reason).toBeNull();
    expect(result.regex).toBeInstanceOf(RegExp);
  });

  it.each([
    [/^agent:main:discord:/, `agent:main:discord:${"x".repeat(5000)}`, true],
    [/discord:tail$/, `${"x".repeat(5000)}discord:tail`, true],
    [/discord:tail$/, `${"x".repeat(5000)}telegram:tail`, false],
  ] as const)("checks bounded regex windows for %s", (pattern, input, expected) => {
    expect(testRegexWithBoundedInput(pattern, input)).toBe(expected);
  });
});
