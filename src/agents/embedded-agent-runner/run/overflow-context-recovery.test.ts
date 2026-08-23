import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolResultPromptProjectionState } from "../session-prompt-state.js";
import type { recoverEmbeddedRunOverflow } from "./overflow-context-recovery.js";
import type { EmbeddedRunAttemptResult } from "./types.js";

const truncateOversizedToolResultsInActiveTargetMock = vi.hoisted(() =>
  vi.fn(async () => ({ truncated: true, truncatedCount: 1 })),
);
const classifyFailoverReasonMock = vi.hoisted(() =>
  vi.fn((_errorText: string, _options?: { provider?: string }): "context_overflow" | null => null),
);

vi.mock("../../embedded-agent-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../embedded-agent-helpers.js")>()),
  classifyFailoverReason: classifyFailoverReasonMock,
}));

vi.mock("../tool-result-truncation.js", () => ({
  resolveLiveToolResultMaxChars: () => 32_000,
  sessionLikelyHasOversizedToolResults: () => true,
  truncateOversizedToolResultsInActiveTarget: truncateOversizedToolResultsInActiveTargetMock,
}));

type RecoveryInput = Parameters<typeof recoverEmbeddedRunOverflow>[0];

function buildRecoveryInput(params: {
  promptError: Error;
  provider: string;
  messagesSnapshot?: EmbeddedRunAttemptResult["messagesSnapshot"];
  overflowCompactionAttempts: number;
  attemptCompactionCount: number;
}): { input: RecoveryInput; projectionState: ToolResultPromptProjectionState } {
  const projectionState: ToolResultPromptProjectionState = {
    replacements: new Map(),
    frozen: new Set(["tool:call_1:1"]),
    ambiguousBaseKeys: new Set(),
    sourceTextByKey: new Map(),
  };
  const attempt = {
    terminal: { kind: "failed", source: "prompt", error: params.promptError },
    messagesSnapshot: params.messagesSnapshot,
  } as EmbeddedRunAttemptResult;

  return {
    projectionState,
    input: {
      runParams: {
        runId: "run-1",
        sessionId: "session-1",
        sessionKey: "agent:main:session-1",
        config: {},
        workspaceDir: "/tmp/workspace",
        prompt: "continue",
        timeoutMs: 1_000,
      },
      state: {
        autoCompactionCount: 0,
        lastCompactionTokensAfter: undefined,
        lastContextBudgetStatus: undefined,
        overflowCompactionAttempts: params.overflowCompactionAttempts,
        timeoutCompactionAttempts: 0,
        toolResultTruncationAttempted: false,
      },
      contextEngine: {
        info: { id: "legacy", name: "Legacy" },
        ingest: async () => ({ ingested: true }),
        assemble: async ({
          messages,
        }: {
          messages: EmbeddedRunAttemptResult["messagesSnapshot"];
        }) => ({ messages, estimatedTokens: 0 }),
        compact: async () => ({ ok: true, compacted: false }),
      },
      contextTokenBudget: 200_000,
      genericCompactionRecoveryAllowed: true,
      aborted: false,
      signalOwnedInterruption: false,
      promptError: params.promptError,
      attempt,
      toolResultPromptProjectionState: projectionState,
      attemptCompactionCount: params.attemptCompactionCount,
      runtimeAuthPlan: {},
      resolvedSessionKey: "agent:main:session-1",
      sessionAgentId: "main",
      agentDir: "/tmp/agent",
      workspaceDir: "/tmp/workspace",
      provider: params.provider,
      modelId: "test-model",
      harnessRuntime: "embedded",
      thinkLevel: "off",
      authProfileIdSource: "auto",
      resolveContextEnginePluginId: () => undefined,
      buildRuntimeSettings: () => ({}),
      onCompactionHookMessages: async () => {},
      runOwnsCompactionBeforeHook: async () => {},
      runOwnsCompactionAfterHook: async () => {},
      adoptCompactionTranscript: async () => undefined,
      getActiveSession: () => ({ id: "session-1", file: "agent:main:session-1" }),
      prepareCurrentTranscriptRetry: () => {},
      prepareCompactedTranscriptRetry: async () => {},
      armPostCompactionGuard: () => {},
    } as unknown as RecoveryInput,
  };
}

describe("recoverEmbeddedRunOverflow", () => {
  beforeEach(() => {
    truncateOversizedToolResultsInActiveTargetMock.mockClear();
    classifyFailoverReasonMock.mockReset().mockReturnValue(null);
  });

  it("passes the frozen prompt projection into append-only fallback truncation", async () => {
    const { recoverEmbeddedRunOverflow } = await import("./overflow-context-recovery.js");
    const promptError = new Error("Context window exceeded for this request");
    const { input, projectionState } = buildRecoveryInput({
      promptError,
      provider: "openai",
      messagesSnapshot: [
        {
          role: "toolResult",
          toolCallId: "call_1",
          toolName: "read",
          content: [{ type: "text", text: "x".repeat(64_000) }],
          isError: false,
          timestamp: 1,
        },
      ],
      overflowCompactionAttempts: 3,
      attemptCompactionCount: 0,
    });

    const result = await recoverEmbeddedRunOverflow(input);

    expect(result).toEqual({ action: "retry" });
    expect(truncateOversizedToolResultsInActiveTargetMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectionState,
        scope: expect.objectContaining({
          sessionId: "session-1",
          sessionKey: "agent:main:session-1",
        }),
      }),
    );
  });

  it("routes the Anthropic long-context usage response into overflow recovery", async () => {
    const { recoverEmbeddedRunOverflow } = await import("./overflow-context-recovery.js");
    classifyFailoverReasonMock.mockImplementation((errorText, options) =>
      options?.provider === "anthropic" && errorText.includes("Extra usage is required")
        ? "context_overflow"
        : null,
    );
    const { input } = buildRecoveryInput({
      promptError: new Error(
        '429 {"type":"error","error":{"type":"rate_limit_error","message":"Extra usage is required for long context requests."}}',
      ),
      provider: "anthropic",
      overflowCompactionAttempts: 0,
      attemptCompactionCount: 1,
    });

    await expect(recoverEmbeddedRunOverflow(input)).resolves.toEqual({ action: "retry" });
    expect(classifyFailoverReasonMock).toHaveBeenCalledWith(
      expect.stringContaining("Extra usage is required for long context requests"),
      { provider: "anthropic" },
    );
    expect(input.state.overflowCompactionAttempts).toBe(1);
    expect(truncateOversizedToolResultsInActiveTargetMock).not.toHaveBeenCalled();
  });
});
