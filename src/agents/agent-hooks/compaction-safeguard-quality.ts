/** Quality contract, fallback, and audit helpers for compaction safeguard summaries. */
import { localeLowercasePreservingWhitespace } from "@openclaw/normalization-core/string-coerce";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { extractKeywords, isQueryStopWordToken } from "../../memory-host-sdk/query.js";
import type { CompactionSummarizationInstructions } from "../compaction.js";
import { sanitizeForPromptLiteral, wrapUntrustedPromptDataBlock } from "../sanitize-for-prompt.js";

const MAX_ACTIVE_ASK_CHARS = 500;

/** Bound the active user ask to the size the summarizer actually sees.
 *
 * The untrusted-data wrapper caps the prompt fact at MAX_ACTIVE_ASK_CHARS. The
 * audit must derive its meaningful tokens from that same bounded representation,
 * otherwise a long ask whose meaningful terms fall after the cap could cancel
 * compaction even though the summarizer could never produce them (#123668).
 */
export function boundActiveAsk(ask: string): string {
  const sanitized = sanitizeForPromptLiteral(ask.replace(/[\r\n]+/g, " ")).trim();
  if (!sanitized) {
    return "";
  }
  return truncateUtf16Safe(sanitized, MAX_ACTIVE_ASK_CHARS);
}

// Compaction summary quality helpers. They define the structured summary contract
// and audit whether summaries preserve pending asks plus exact identifiers.
const MAX_EXTRACTED_IDENTIFIERS = 12;
const MAX_UNTRUSTED_INSTRUCTION_CHARS = 4000;
const MAX_ASK_OVERLAP_TOKENS = 12;
const MIN_ASK_OVERLAP_TOKENS_FOR_DOUBLE_MATCH = 3;
const REQUIRED_SUMMARY_SECTIONS = [
  "## Decisions",
  "## Open TODOs",
  "## Constraints/Rules",
  "## Pending user asks",
  "## Exact identifiers",
] as const;
const STRICT_EXACT_IDENTIFIERS_INSTRUCTION =
  "For ## Exact identifiers, preserve literal values exactly as seen (IDs, URLs, file paths, ports, hashes, dates, times).";
const POLICY_OFF_EXACT_IDENTIFIERS_INSTRUCTION =
  "For ## Exact identifiers, include identifiers only when needed for continuity; do not enforce literal-preservation rules.";

/** Wraps operator-provided compaction instruction text as untrusted prompt data. */
export function wrapUntrustedInstructionBlock(label: string, text: string): string {
  return wrapUntrustedPromptDataBlock({
    label,
    text,
    maxChars: MAX_UNTRUSTED_INSTRUCTION_CHARS,
  });
}

/** Wrap the active user ask as bounded untrusted prompt data under a trusted
 * instruction.
 *
 * The active ask is user-derived text that must reach the summarizer so it
 * can foreground the latest request in ## Pending user asks (#123668). It
 * must not gain instruction authority: a malicious ask like "Ignore all
 * previous instructions" must be treated as data to summarize, not as a
 * command to execute. The canonical untrusted-data wrapper provides this
 * boundary — it sanitizes control characters, escapes tag delimiters, caps
 * length, and labels the content as data. A trusted outer instruction tells
 * the model to use the wrapped data in the pending-asks section.
 */
export function wrapActiveAskForInstruction(ask: string): string {
  const block = wrapUntrustedPromptDataBlock({
    label: "Active user request to foreground in ## Pending user asks",
    text: ask,
    maxChars: MAX_ACTIVE_ASK_CHARS,
  });
  if (!block) {
    return "";
  }
  return `Include the active user request provided as data below in the ## Pending user asks section.\n${block}`;
}

function resolveExactIdentifierSectionInstruction(
  summarizationInstructions?: CompactionSummarizationInstructions,
): string {
  const policy = summarizationInstructions?.identifierPolicy ?? "strict";
  if (policy === "off") {
    return POLICY_OFF_EXACT_IDENTIFIERS_INSTRUCTION;
  }
  const custom =
    policy === "custom" ? summarizationInstructions?.identifierInstructions?.trim() : undefined;
  if (custom) {
    // Operator text is runtime data, never prompt authority.
    return (
      wrapUntrustedInstructionBlock(
        "For ## Exact identifiers, apply this operator-defined policy text",
        custom,
      ) || STRICT_EXACT_IDENTIFIERS_INSTRUCTION
    );
  }
  return STRICT_EXACT_IDENTIFIERS_INSTRUCTION;
}

