// Covers the worker session loop-guard resolution in the three operator
// states: no serialized state (built-in defaults, guards on), an opt-out
// (`enabled: false` -> all-undefined), and per-agent limits resolved by the
// gateway and carried across the process boundary in the launch descriptor.
import { describe, expect, it } from "vitest";
import { resolveWorkerSessionLoopGuardConfig } from "./embedded-agent.runtime.js";

describe("resolveWorkerSessionLoopGuardConfig", () => {
  it("defaults to the built-in runtime defaults when no state is serialized", () => {
    expect(resolveWorkerSessionLoopGuardConfig(undefined)).toEqual({
      maxTurns: 200,
      maxConsecutiveErrorBatches: 3,
      maxIdleRepeatCalls: 3,
    });
  });

  it("honors a gateway-serialized opt-out (enabled: false) as all-undefined", () => {
    expect(
      resolveWorkerSessionLoopGuardConfig({
        maxTurns: undefined,
        maxConsecutiveErrorBatches: undefined,
        maxIdleRepeatCalls: undefined,
      }),
    ).toEqual({
      maxTurns: undefined,
      maxConsecutiveErrorBatches: undefined,
      maxIdleRepeatCalls: undefined,
    });
  });

  it("honors gateway-serialized per-agent limits", () => {
    expect(
      resolveWorkerSessionLoopGuardConfig({
        maxTurns: 50,
        maxConsecutiveErrorBatches: 3,
        maxIdleRepeatCalls: 5,
      }),
    ).toEqual({
      maxTurns: 50,
      maxConsecutiveErrorBatches: 3,
      maxIdleRepeatCalls: 5,
    });
  });
});
