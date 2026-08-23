import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WORKER_EXECUTION_CONTEXT_PROTOCOL_FEATURE,
  WORKER_LAUNCH_V2_PROTOCOL_FEATURE,
  WORKER_LOOP_GUARD_PROTOCOL_FEATURE,
} from "../../../packages/gateway-protocol/src/schema/worker-admission.js";
import type { SessionPlacementTurnParams } from "../../agents/session-placement-admission.js";
import { makeAgentAssistantMessage } from "../../agents/test-helpers/agent-message-fixtures.js";
import type { SpawnResult } from "../../process/exec.js";
import type { WorkerLaunchPlan } from "../../worker/launch-descriptor.js";
import { createWorkerSessionPlacementGate } from "./placement-worker-gate.js";
import type { WorkerTunnelHandle } from "./tunnel-contract.js";
import {
  ENVIRONMENT_ID,
  MANIFEST_REF,
  OWNER_EPOCH,
  SESSION_ID,
  SESSION_KEY,
  attachedEnvironment,
  cleanupWorkerTurnLauncherTest,
  createWorkerSessionTurnPlacementProvider,
  credential,
  openSessionManager,
  placements,
  seedActivePlacement,
  setupWorkerTurnLauncherTest,
  turn,
  unusedEnvironments,
  type WorkerTurnEnvironmentService,
} from "./worker-turn-launcher.test-support.js";