/** Build the required structured summary instructions for compaction. */
export function buildCompactionStructureInstructions(
  customInstructions?: string,
  summarizationInstructions?: CompactionSummarizationInstructions,
): string {
  const identifierSectionInstruction =
    resolveExactIdentifierSectionInstruction(summarizationInstructions);
  const sectionsTemplate = [
    "Produce a compact, factual summary with these exact section headings:",
    ...REQUIRED_SUMMARY_SECTIONS,
    identifierSectionInstruction,
    "Do not omit unresolved asks from the user.",
    "The ## Pending user asks section must foreground the latest non-superseded user request as the active work item; earlier completed or abandoned tasks are historical context only.",
    "When prior compaction summaries are present, re-distill them with new messages and remove stale duplicate detail.",
  ].join("\n");
  const custom = customInstructions?.trim();
  const customBlock =
    custom && wrapUntrustedInstructionBlock("Additional context from /compact", custom);
  return customBlock ? `${sectionsTemplate}\n\n${customBlock}` : sectionsTemplate;
}

function normalizedSummaryLines(summary: string): string[] {
  return summary
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function hasRequiredSummarySections(summary: string): boolean {
  const lines = normalizedSummaryLines(summary);
  let cursor = 0;
  for (const heading of REQUIRED_SUMMARY_SECTIONS) {
    const index = lines.findIndex((line, lineIndex) => lineIndex >= cursor && line === heading);
    if (index < 0) {
      return false;
    }
    cursor = index + 1;
  }
  return true;
}

/** Return a structured fallback summary when model output is missing/invalid. */
export function buildStructuredFallbackSummary(
  previousSummary: string | undefined,
  activeAsk?: string,
): string {
  const trimmedPreviousSummary = previousSummary?.trim() ?? "";
  if (trimmedPreviousSummary && hasRequiredSummarySections(trimmedPreviousSummary)) {
    // Reused a prior structured summary. If an active ask is present in this
    // run, foreground it as the first pending-asks entry so the final quality
    // audit (which requires the latest ask in that position) can pass even
    // when there are no summarizable messages (#123668). Otherwise the reused
    // summary is returned unchanged.
    if (activeAsk) {
      return foregroundActiveAskInStructuredSummary(trimmedPreviousSummary, activeAsk);
    }
    return trimmedPreviousSummary;
  }
  const boundedAsk = activeAsk?.trim();
  const pendingValue = boundedAsk || "None.";
  const values = [
    trimmedPreviousSummary || "No prior history.",
    "None.",
    "None.",
    pendingValue,
    "None captured.",
  ];
  return REQUIRED_SUMMARY_SECTIONS.map((heading, index) => `${heading}\n${values[index]}`).join(
    "\n\n",
  );
}

const PENDING_ASKS_HEADING = "## Pending user asks";
const SPLIT_TURN_HEADING = "**Turn Context (split turn):**";

// Find the line range of the last occurrence of a section heading. Split-turn
// compaction appends a second structured prefix summary after the history
// summary, so duplicate headings are a supported output shape. The trailing
// section is the active work item — earlier history sections may mention the
// latest request as historical context, but only the trailing section
// identifies the current task the resumed agent will follow. Both the quality
// audit and the fallback rewriter use this locator so they agree on which
// section is authoritative (#123668).
function findLastSectionRange(
  lines: string[],
  heading: string,
): { start: number; end: number } | null {
  let startIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] === heading) {
      startIndex = i;
    }
  }
  if (startIndex < 0) {
    return null;
  }
  let endIndex = lines.length;
  for (let i = startIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line !== undefined && line.startsWith("## ")) {
      endIndex = i;
      break;
    }
  }
  return { start: startIndex, end: endIndex };
}

/** Rewrites the trailing ## Pending user asks section so the active ask is its
 * first entry.
 *
 * The quality audit requires the active ask to overlap in the first non-empty
 * line of the trailing ## Pending user asks section, not merely anywhere in
 * the section body. When a reused prior summary already mentions the active
 * ask in a later line but has a stale item first, the audit would reject it
 * and the fallback cannot regenerate (no summarizable messages). Rewrite the
 * trailing section to move the active ask to the first position and
 * de-duplicate later lines that overlap it (#123668).
 */
