/**
 * Whether a cleared CLI binding that recorded no auth identity may still replay
 * its prior transcript into a fresh CLI session.
 *
 * Lives beside `session-history.test.ts` because it asserts the whole chain —
 * reuse resolution, prepare's reason default, the raw-reseed allowlist — rather
 * than one loader behavior.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CURRENT_SESSION_VERSION } from "openclaw/plugin-sdk/agent-sessions";
import { describe, expect, it } from "vitest";
import type { SessionEntry } from "../../config/sessions/types.js";
import { withEnvAsync } from "../../test-utils/env.js";
import {
  clearCliSession,
  cliSessionClearAuthFromRun,
  getCliSessionBinding,
  resolveCliSessionReuse,
  setCliSessionId,
} from "../cli-session.js";
import { buildCliSessionHistoryPrompt, loadCliSessionReseedMessages } from "./session-history.js";

function createSessionTranscript(params: {
  rootDir: string;
  sessionId: string;
  messages: string[];
}): string {
  // Same canonical JSONL envelope order the sibling suite writes, so the loader
  // exercises the shape persisted OpenClaw sessions actually have.
  const sessionFile = path.join(
    params.rootDir,
    "agents",
    "main",
    "sessions",
    `${params.sessionId}.jsonl`,
  );
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  fs.writeFileSync(
    sessionFile,
    `${JSON.stringify({
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: params.sessionId,
      timestamp: new Date(0).toISOString(),
      cwd: params.rootDir,
    })}\n`,
    "utf-8",
  );
  for (const [index, message] of params.messages.entries()) {
    fs.appendFileSync(
      sessionFile,
      `${JSON.stringify({
        type: "message",
        id: `msg-${index}`,
        parentId: index > 0 ? `msg-${index - 1}` : null,
        timestamp: new Date(index + 1).toISOString(),
        message: { role: "user", content: message, timestamp: index + 1 },
      })}\n`,
      "utf-8",
    );
  }
  return sessionFile;
}

async function withCliSessionState<T>(stateDir: string, run: () => Promise<T>): Promise<T> {
  return await withEnvAsync({ OPENCLAW_STATE_DIR: stateDir }, run);
}

describe("raw reseed across a cleared binding that recorded no auth identity", () => {
  // End-to-end shape of the P1: a bare binding (the `setCliSessionId` fallback,
  // and the legacy rows it stands in for) is cleared, and the next turn decides
  // whether the prior transcript may replay into the fresh CLI session. The
  // decision runs through the real chain — reuse resolution, prepare's reason
  // default, then the reseed allowlist — rather than asserting any one step.
  const CURRENT_IDENTITY = {
    authProfileId: "anthropic:current",
    authEpoch: "epoch-current",
    authEpochVersion: 1,
  } as const;

  /** `prepare.ts`'s reason for a turn with no reusable CLI session id. */
  function reseedReasonForNextTurn(
    entry: SessionEntry,
    current: { authProfileId?: string; authEpoch?: string; authEpochVersion: number },
  ) {
    const reuse = resolveCliSessionReuse({
      binding: getCliSessionBinding(entry, "claude-cli"),
      ...current,
    });
    expect(reuse.mode).not.toBe("reuse");
    const invalidatedReason = reuse.mode === "invalidate" ? reuse.invalidatedReason : undefined;
    return invalidatedReason ?? "missing-transcript";
  }

  async function reseedAfterClear(current: {
    authProfileId?: string;
    authEpoch?: string;
    authEpochVersion: number;
  }): Promise<unknown[]> {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-cli-state-"));
    const sessionFile = createSessionTranscript({
      rootDir: stateDir,
      sessionId: "session-cleared-bare-binding",
      messages: ["prior-auth secret"],
    });
    const entry = { sessionId: "session-cleared-bare-binding" } as SessionEntry;
    setCliSessionId(entry, "claude-cli", "sid-bare");
    clearCliSession(entry, "claude-cli", cliSessionClearAuthFromRun(CURRENT_IDENTITY));

    try {
      return await withCliSessionState(stateDir, async () =>
        loadCliSessionReseedMessages({
          sessionId: "session-cleared-bare-binding",
          sessionFile,
          sessionKey: "agent:main:main",
          agentId: "main",
          // The claude-cli backend opts in (`reseedFromRawTranscriptWhenUncompacted`).
          allowRawTranscriptReseed: true,
          rawTranscriptReseedReason: reseedReasonForNextTurn(entry, current),
        }),
      );
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  }

  it("replays the prior transcript when the next turn carries the same auth identity", async () => {
    const reseed = await reseedAfterClear(CURRENT_IDENTITY);
    expect(reseed.length).toBeGreaterThan(0);
    expect(buildCliSessionHistoryPrompt({ messages: reseed, prompt: "next" })).toContain(
      "prior-auth secret",
    );
  });

  it("refuses the replay when the next turn carries a different auth identity", async () => {
    const reseed = await reseedAfterClear({
      authProfileId: "anthropic:rotated",
      authEpoch: "epoch-rotated",
      authEpochVersion: 1,
    });
    expect(reseed).toStrictEqual([]);
  });
});
