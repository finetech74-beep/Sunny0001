---
summary: "How to enable guardrails that detect repetitive tool-call loops"
title: "Tool-loop detection"
read_when:
  - A user reports agents getting stuck repeating tool calls
  - You need to control repetitive-call protection
  - You are editing agent tool/runtime policies
  - You hit `compaction_loop_persisted` aborts after a context-overflow retry
---

OpenClaw has three cooperating guardrails against runaway loop behavior, all
configured under `tools.loopDetection`:

1. **RunLoop guards** (opt-in) - three hard cutoffs inside
   the agent-core run loop: a maximum assistant-turn count, a maximum
   consecutive all-error tool batches, and a maximum identical repeated tool
   call. They end the run gracefully instead of burning tokens. They engage
   only when a `tools.loopDetection` block is configured (built-in defaults
   `200` / `3` / `3`); with no block anywhere, behavior is unchanged from the
   pre-guard build.
2. **Loop detection** (`enabled`) - disabled by default. Watches the rolling
   tool-call history for repeated patterns and unknown-tool retries.
3. **Post-compaction guard** - enabled whenever
   `enabled` is not explicitly `false`. Arms after every compaction-retry and
   aborts the run if the agent repeats the same `(tool, args, result)` triple
   within the window.

Set `tools.loopDetection.enabled: false` to silence all of them.

## Why this exists

- Detect repetitive sequences that make no progress.
- Detect high-frequency no-result loops (same tool, same inputs, repeated
  errors).
- Detect specific repeated-call patterns for known polling tools.
- Break context-overflow -> compaction -> same-loop cycles instead of letting
  them run indefinitely.
- Bound turns even when a loop hides inside **successful** tool output (e.g.
  an HTTP 429 masked as a normal response) - the idle-repeat guard keys on the
  tool name and arguments only, never on results.

## Configuration block

Global setting:

```json5
{
  tools: {
    loopDetection: {
      // Master switch. `false` disables everything below.
      enabled: false,
      // Optional per-guard overrides (defaults: 200 / 3 / 3):
      turnLimit: 200,
      maxConsecutiveErrorBatches: 3,
      maxIdleRepeatCalls: 3,
    },
  },
}
```

Per-agent override (optional, at `agents.entries.*.tools.loopDetection`):

```json5
{
  agents: {
    entries: {
      "safe-runner": {
        default: true,
        tools: {
          loopDetection: {
            enabled: true,
            turnLimit: 50,
          },
        },
      },
    },
  },
}
```

The per-agent setting overrides the global setting field by field.

You can also enable the global rolling-history detectors in **Settings -> Labs** in the Control UI.

### Field behavior

| Field                        | Default | Effect                                                                                                            |
| ---------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `enabled`                    | unset   | Master switch. `false` disables the runLoop guards, the rolling-history detectors, and the post-compaction guard. |
| `turnLimit`                  | `200`   | Maximum assistant turns in one run before graceful termination (agent-core `maxTurns`).                           |
| `maxConsecutiveErrorBatches` | `3`     | Maximum consecutive tool batches in which every call errored; any successful result resets the streak.            |
| `maxIdleRepeatCalls`         | `3`     | Maximum consecutive tool calls with the same name and identical arguments; fires even when results succeed.       |

For `exec`, no-progress hashing compares stable command outcomes (status,
exit code, timed-out flag, output) and ignores volatile runtime metadata such
as duration, PID, session ID, and working directory. Outbound message-send
results are hashed with volatile per-call ids (message id, file id, timestamp)
stripped, so a "sent" result does not look identical to a different "sent"
result. When a run id is available, history is evaluated only within that run,
so scheduled heartbeat cycles and fresh runs do not inherit stale loop counts
from earlier runs.

## RunLoop guards

The three runLoop guards live in the agent-core loop that drives main,
embedded, worker, and sub-agent runs. They are **opt-in**: they engage only
when a `tools.loopDetection` block is configured, with built-in defaults
(`200` turns, `3` consecutive error batches, `3` idle repeats). With no
`tools.loopDetection` block anywhere, every guard stays off and runtime
behavior is unchanged from the pre-guard build. Per-key values in the block
override the defaults; `tools.loopDetection.enabled: false` disables all
three.

- **Turn limit** (`turnLimit` / `maxTurns`): counts assistant responses in one
  run. Reaching the limit stops the run with a terminal assistant message
  instead of making another provider request, so no extra tokens are burned.
- **Consecutive error batches** (`maxConsecutiveErrorBatches`): counts tool
  batches in which _every_ finalized call errored. Any successful result (or a
  turn without tool calls) resets the streak. Calls skipped because a steering
  message interrupted the batch are not tool failures and are excluded from
  the count, so consecutive steering interruptions never trip this guard.
- **Idle repeats** (`maxIdleRepeatCalls`): counts consecutive tool calls with
  the same name and byte-identical arguments (stable-stringified). The streak
  resets when the name or arguments change. Results are deliberately ignored,
  so a "successful" output that hides a failure still cannot spin forever.
  Repeats are counted per observed model decision: multiple identical calls
  inside one assistant message (a concurrent parallel batch) count as a single
  occurrence, because no result or retry interval separates them - the streak
  only builds when the identical call repeats across turns, each a provider
  round trip after the model saw the previous result. A turn with no tool
  calls at all neither extends nor resets any streak - the model made no
  repeat decision - so an intervening text-only turn does not mask an idle
  loop.