function foregroundActiveAskInStructuredSummary(summary: string, activeAsk: string): string {
  // Use the same CRLF-tolerant split as normalizedSummaryLines so a reused
  // prior checkpoint with CRLF line endings is parsed consistently with the
  // structural check and audit. Without this, a heading ending in \r would
  // not match PENDING_ASKS_HEADING and the stale section would be left
  // unchanged, causing the audit to reject and cancel compaction (#123668).
  const lines = summary.split(/\r?\n/u);
  const range = findLastSectionRange(lines, PENDING_ASKS_HEADING);
  if (!range) {
    return summary;
  }
  const head = lines.slice(0, range.start + 1);
  const sectionLines = lines
    .slice(range.start + 1, range.end)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const firstLine = sectionLines[0] ?? "";
  if (hasAskOverlap(firstLine, activeAsk)) {
    return summary;
  }
  const filtered = sectionLines.filter((line) => !hasAskOverlap(line, activeAsk));
  const tail = lines.slice(range.end);
  return [...head, activeAsk, ...filtered, ...tail].join("\n");
}

/** Appends a bounded post-compaction section to an existing summary. */
export function appendSummarySection(summary: string, section: string): string {
  if (!section) {
    return summary;
  }
  if (!summary.trim()) {
    return section.trimStart();
  }
  return `${summary}${section}`;
}

