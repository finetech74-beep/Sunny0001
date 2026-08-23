/**
 * Tool loop-detection config resolver.
 * Overlays per-agent loop detection settings on global tool defaults while
 * preserving the per-agent enabled override.
 */
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { ToolLoopDetectionConfig } from "../config/types.tools.js";
import { resolveAgentConfig } from "./agent-scope.js";

/** Built-in runtime defaults for the runLoop guards (confirmed by product: 200/3/3). */
const LOOP_GUARD_DEFAULT_MAX_TURNS = 200;
const LOOP_GUARD_DEFAULT_MAX_CONSECUTIVE_ERROR_BATCHES = 3;
const LOOP_GUARD_DEFAULT_MAX_IDLE_REPEAT_CALLS = 3;

/** Effective runLoop guard values for an agent-core Agent. `undefined` disables a guard. */
export type LoopGuardRuntimeConfig = {
  maxTurns: number | undefined;
  maxConsecutiveErrorBatches: number | undefined;
  maxIdleRepeatCalls: number | undefined;
};

/** Resolves effective tool loop-detection config by overlaying agent settings on globals. */
export function resolveToolLoopDetectionConfig(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
}): ToolLoopDetectionConfig | undefined {
  const global = params.cfg?.tools?.loopDetection;
  const agent =
    params.agentId && params.cfg
      ? resolveAgentConfig(params.cfg, params.agentId)?.tools?.loopDetection
      : undefined;

  if (!agent) {
    return global;
  }
  if (!global) {
    return agent;
  }

  return {
    enabled: agent.enabled ?? global.enabled,
    turnLimit: agent.turnLimit ?? global.turnLimit,
    maxConsecutiveErrorBatches:
      agent.maxConsecutiveErrorBatches ?? global.maxConsecutiveErrorBatches,
    maxIdleRepeatCalls: agent.maxIdleRepeatCalls ?? global.maxIdleRepeatCalls,
  };
}

/**
 * Resolves the runLoop guard values for a runtime-created agent.
 *
 * The guards are opt-in: when no `tools.loopDetection` block is configured
 * (global or per-agent), all guards stay disabled and runtime behavior is
 * unchanged from the pre-guard build. An explicit block engages the built-in
 * defaults (200 turns / 3 error batches / 3 idle repeats) unless
 * `enabled: false` opts out; per-key overrides cascade agent-over-global.
 */
export function resolveLoopGuardRuntimeConfig(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
}): LoopGuardRuntimeConfig {
  const loopDetection = resolveToolLoopDetectionConfig(params);
  if (loopDetection === undefined) {
    // No block configured anywhere: preserve pre-guard behavior. The guards
    // engage only when an operator explicitly opts in by adding a
    // `tools.loopDetection` block.
    return {
      maxTurns: undefined,
      maxConsecutiveErrorBatches: undefined,
      maxIdleRepeatCalls: undefined,
    };
  }
  if (loopDetection.enabled === false) {
    return {
      maxTurns: undefined,
      maxConsecutiveErrorBatches: undefined,
      maxIdleRepeatCalls: undefined,
    };
  }
  return {
    maxTurns: loopDetection.turnLimit ?? LOOP_GUARD_DEFAULT_MAX_TURNS,
    maxConsecutiveErrorBatches:
      loopDetection.maxConsecutiveErrorBatches ?? LOOP_GUARD_DEFAULT_MAX_CONSECUTIVE_ERROR_BATCHES,
    maxIdleRepeatCalls:
      loopDetection.maxIdleRepeatCalls ?? LOOP_GUARD_DEFAULT_MAX_IDLE_REPEAT_CALLS,
  };
}