Guard state is scoped to a single run: continuations and new runs start with a
fresh budget (same semantics as the tool-loop recovery allowance). Termination
is graceful - the run ends with a terminal assistant message and an
`agent_end` event. Steering or follow-up input that was drained into the loop
but not yet processed is **re-enqueued**, so it is not lost: the next run
picks it up.

```json5
{
  tools: {
    loopDetection: {
      enabled: true, // rolling-history detectors + runLoop guards
      turnLimit: 50, // tight budget for long-lived background agents
      maxConsecutiveErrorBatches: 2,
      maxIdleRepeatCalls: 3,
    },
  },
}
```

## Product policy: runLoop guards are opt-in

The runLoop guards are governed by a **deliberate product-policy decision,
approved by the OpenClaw maintainers on 2026-08-23: the guards are opt-in.**
With no `tools.loopDetection` block configured (global or per-agent), every
guard stays disabled and runtime behavior is unchanged from the pre-guard
build. An explicit block engages the built-in defaults (`200` turns / `3`
error batches / `3` idle repeats); `enabled: false` is the explicit opt-out.

- **Default state:** guards disabled. Existing native sessions behave exactly
  as before upgrade — no `tools.loopDetection` block is needed to preserve
  pre-guard behavior, and no guardrail activates without an explicit opt-in.
- **Opt-in:** adding a `tools.loopDetection` block (global at
  `tools.loopDetection`, or per-agent at `agents.entries.*.tools.loopDetection`)
  engages the built-in defaults `200` / `3` / `3`; `enabled: true` or unset
  both engage them.
- **Opt-out:** `tools.loopDetection.enabled: false` is the supported escape
  hatch. Setting it disables the runLoop guards, the rolling-history
  detectors, and the post-compaction guard for that scope (global or
  per-agent).
- **Overrides:** per-key values (`turnLimit`,
  `maxConsecutiveErrorBatches`, `maxIdleRepeatCalls`) tighten or relax the
  defaults; per-agent `agents.entries.*.tools.loopDetection` overrides apply
  field by field on top of the global block.

This section is the product decision record for the opt-in behavior: the docs
(including the config schema baselines) are part of the diff that ships with
the implementation, so the approved strategy is verifiable from the
repository itself rather than from external discussion.

## Recommended setup

- Add a `tools.loopDetection` block when you want the guardrails: the runLoop
  guards engage at 200 turns / 3 error batches / 3 idle repeats with no
  further tuning needed.
- Leave `enabled` **unset** inside the block for most agents: the built-in
  guard defaults apply, and the block is the opt-in.
- For smaller models that want rolling-history detection, set
  `enabled: true` explicitly (the block also engages the runLoop guards).
- Lower `turnLimit` for long-lived background agents where a runaway would be
  most expensive.
- To disable everything — runLoop guards, rolling-history detectors, and the
  post-compaction guard — set `tools.loopDetection.enabled: false` explicitly.

## Post-compaction guard

After a compaction-retry following a context-overflow, the runner arms a
short-window guard on the next few tool calls. If the agent emits the same
`(toolName, argsHash, resultHash)` triple enough times within that window, the guard concludes compaction did not break the
loop and aborts the run with a `compaction_loop_persisted` error.

The guard is gated by the master `tools.loopDetection.enabled` flag with one
twist: it stays **enabled when the flag is unset or `true`**, and only turns
off when the flag is explicitly `false`. This is intentional - the guard
exists to escape compaction loops that would otherwise burn unbounded tokens,
so a no-config user still gets the protection.

```json5
{
  tools: {
    loopDetection: {
      // master switch; set false to disable the guard along with the rolling detectors
      enabled: true,
    },
  },
}
```

- The guard never aborts while results are changing; only byte-identical
  results across the window trigger it.
- It only arms in the immediate aftermath of a compaction-retry, not at other
  points in a run.

<Note>
  The post-compaction guard runs whenever the master flag is not explicitly `false`, even if you never wrote a `tools.loopDetection` block. To verify, look for `post-compaction guard armed for N attempts` in the gateway log immediately after a compaction event.
</Note>

## Logs and expected behavior

When a loop is detected, OpenClaw logs a loop event and either warns or blocks
the next tool-cycle depending on severity, protecting against runaway token
spend and lockups while preserving normal tool access.

- Warnings come first.
- Blocking follows once a pattern persists past the warning threshold.
- In the embedded agent loop, the first critical loop blocks the whole tool
  batch before any tool in that batch runs. The model then gets one more
  response with its normal tools.
- During that response, the model can answer, ask a question, or continue with
  a different tool or different arguments.
- Another critical loop in the same run blocks its whole batch and ends the
  run. A new user run starts with a fresh recovery allowance.
- The post-compaction guard emits `compaction_loop_persisted` errors naming
  the offending tool and identical-call count.

## Related

<CardGroup cols={2}>
  <Card title="Exec approvals" href="/tools/exec-approvals" icon="shield">
    Allow/deny policy for shell execution.
  </Card>
  <Card title="Thinking levels" href="/tools/thinking" icon="brain">
    Reasoning effort levels and provider-policy interaction.
  </Card>
  <Card title="Sub-agents" href="/tools/subagents" icon="users">
    Spawning isolated agents to bound runaway behavior.
  </Card>
  <Card title="Configuration reference" href="/gateway/config-tools#tools-loopdetection" icon="gear">
    Full `tools.loopDetection` schema and merging semantics.
  </Card>
</CardGroup>