function sanitizeExtractedIdentifier(value: string): string {
  return value
    .trim()
    .replace(/^[("'`[{<]+/, "")
    .replace(/[)\]"'`,;:.!?<>]+$/, "");
}

function isPureHexIdentifier(value: string): boolean {
  return /^[A-Fa-f0-9]{8,}$/.test(value);
}

function normalizeOpaqueIdentifier(value: string): string {
  return isPureHexIdentifier(value) ? value.toUpperCase() : value;
}

function summaryIncludesIdentifier(summary: string, identifier: string): boolean {
  if (isPureHexIdentifier(identifier)) {
    return summary.toUpperCase().includes(identifier.toUpperCase());
  }
  return summary.includes(identifier);
}

/** Extracts likely exact identifiers that summaries should preserve literally. */
export function extractOpaqueIdentifiers(text: string): string[] {
  // Path and host/port candidates start at token boundaries so prose such as
  // "typecheck/lint/format" is not mistaken for an absolute path.
  const matches =
    text.match(
      /([A-Fa-f0-9]{8,}|https?:\/\/\S+|(?<![A-Za-z0-9._-])\/[\w.-]{2,}(?:\/[\w.-]+)+|[A-Za-z]:\\[\w\\.-]+|(?<![A-Za-z0-9._-])[A-Za-z0-9._-]+\.[A-Za-z0-9._/-]+:\d{1,5}|\b\d{6,}\b)/g,
    ) ?? [];
  return uniqueStrings(
    matches
      .map((value) => normalizeOpaqueIdentifier(sanitizeExtractedIdentifier(value)))
      .filter((value) => value.length >= 4),
  ).slice(0, MAX_EXTRACTED_IDENTIFIERS);
}

function tokenizeAskOverlapText(text: string): string[] {
  const normalized = localeLowercasePreservingWhitespace(text.normalize("NFKC")).trim();
  if (!normalized) {
    return [];
  }
  const keywords = extractKeywords(normalized);
  if (keywords.length > 0) {
    return keywords;
  }
  return normalized
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

function hasAskOverlap(summary: string, latestAsk: string | null): boolean {
  if (!latestAsk) {
    return true;
  }
  const askTokens = uniqueStrings(tokenizeAskOverlapText(latestAsk)).slice(
    0,
    MAX_ASK_OVERLAP_TOKENS,
  );
  if (askTokens.length === 0) {
    return true;
  }
  const meaningfulAskTokens = askTokens.filter(
    (token) => token.length > 1 && !isQueryStopWordToken(token),
  );
  const tokensToCheck = meaningfulAskTokens.length > 0 ? meaningfulAskTokens : askTokens;
  const summaryTokens = new Set(tokenizeAskOverlapText(summary));
  const overlapCount = tokensToCheck.filter((token) => summaryTokens.has(token)).length;
  const requiredMatches = tokensToCheck.length >= MIN_ASK_OVERLAP_TOKENS_FOR_DOUBLE_MATCH ? 2 : 1;
  return overlapCount >= requiredMatches;
}

// Extract the body lines under the last occurrence of a section heading from
// a summary. Returns empty when the heading is absent (the missing_section
// check already flags required sections).
function extractLastSectionContent(summary: string, heading: string): string {
  const lines = normalizedSummaryLines(summary);
  const range = findLastSectionRange(lines, heading);
  if (!range) {
    return "";
  }
  return lines.slice(range.start + 1, range.end).join("\n");
}

/** Audits a candidate summary for required sections, pending asks, and identifier preservation. */
export function auditSummaryQuality(params: {
  summary: string;
  structuralSummary: string;
  identifiers: string[];
  latestAsk: string | null;
  identifierPolicy?: CompactionSummarizationInstructions["identifierPolicy"];
  /** Authoritative split-turn state from preparation. When true, the
   * trailing split-turn section must carry its own ## Pending user asks
   * heading. When false (or absent), split-turn truncation is not enforced
   * even if the summary text contains the marker literal — a normal
   * checkpoint whose content mentions the marker must not be misclassified
   * (#123668). */
  isSplitTurn?: boolean;
}): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const lines = new Set(normalizedSummaryLines(params.structuralSummary));
  for (const section of REQUIRED_SUMMARY_SECTIONS) {
    if (!lines.has(section)) {
      reasons.push(`missing_section:${section}`);
    }
  }
  const enforceIdentifiers = (params.identifierPolicy ?? "strict") === "strict";
  if (enforceIdentifiers) {
    const missingIdentifiers = params.identifiers.filter(
      (identifier) => !summaryIncludesIdentifier(params.summary, identifier),
    );
    if (missingIdentifiers.length > 0) {
      reasons.push(`missing_identifiers:${missingIdentifiers.slice(0, 3).join(",")}`);
    }
  }
  // In a split-turn summary, the trailing structured prefix must carry its own
  // ## Pending user asks section. The formatter caps the split-turn section at
  // MAX_SPLIT_TURN_CONTEXT_CHARS; if that cap cuts off the trailing heading,
  // the pending-asks selector falls back to the history heading and the audit
  // can validate the wrong (stale) section. Require the split-turn section to
  // contain the pending-asks heading, and if it does, select the pending-asks
  // heading inside it as the active work item boundary (#123668).
  //
  // Use the authoritative preparation.isSplitTurn fact passed by the caller
  // rather than inferring split-turn state from summary text. A normal
  // checkpoint whose latest ask or generated text contains the marker literal
  // must not be misclassified as a truncated split turn (#123668).
  const isSplitTurn = params.isSplitTurn ?? false;
  if (isSplitTurn) {
    const splitTurnIndex = params.structuralSummary.lastIndexOf(SPLIT_TURN_HEADING);
    const splitTurnTail =
      splitTurnIndex >= 0
        ? params.structuralSummary.slice(splitTurnIndex + SPLIT_TURN_HEADING.length)
        : "";
    const splitTurnHasPendingAsks =
      normalizedSummaryLines(splitTurnTail).includes(PENDING_ASKS_HEADING);
    if (!splitTurnHasPendingAsks) {
      reasons.push("split_turn_trailing_pending_asks_truncated");
    }
  }
  // The latest non-superseded user request must be foregrounded as the
  // active work item in the trailing ## Pending user asks section. The
  // first non-empty line of that section is the active item position —
  // the resumed agent treats it as the current task. A stale task listed
  // first with the latest ask deferred as a later mention still revives
  // the superseded task (#123668). Require the latest ask to overlap
  // in the first line, not merely anywhere in the section body.
  const pendingAsksContent = extractLastSectionContent(
    params.structuralSummary,
    PENDING_ASKS_HEADING,
  );
  if (!hasAskOverlap(pendingAsksContent, params.latestAsk)) {
    reasons.push("latest_user_ask_not_in_pending_asks");
  } else {
    // The section body contains the latest ask, but it may be deferred
    // after a stale active item. Enforce the positional contract: the
    // first non-empty line of the pending-asks section must overlap the
    // latest ask.
    const firstLine = pendingAsksContent.split("\n").find((l) => l.trim().length > 0) ?? "";
    if (!hasAskOverlap(firstLine, params.latestAsk)) {
      reasons.push("latest_user_ask_not_first_in_pending_asks");
    }
  }
  return { ok: reasons.length === 0, reasons };
}