describe("worker turn launcher loop-guard capability fence", () => {
  beforeEach(setupWorkerTurnLauncherTest);
  afterEach(cleanupWorkerTurnLauncherTest);

  it("rejects a reused worker bundle without execution context before launch", async () => {
    seedActivePlacement();
    const oldEnvironment = attachedEnvironment();
    oldEnvironment.bootstrapReceipt = {
      ...oldEnvironment.bootstrapReceipt!,
      protocolFeatures: [WORKER_LAUNCH_V2_PROTOCOL_FEATURE],
    };
    const environments: WorkerTurnEnvironmentService = {
      ...unusedEnvironments(),
      get: vi.fn(() => oldEnvironment),
    };
    const provider = createWorkerSessionTurnPlacementProvider({ environments, placements });
    const runLocal = vi.fn(async () => ({ meta: { durationMs: 1 } }));

    await expect(
      provider.executeTurn(
        {
          sessionId: SESSION_ID,
          sessionKey: SESSION_KEY,
          agentId: "main",
          runId: "run-old-worker",
        },
        turn("run-old-worker"),
        runLocal,
      ),
    ).rejects.toThrow("reprovision the worker before launch");

    expect(runLocal).not.toHaveBeenCalled();
    expect(environments.acquireTurnCredential).not.toHaveBeenCalled();
    expect(environments.startTunnel).not.toHaveBeenCalled();
    // A capability-fenced bundle cannot serve this or any later turn: the
    // placement must be failed so dispatch reprovisions a current bundle
    // instead of re-selecting this unusable worker.
    expect(placements.get(SESSION_ID)).toMatchObject({
      state: "failed",
      turnClaim: null,
      recoveryError: expect.stringContaining("execution-context capability"),
    });
  });

  it("rejects a worker bundle without loop-guard support before launch", async () => {
    seedActivePlacement();
    const oldEnvironment = attachedEnvironment();
    oldEnvironment.bootstrapReceipt = {
      ...oldEnvironment.bootstrapReceipt!,
      protocolFeatures: [WORKER_EXECUTION_CONTEXT_PROTOCOL_FEATURE],
    };
    const environments: WorkerTurnEnvironmentService = {
      ...unusedEnvironments(),
      get: vi.fn(() => oldEnvironment),
    };
    const provider = createWorkerSessionTurnPlacementProvider({ environments, placements });
    const runLocal = vi.fn(async () => ({ meta: { durationMs: 1 } }));

    await expect(
      provider.executeTurn(
        {
          sessionId: SESSION_ID,
          sessionKey: SESSION_KEY,
          agentId: "main",
          runId: "run-legacy-worker",
        },
        turn("run-legacy-worker"),
        runLocal,
      ),
    ).rejects.toThrow("reprovision the worker before launch");

    expect(runLocal).not.toHaveBeenCalled();
    expect(environments.acquireTurnCredential).not.toHaveBeenCalled();
    expect(environments.startTunnel).not.toHaveBeenCalled();
    // A capability-fenced bundle cannot serve this or any later turn: the
    // placement must be failed so dispatch reprovisions a current bundle
    // instead of re-selecting this unusable worker.
    expect(placements.get(SESSION_ID)).toMatchObject({
      state: "failed",
      turnClaim: null,
      recoveryError: expect.stringContaining("loop-guard capability"),
    });
  });

  it("serializes the resolved loop-guard config for a loop-guard capable bundle", async () => {
    seedActivePlacement();
    let capturedPlan: WorkerLaunchPlan | undefined;
    const tunnel: WorkerTunnelHandle = {
      environmentId: ENVIRONMENT_ID,
      ownerEpoch: OWNER_EPOCH,
      launchTurn: vi.fn(async (request): Promise<SpawnResult> => {
        capturedPlan = request.plan;
        request.onDispatchReady?.();
        const completed = openSessionManager();
        const leafId = completed.appendMessage(
          makeAgentAssistantMessage({
            content: [{ type: "text", text: "Worker reply" }],
            timestamp: 21,
          }),
        );
        createWorkerSessionPlacementGate(placements).updateAckCursors({
          claim: request.turnClaim,
          transcriptSeq: 2,
          liveSeq: 1,
        });
        return {
          stdout: JSON.stringify({
            status: "completed",
            transcriptLeafId: leafId,
            transcriptNextSeq: (placements.get(SESSION_ID)?.lastTranscriptAckCursor ?? 0) + 1,
          }),
          stderr: "",
          code: 0,
          signal: null,
          killed: false,
          termination: "exit",
        };
      }),
      runWorkspaceCommand: vi.fn(),
      quiesceWorkspace: vi.fn(async () => ({
        assertActive: vi.fn(async () => {}),
        resume: vi.fn(async () => {}),
      })),
      syncWorkspace: vi.fn(async () => {
        throw new Error("unexpected workspace sync");
      }),
      reconcileWorkspace: vi.fn(async (request) => {
        request.journal.commit(MANIFEST_REF);
        return {
          manifestRef: MANIFEST_REF,
          changed: false,
          verifyStable: async () => {},
          verifyLocalStable: async () => {},
        };
      }),
      stop: vi.fn(async () => {}),
    };
    const baseEnvironment = attachedEnvironment();
    const environments: WorkerTurnEnvironmentService = {
      ...unusedEnvironments(),
      get: vi.fn(() => ({
        ...baseEnvironment,
        bootstrapReceipt: {
          ...baseEnvironment.bootstrapReceipt!,
          protocolFeatures: [
            WORKER_EXECUTION_CONTEXT_PROTOCOL_FEATURE,
            WORKER_LOOP_GUARD_PROTOCOL_FEATURE,
          ],
        },
      })),
      acquireTurnCredential: vi.fn(async () => credential()),
      acknowledgeCredentialDelivery: vi.fn(() => true),
      startTunnel: vi.fn(async () => tunnel),
    };
    const provider = createWorkerSessionTurnPlacementProvider({ environments, placements });

    await provider.executeTurn(
      {
        sessionId: SESSION_ID,
        sessionKey: SESSION_KEY,
        agentId: "main",
        runId: "run-loop-guard-feature",
      },
      {
        ...turn("run-loop-guard-feature"),
        suppressNextUserMessagePersistence: true,
        // Explicit tools.loopDetection block: engages the built-in guard
        // defaults so the serialization path is exercised end to end (guards
        // are opt-in; without the block the resolver yields all-undefined).
        config: {
          agents: {
            defaults: {
              models: {
                "openai/gpt-test": { agentRuntime: { id: "openclaw" } },
              },
            },
          },
          tools: { loopDetection: {} },
        },
      },
      async () => ({ meta: { durationMs: 1 } }),
    );

    expect(capturedPlan?.assignment.loopGuardConfig).toEqual({
      maxTurns: 200,
      maxConsecutiveErrorBatches: 3,
      maxIdleRepeatCalls: 3,
    });
  });

  it("resolves the loop-guard config from the placement agent when the turn omits agentId", async () => {
    seedActivePlacement();
    let capturedPlan: WorkerLaunchPlan | undefined;
    const tunnel: WorkerTunnelHandle = {
      environmentId: ENVIRONMENT_ID,
      ownerEpoch: OWNER_EPOCH,
      launchTurn: vi.fn(async (request): Promise<SpawnResult> => {
        capturedPlan = request.plan;
        request.onDispatchReady?.();
        const completed = openSessionManager();
        const leafId = completed.appendMessage(
          makeAgentAssistantMessage({
            content: [{ type: "text", text: "Worker reply" }],
            timestamp: 21,
          }),
        );
        createWorkerSessionPlacementGate(placements).updateAckCursors({
          claim: request.turnClaim,
          transcriptSeq: 2,
          liveSeq: 1,
        });
        return {
          stdout: JSON.stringify({
            status: "completed",
            transcriptLeafId: leafId,
            transcriptNextSeq: (placements.get(SESSION_ID)?.lastTranscriptAckCursor ?? 0) + 1,
          }),
          stderr: "",
          code: 0,
          signal: null,
          killed: false,
          termination: "exit",
        };
      }),
      runWorkspaceCommand: vi.fn(),
      quiesceWorkspace: vi.fn(async () => ({
        assertActive: vi.fn(async () => {}),
        resume: vi.fn(async () => {}),
      })),
      syncWorkspace: vi.fn(async () => {
        throw new Error("unexpected workspace sync");
      }),
      reconcileWorkspace: vi.fn(async (request) => {
        request.journal.commit(MANIFEST_REF);
        return {
          manifestRef: MANIFEST_REF,
          changed: false,
          verifyStable: async () => {},
          verifyLocalStable: async () => {},
        };
      }),
      stop: vi.fn(async () => {}),
    };
    const baseEnvironment = attachedEnvironment();
    const environments: WorkerTurnEnvironmentService = {
      ...unusedEnvironments(),
      get: vi.fn(() => ({
        ...baseEnvironment,
        bootstrapReceipt: {
          ...baseEnvironment.bootstrapReceipt!,
          protocolFeatures: [
            WORKER_EXECUTION_CONTEXT_PROTOCOL_FEATURE,
            WORKER_LOOP_GUARD_PROTOCOL_FEATURE,
          ],
        },
      })),
      acquireTurnCredential: vi.fn(async () => credential()),
      acknowledgeCredentialDelivery: vi.fn(() => true),
      startTunnel: vi.fn(async () => tunnel),
    };
    const provider = createWorkerSessionTurnPlacementProvider({ environments, placements });
    // Annotated as SessionPlacementTurnParams so `agentId` is optional and can
    // be deleted: `turn.agentId` may be omitted, and the placement is the
    // authoritative agent identity.
    const omittedTurn: SessionPlacementTurnParams = {
      ...turn("run-loop-guard-omitted-agent"),
      config: {
        agents: {
          defaults: {
            models: {
              "openai/gpt-test": { agentRuntime: { id: "openclaw" } },
            },
          },
          entries: {
            main: {
              tools: { loopDetection: { enabled: false } },
            },
          },
        },
      },
    };
    delete omittedTurn.agentId;

    await provider.executeTurn(
      {
        sessionId: SESSION_ID,
        sessionKey: SESSION_KEY,
        agentId: "main",
        runId: "run-loop-guard-omitted-agent",
      },
      omittedTurn,
      async () => ({ meta: { durationMs: 1 } }),
    );

    expect(capturedPlan?.assignment.loopGuardConfig).toEqual({
      maxTurns: undefined,
      maxConsecutiveErrorBatches: undefined,
      maxIdleRepeatCalls: undefined,
    });
  });
});
