import { describe, expect, it } from "vitest";
import { findLegacyConfigIssues } from "../../../config/legacy.js";
import { LEGACY_CONFIG_MIGRATIONS_RUNTIME_GATEWAY } from "./legacy-config-migrations.runtime.gateway.js";
import { LEGACY_CONFIG_MIGRATIONS_RUNTIME_RETIRED } from "./legacy-config-migrations.runtime.retired.js";
import {
  applyAll,
  configWithPath,
  getPath,
} from "./legacy-config-migrations.runtime.retired.test-support.js";

describe("retired runtime config migrations", () => {
  it.each([
    ["a normal registration", [{ event: "command:new", module: "hooks/legacy.js" }]],
    ["an empty array", []],
    ["null", null],
    ["a malformed scalar", "hooks/legacy.js"],
    ["a malformed object", { module: "hooks/legacy.js" }],
  ])("detects hooks.internal.handlers by key presence for %s", (_label, handlers) => {
    const issues = findLegacyConfigIssues({ hooks: { internal: { handlers } } });

    expect(issues).toContainEqual({
      path: "hooks.internal.handlers",
      message: expect.stringContaining("hooks.internal.handlers is retired"),
    });
  });

  it("removes retired hook registrations while preserving canonical siblings", () => {
    const migration = LEGACY_CONFIG_MIGRATIONS_RUNTIME_RETIRED.find(
      (candidate) => candidate.id === "runtime.retired-internal-hook-handlers",
    );
    expect(migration).toBeDefined();
    const raw = {
      hooks: {
        internal: {
          enabled: true,
          handlers: [{ event: "command:new", module: "hooks/legacy.js" }],
          entries: { canonical: { enabled: true } },
          load: { extraDirs: ["/opt/openclaw/hooks"] },
          sibling: "preserved",
        },
      },
    };
    const changes: string[] = [];

    migration?.apply(raw, changes);

    expect(raw.hooks.internal).toEqual({
      enabled: true,
      entries: { canonical: { enabled: true } },
      load: { extraDirs: ["/opt/openclaw/hooks"] },
      sibling: "preserved",
    });
    expect(changes).toEqual([
      "Removed retired hooks.internal.handlers registrations; hook files must be migrated separately.",
    ]);
  });

  it.each([
    ["no canonical siblings", {}, {}],
    [
      "empty canonical siblings",
      { entries: {}, load: { extraDirs: [] } },
      {
        entries: {},
        load: { extraDirs: [] },
      },
    ],
    ["blank extra directories", { load: { extraDirs: ["  "] } }, { load: { extraDirs: ["  "] } }],
  ])("removes legacy-only enabled for %s", (_label, siblings, expected) => {
    const migration = LEGACY_CONFIG_MIGRATIONS_RUNTIME_RETIRED.find(
      (candidate) => candidate.id === "runtime.retired-internal-hook-handlers",
    );
    const raw = {
      hooks: { internal: { enabled: true, handlers: [], ...structuredClone(siblings) } },
    };
    const changes: string[] = [];

    migration?.apply(raw, changes);

    expect(raw.hooks.internal).toEqual(expected);
    expect(changes).toEqual([
      "Removed retired hooks.internal.handlers registrations; hook files must be migrated separately.",
      "Removed legacy-only hooks.internal.enabled to avoid enabling broad hook discovery.",
    ]);
  });

  it.each([
    ["named entries", { enabled: true, entries: { canonical: { enabled: false } } }],
    ["extra directories", { enabled: true, load: { extraDirs: ["/opt/openclaw/hooks"] } }],
    ["explicit disablement", { enabled: false }],
  ])("preserves canonical enabled state for %s", (_label, expected) => {
    const migration = LEGACY_CONFIG_MIGRATIONS_RUNTIME_RETIRED.find(
      (candidate) => candidate.id === "runtime.retired-internal-hook-handlers",
    );
    const raw = { hooks: { internal: { ...structuredClone(expected), handlers: null } } };
    const changes: string[] = [];

    migration?.apply(raw, changes);

    expect(raw.hooks.internal).toEqual(expected);
    const rerunChanges: string[] = [];
    migration?.apply(raw, rerunChanges);
    expect(rerunChanges).toEqual([]);
  });

  it("explains the required manual migration before doctor removes registrations", () => {
    const migration = LEGACY_CONFIG_MIGRATIONS_RUNTIME_RETIRED.find(
      (candidate) => candidate.id === "runtime.retired-internal-hook-handlers",
    );
    const message = migration?.legacyRules?.[0]?.message ?? "";

    expect(message).toContain("managed/workspace hook directory");
    expect(message).toContain("HOOK.md + handler file");
    expect(message.indexOf("Move each module")).toBeLessThan(message.indexOf("doctor --fix"));
    expect(message).toContain("removes retired registrations");
    expect(message).toContain("does not materialize executable files");
  });

  it.each([
    [
      "strips the retired compaction gate while keeping an enabled byte threshold",
      { truncateAfterCompaction: true, maxActiveTranscriptBytes: "20mb" },
      { maxActiveTranscriptBytes: "20mb" },
      ["Removed retired agents.defaults.compaction.truncateAfterCompaction."],
      true,
    ],
    [
      "preserves an explicit retired compaction opt-out",
      { truncateAfterCompaction: false, maxActiveTranscriptBytes: "20mb" },
      {},
      [
        "Removed maxActiveTranscriptBytes to preserve truncateAfterCompaction: false.",
        "Removed retired agents.defaults.compaction.truncateAfterCompaction.",
      ],
      false,
    ],
    [
      "strips the retired compaction gate without adding a byte threshold",
      { truncateAfterCompaction: true },
      {},
      ["Removed retired agents.defaults.compaction.truncateAfterCompaction."],
      false,
    ],
    [
      "leaves compaction config without the retired gate untouched",
      { maxActiveTranscriptBytes: "20mb" },
      { maxActiveTranscriptBytes: "20mb" },
      [],
      false,
    ],
  ] as const)("%s", (_name, compaction, expected, expectedChanges, checkRule) => {
    const migration = LEGACY_CONFIG_MIGRATIONS_RUNTIME_RETIRED.find(
      (candidate) => candidate.id === "runtime.retired-config-keys",
    );
    expect(migration).toBeDefined();
    const raw = { agents: { defaults: { compaction: structuredClone(compaction) } } };
    const changes: string[] = [];

    migration?.apply(raw, changes);

    expect(raw.agents.defaults.compaction).toEqual(expected);
    expect(changes).toEqual(expectedChanges);
    if (checkRule) {
      const retiredRule = migration?.legacyRules?.find(
        (candidate) =>
          candidate.path.join(".") === "agents.defaults.compaction.truncateAfterCompaction",
      );
      expect(retiredRule?.message).toBe(
        'agents.defaults.compaction.truncateAfterCompaction is retired; byte-triggered compaction now opts in via maxActiveTranscriptBytes alone. Run "openclaw doctor --fix".',
      );
    }
  });

  it.each([
    [
      "removes the retired device-auth bypass when it was enabled",
      true,
      "Removed retired gateway.controlUi.dangerouslyDisableDeviceAuth legacy config.",
    ],
    [
      "removes a disabled retired device-auth bypass",
      false,
      "Removed retired gateway.controlUi.dangerouslyDisableDeviceAuth legacy config.",
    ],
  ] as const)("%s", (_name, bypassEnabled, expectedChange) => {
    const migration = LEGACY_CONFIG_MIGRATIONS_RUNTIME_GATEWAY.find(
      (candidate) => candidate.id === "gateway.control-ui-device-auth-bypass->pairing-migration",
    );
    expect(migration).toBeDefined();
    const raw = { gateway: { controlUi: { dangerouslyDisableDeviceAuth: bypassEnabled } } };
    const changes: string[] = [];

    if (!bypassEnabled) {
      expect(migration?.legacyRules?.[0]?.match?.(false, raw)).toBe(true);
    }
    migration?.apply(raw, changes);

    expect(raw).not.toHaveProperty("gateway.controlUi.dangerouslyDisableDeviceAuth");
    expect(changes).toEqual([expectedChange]);
    if (bypassEnabled) {
      expect(migration?.legacyRules?.[0]?.message).toContain("retired and ignored");
    }
  });

  it("consolidates modality model lists with capability tags and exact deduplication", () => {
    const result = applyAll({
      tools: {
        media: {
          models: [{ provider: "openai", model: "shared", capabilities: ["image"] }],
          image: {
            enabled: true,
            models: [{ provider: "openai", model: "shared" }],
          },
          audio: {
            timeoutSeconds: 20,
            models: [
              { provider: "deepgram", model: "nova-3" },
              { provider: "deepgram", model: "nova-3" },
              { provider: "local", model: "same", timeoutSeconds: 20 },
            ],
          },
          video: { models: [{ provider: "local", model: "same", timeoutSeconds: 20 }] },
        },
      },
    });

    expect(result.raw).toEqual({
      tools: {
        media: {
          models: [
            { provider: "openai", model: "shared", capabilities: ["image"] },
            {
              provider: "deepgram",
              model: "nova-3",
              capabilities: ["audio"],
            },
            {
              provider: "local",
              model: "same",
              timeoutSeconds: 20,
              capabilities: ["audio"],
            },
            {
              provider: "local",
              model: "same",
              timeoutSeconds: 20,
              capabilities: ["video"],
            },
            { provider: "openai", model: "shared", capabilities: ["image"] },
          ],
          image: { enabled: true },
          audio: { timeoutSeconds: 20 },
        },
      },
    });
  });

  it("keeps modality defaults for auto-detection and preserves distinct legacy entries", () => {
    const result = applyAll({
      tools: {
        media: {
          models: [
            { provider: "openai", model: "shared", capabilities: ["image", "audio"] },
            { provider: "fallback", capabilities: ["audio"] },
          ],
          image: {
            timeoutSeconds: 180,
            models: [{ provider: "openai", model: "shared", prompt: "Describe details" }],
          },
          audio: {
            language: "en",
            models: [{ provider: "local-default" }],
          },
        },
      },
    });

    expect(getPath(result.raw, "tools.media.models")).toEqual([
      {
        provider: "openai",
        model: "shared",
        prompt: "Describe details",
        capabilities: ["image"],
      },
      { provider: "local-default", capabilities: ["audio"] },
      { provider: "openai", model: "shared", capabilities: ["image", "audio"] },
      { provider: "fallback", capabilities: ["audio"] },
    ]);
    expect(getPath(result.raw, "tools.media.image.timeoutSeconds")).toBe(180);
    expect(getPath(result.raw, "tools.media.audio.language")).toBe("en");
  });

  it("preserves independent fallback order across capability lists", () => {
    const result = applyAll({
      tools: {
        media: {
          image: { models: ["a", "b", "c"].map((model) => ({ provider: "p", model })) },
          audio: { models: ["c", "b", "a"].map((model) => ({ provider: "p", model })) },
        },
      },
    });
    const models = getPath(result.raw, "tools.media.models") as Array<{
      model: string;
      capabilities: string[];
    }>;
    expect(
      models.filter((model) => model.capabilities.includes("image")).map((model) => model.model),
    ).toEqual(["a", "b", "c"]);
    expect(
      models.filter((model) => model.capabilities.includes("audio")).map((model) => model.model),
    ).toEqual(["c", "b", "a"]);
  });

  it("preserves explicit legacy capability filtering", () => {
    const result = applyAll({
      tools: {
        media: {
          image: {
            models: [
              { provider: "skip", model: "audio-only", capabilities: ["audio"] },
              {
                provider: "keep",
                model: "image-first",
                capabilities: ["image", "audio"],
              },
            ],
          },
        },
      },
    });

    expect(getPath(result.raw, "tools.media.models")).toEqual([
      { provider: "keep", model: "image-first", capabilities: ["image"] },
    ]);
    expect(getPath(result.raw, "tools.media.image.preferredModel")).toBeUndefined();
  });
  it.each([
    "systemAgent",
    "marketplaces",
    "cli.banner.taglineMode",
    "commitments",
    "auth.cooldowns",
    "secrets.resolution",
    "browser.remoteCdpTimeoutMs",
    "browser.tabCleanup.idleMinutes",
    "tools.loopDetection.warningThreshold",
    "tools.loopDetection.detectors",
    "agents.defaults.compaction.reserveTokens",
    "agents.defaults.compaction.reserveTokensFloor",
    "agents.defaults.compaction.maxHistoryShare",
    "agents.defaults.contextPruning.softTrim",
    "memory.search.chunking",
    "memory.search.cache.maxEntries",
    "agents.defaults.cliBackends.codex.reliability.outputLimits",
    "agents.defaults.cliBackends.codex.reliability.watchdog.fresh.noOutputTimeoutMs",
    "agents.defaults.runRetries",
    "agents.list.0.compaction.reserveTokens",
    "agents.list.0.contextPruning.softTrimRatio",
    "agents.list.0.memory.search.chunking",
    "agents.list.0.cliBackends.codex.reliability.outputLimits",
    "agents.list.0.runRetries",
    "agents.list.0.tools.loopDetection.warningThreshold",
    "agents.list.0.tools.loopDetection.detectors",
    "agents.entries.worker.contextPruning.softTrimRatio",
    "agents.entries.worker.memory.search.chunking",
    "gateway.handshakeTimeoutMs",
    "gateway.channelHealthCheckMinutes",
    "gateway.reload.debounceMs",
    "gateway.reload.deferralTimeoutMs",
    "gateway.http.endpoints.chatCompletions.maxBodyBytes",
    "gateway.http.endpoints.responses.maxBodyBytes",
    "session.typingIntervalSeconds",
    "session.writeLock",
    "session.agentToAgent.maxPingPongTurns",
    "cron.maxConcurrentRuns",
    "cron.triggers.minIntervalMs",
    "cron.retry",
    "diagnostics.stuckSessionWarnMs",
    "diagnostics.memoryPressureSnapshot",
    "diagnostics.memoryPressureBundle",
    "messages.queue.debounceMs",
    "messages.statusReactions.timing",
    "acp.stream.coalesceIdleMs",
    "acp.stream.hiddenBoundarySeparator",
    "acp.maxConcurrentSessions",
    "acp.runtime.ttlMinutes",
    "mcp.sessionIdleTtlMs",
    "worktrees",
    "transcripts.maxUtterances",
    "hooks.maxBodyBytes",
    "update.auto.stableDelayHours",
  ] as const)("strips retired tuning knob %s", (path) => {
    const result = applyAll(configWithPath(path));
    expect(getPath(result.raw, path)).toBeUndefined();
    expect(result.changes).toContain(
      "Removed retired runtime tuning knobs; built-in defaults now apply.",
    );
  });

  it("strips retired channel progress render keys and prunes emptied parents", () => {
    const result = applyAll({
      channels: {
        slack: {
          streaming: { progress: { render: "rich", maxLines: 4 } },
        },
        discord: {
          accounts: {
            main: { streaming: { progress: { render: "text" } } },
          },
        },
      },
    });

    expect(result.raw).toEqual({
      channels: {
        slack: {
          streaming: { progress: { maxLines: 4 } },
        },
        discord: {
          accounts: { main: {} },
        },
      },
    });
    expect(result.changes).toContain(
      "Removed retired runtime tuning knobs; built-in defaults now apply.",
    );
  });

  it("preserves wildcard entries while pruning emptied named descendants", () => {
    const result = applyAll({
      cloudWorkers: {
        profiles: {
          keep: { lifetime: "1h", region: "eu" },
          prune: { lifetime: "1h" },
          malformed: "keep",
        },
      },
      agents: {
        defaults: {
          cliBackends: {
            keep: { reliability: { outputLimits: { maxChars: 1 }, enabled: true } },
            prune: { reliability: { outputLimits: { maxChars: 1 } } },
            malformed: null,
          },
        },
      },
    });

    expect(result.raw).toMatchObject({
      cloudWorkers: {
        profiles: {
          keep: { region: "eu" },
          prune: {},
          malformed: "keep",
        },
      },
      agents: {
        defaults: {
          cliBackends: {
            keep: { reliability: { enabled: true } },
            prune: {},
            malformed: null,
          },
        },
      },
    });
    expect(result.changes).toEqual([
      "Applied tier-eval tranche retirements; canonical settings and built-in defaults now apply.",
      "Removed retired runtime tuning knobs; built-in defaults now apply.",
    ]);
  });

  it("visits channel roots before ordered object-shaped accounts", () => {
    const result = applyAll({
      channels: {
        googlechat: {
          serviceAccountRef: "root-google",
          accounts: {
            z: { serviceAccountRef: "z-google" },
            malformed: "keep-google",
            a: { serviceAccountRef: "a-google" },
          },
        },
        slack: {
          identity: "root-slack",
          accounts: {
            z: { identity: "z-slack", postAs: "canonical-z" },
            malformed: 42,
            a: { identity: "a-slack" },
          },
        },
        imessage: {
          coalesceSameSenderDms: true,
          accounts: {
            z: { coalesceSameSenderDms: true },
            malformed: false,
            a: { coalesceSameSenderDms: true },
          },
        },
      },
    });

    expect(result.raw).toMatchObject({
      channels: {
        googlechat: {
          serviceAccount: "root-google",
          accounts: {
            z: { serviceAccount: "z-google" },
            malformed: "keep-google",
            a: { serviceAccount: "a-google" },
          },
        },
        slack: {
          postAs: "root-slack",
          accounts: {
            z: { postAs: "canonical-z" },
            malformed: 42,
            a: { postAs: "a-slack" },
          },
        },
        imessage: {
          accounts: {
            z: {},
            malformed: false,
            a: {},
          },
        },
      },
    });
    expect(result.changes).toEqual([
      "Moved channels.googlechat.serviceAccountRef → channels.googlechat.serviceAccount.",
      "Moved channels.googlechat.accounts.z.serviceAccountRef → channels.googlechat.accounts.z.serviceAccount.",
      "Moved channels.googlechat.accounts.a.serviceAccountRef → channels.googlechat.accounts.a.serviceAccount.",
      "Applied tier-eval tranche retirements; canonical settings and built-in defaults now apply.",
      "Moved channels.slack.identity → channels.slack.postAs.",
      "Removed channels.slack.accounts.z.identity (channels.slack.accounts.z.postAs already set).",
      "Moved channels.slack.accounts.a.identity → channels.slack.accounts.a.postAs.",
      "Removed channels.imessage.coalesceSameSenderDms.",
      "Removed channels.imessage.accounts.z.coalesceSameSenderDms.",
      "Removed channels.imessage.accounts.a.coalesceSameSenderDms.",
    ]);
  });
});
