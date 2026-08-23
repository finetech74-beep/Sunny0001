// Covers the runLoop guard config resolver: built-in defaults, per-key
// overrides, the `enabled: false` kill switch, and agent-over-global cascade.
import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  resolveLoopGuardRuntimeConfig,
  resolveToolLoopDetectionConfig,
} from "./tool-loop-detection-config.js";

describe("resolveLoopGuardRuntimeConfig", () => {
  it("keeps every guard off when no loopDetection block exists (opt-in)", () => {
    expect(resolveLoopGuardRuntimeConfig({})).toEqual({
      maxTurns: undefined,
      maxConsecutiveErrorBatches: undefined,
      maxIdleRepeatCalls: undefined,
    });
    expect(resolveLoopGuardRuntimeConfig({ cfg: { tools: {} } })).toEqual({
      maxTurns: undefined,
      maxConsecutiveErrorBatches: undefined,
      maxIdleRepeatCalls: undefined,
    });
  });

  it("engages the built-in defaults when an explicit block exists", () => {
    expect(resolveLoopGuardRuntimeConfig({ cfg: { tools: { loopDetection: {} } } })).toEqual({
      maxTurns: 200,
      maxConsecutiveErrorBatches: 3,
      maxIdleRepeatCalls: 3,
    });
  });

  it("applies per-key overrides on top of the defaults", () => {
    const cfg: OpenClawConfig = {
      tools: {
        loopDetection: { turnLimit: 50, maxIdleRepeatCalls: 5 },
      },
    };
    expect(resolveLoopGuardRuntimeConfig({ cfg })).toEqual({
      maxTurns: 50,
      maxConsecutiveErrorBatches: 3,
      maxIdleRepeatCalls: 5,
    });
  });

  it("disables every guard when enabled is explicitly false", () => {
    const cfg: OpenClawConfig = {
      tools: { loopDetection: { enabled: false, turnLimit: 1 } },
    };
    expect(resolveLoopGuardRuntimeConfig({ cfg })).toEqual({
      maxTurns: undefined,
      maxConsecutiveErrorBatches: undefined,
      maxIdleRepeatCalls: undefined,
    });
  });

  it("cascades per-agent values over global values", () => {
    const cfg: OpenClawConfig = {
      tools: { loopDetection: { turnLimit: 300, maxConsecutiveErrorBatches: 4 } },
      agents: {
        list: [
          {
            id: "worker",
            tools: { loopDetection: { turnLimit: 25 } },
          },
        ],
      },
    };
    expect(resolveLoopGuardRuntimeConfig({ cfg, agentId: "worker" })).toEqual({
      maxTurns: 25,
      maxConsecutiveErrorBatches: 4,
      maxIdleRepeatCalls: 3,
    });
    // Other agents keep the global values.
    expect(resolveLoopGuardRuntimeConfig({ cfg, agentId: "other" })).toEqual({
      maxTurns: 300,
      maxConsecutiveErrorBatches: 4,
      maxIdleRepeatCalls: 3,
    });
  });

  it("lets a per-agent enabled:false override a global enabled:true", () => {
    const cfg: OpenClawConfig = {
      tools: { loopDetection: { enabled: true } },
      agents: {
        list: [{ id: "worker", tools: { loopDetection: { enabled: false } } }],
      },
    };
    expect(resolveLoopGuardRuntimeConfig({ cfg, agentId: "worker" })).toEqual({
      maxTurns: undefined,
      maxConsecutiveErrorBatches: undefined,
      maxIdleRepeatCalls: undefined,
    });
    expect(resolveLoopGuardRuntimeConfig({ cfg, agentId: "other" })).toEqual({
      maxTurns: 200,
      maxConsecutiveErrorBatches: 3,
      maxIdleRepeatCalls: 3,
    });
  });
});

describe("resolveToolLoopDetectionConfig merge", () => {
  it("merges agent keys over global keys field by field", () => {
    const cfg: OpenClawConfig = {
      tools: {
        loopDetection: {
          enabled: true,
          turnLimit: 100,
          maxConsecutiveErrorBatches: 5,
          maxIdleRepeatCalls: 7,
        },
      },
      agents: {
        list: [
          {
            id: "worker",
            tools: { loopDetection: { turnLimit: 40, maxIdleRepeatCalls: 2 } },
          },
        ],
      },
    };
    expect(resolveToolLoopDetectionConfig({ cfg, agentId: "worker" })).toEqual({
      enabled: true,
      turnLimit: 40,
      maxConsecutiveErrorBatches: 5,
      maxIdleRepeatCalls: 2,
    });
  });
});
