import { describe, expect, it } from "vitest";
import { applyAll, getPath } from "./legacy-config-migrations.runtime.retired.test-support.js";

describe("retired runtime config tranche migrations", () => {
  it("migrates the config tranche while preserving canonical settings", () => {
    const result = applyAll({
      ui: {
        prefs: {
          chatMessageMaxWidth: "82%",
          textScale: 125,
          sidebarLiveActivity: false,
          showAdvancedSettings: true,
        },
      },
      skills: { load: { watch: true, watchDebounceMs: 500 } },
      agents: {
        defaults: {
          typingIntervalSeconds: 6,
          contextLimits: {
            memoryGetMaxChars: 12_000,
            memoryGetDefaultLines: 180,
            toolResultMaxChars: 24_000,
          },
        },
        entries: {
          writer: {
            typingMode: "message",
            typingIntervalSeconds: 8,
            contextLimits: { toolResultMaxChars: 8_000 },
          },
        },
        list: [
          {
            id: "legacy",
            typingIntervalSeconds: 10,
            contextLimits: { memoryGetDefaultLines: 80 },
          },
        ],
      },
      channels: {
        whatsapp: {
          defaultAccount: "Work",
          debounceMs: 2_000,
          accounts: {
            default: { debounceMs: 3_000 },
            work: { debounceMs: 4_000 },
          },
        },
      },
    });

    expect(result.raw).toMatchObject({
      skills: { load: { watch: true } },
      agents: {
        defaults: {
          typingIntervalSeconds: 6,
          contextLimits: { memoryGetMaxChars: 12_000 },
        },
        entries: { writer: { typingMode: "message" } },
        list: [{ id: "legacy" }],
      },
      messages: { inbound: { byChannel: { whatsapp: 4_000 } } },
    });
    expect(result.raw).not.toHaveProperty("ui");
    expect(result.raw).not.toHaveProperty("channels.whatsapp.debounceMs");
    expect(result.raw).not.toHaveProperty("channels.whatsapp.accounts.default.debounceMs");
    expect(result.raw).not.toHaveProperty("channels.whatsapp.accounts.work.debounceMs");
    expect(result.changes).toContain(
      "Collapsed conflicting WhatsApp debounce values into messages.inbound.byChannel.whatsapp using channels.whatsapp.accounts.work.debounceMs (4000 ms); account-specific debounce is no longer supported.",
    );
    expect(result.changes).toContain(
      "Removed browser-local ui.prefs keys: ui.prefs.chatMessageMaxWidth, ui.prefs.textScale, ui.prefs.sidebarLiveActivity, ui.prefs.showAdvancedSettings.",
    );
  });

  it("keeps an existing canonical WhatsApp debounce value", () => {
    const result = applyAll({
      messages: { inbound: { byChannel: { whatsapp: 900 } } },
      channels: {
        whatsapp: {
          debounceMs: 2_000,
          accounts: { work: { debounceMs: 4_000 } },
        },
      },
    });

    expect(result.raw).toHaveProperty("messages.inbound.byChannel.whatsapp", 900);
    expect(result.raw).not.toHaveProperty("channels.whatsapp.debounceMs");
    expect(result.raw).not.toHaveProperty("channels.whatsapp.accounts.work.debounceMs");
  });

  it("preserves accounts.default debounce inheritance for a named default account", () => {
    const result = applyAll({
      channels: {
        whatsapp: {
          defaultAccount: "work",
          debounceMs: 2_000,
          accounts: {
            default: { debounceMs: 3_000 },
            work: { name: "Work" },
          },
        },
      },
    });

    expect(result.raw).toHaveProperty("messages.inbound.byChannel.whatsapp", 3_000);
  });

  it("reports the kept scope when messages.ackReactionScope is already set", () => {
    const result = applyAll({
      messages: { ackReactionScope: "group-mentions" },
      channels: {
        whatsapp: { ackReaction: { emoji: "✅", direct: true, group: "never" } },
      },
    });

    expect(result.raw).not.toHaveProperty("channels.whatsapp.ackReaction");
    expect(result.raw).toHaveProperty("messages.ackReaction", "✅");
    expect(result.raw).toHaveProperty("messages.ackReactionScope", "group-mentions");
    expect(result.changes).toContain(
      'Removed channels.whatsapp.ackReaction; applied effective legacy emoji "✅" to messages.ackReaction; kept existing messages.ackReactionScope over legacy scope "direct".',
    );
    expect(result.changes).not.toContain(
      "Moved translatable channels.whatsapp.ackReaction settings to messages ack settings.",
    );
  });

  it("reports the kept emoji when messages.ackReaction is already set", () => {
    const result = applyAll({
      messages: { ackReaction: "🔥" },
      channels: {
        whatsapp: { ackReaction: { emoji: "✅", direct: false, group: "always" } },
      },
    });

    expect(result.raw).toHaveProperty("messages.ackReaction", "🔥");
    expect(result.raw).toHaveProperty("messages.ackReactionScope", "group-all");
    expect(result.changes).toContain(
      'Removed channels.whatsapp.ackReaction; applied legacy scope "group-all" to messages.ackReactionScope; kept existing messages.ackReaction over effective legacy emoji "✅".',
    );
  });

  it("reports the derived fallback emoji a different canonical emoji shadows", () => {
    const result = applyAll({
      messages: { ackReaction: "🔥" },
      channels: { whatsapp: { ackReaction: { direct: false, group: "always" } } },
      agents: { list: [{ default: true, identity: { emoji: "🤖" } }] },
    });

    expect(result.raw).toHaveProperty("messages.ackReaction", "🔥");
    expect(result.changes).toContain(
      'Removed channels.whatsapp.ackReaction; applied legacy scope "group-all" to messages.ackReactionScope; kept existing messages.ackReaction over effective legacy emoji "🤖".',
    );
  });

  it("treats a whitespace-only legacy emoji as absent, not effective (#119501)", () => {
    const result = applyAll({
      messages: { ackReaction: "🔥" },
      channels: { whatsapp: { ackReaction: { emoji: " ", direct: false, group: "always" } } },
      agents: { list: [{ default: true, identity: { emoji: "🤖" } }] },
    });

    // WhatsApp trims a whitespace-only emoji and falls back, so the effective
    // legacy value is the identity emoji "🤖", not the literal " ".
    expect(result.raw).toHaveProperty("messages.ackReaction", "🔥");
    expect(result.changes).toContain(
      'Removed channels.whatsapp.ackReaction; applied legacy scope "group-all" to messages.ackReactionScope; kept existing messages.ackReaction over effective legacy emoji "🤖".',
    );
  });

  it("preserves a whitespace-only legacy emoji on write so multi-agent WhatsApp keeps the routed agent's fallback (#119501)", () => {
    const result = applyAll({
      messages: { ackReactionScope: "group-mentions" },
      agents: {
        list: [
          { id: "routed", identity: { emoji: "🚀" } },
          { default: true, id: "main", identity: { emoji: "🤖" } },
        ],
      },
      channels: {
        whatsapp: { ackReaction: { emoji: " ", direct: true, group: "never" } },
      },
    });

    // The persisted value must stay the raw whitespace string, not the default
    // agent's resolved emoji: resolveWhatsAppAckEmoji
    // (extensions/whatsapp/src/auto-reply/monitor/ack-emoji.ts:7-24, proven by
    // its own "falls back to the routed agent identity for an empty emoji"
    // case) trims messages.ackReaction at send time and, once trimmed empty,
    // falls through to the *routed* agent's own identity emoji — not the
    // default agent's. Baking a concrete emoji into the write here (the
    // pre-fix regression) would short-circuit that per-agent fallback for
    // every non-default agent in a multi-agent WhatsApp setup. Normalization
    // still names the effective "🤖" in the receipt text for readability.
    expect(result.raw).toHaveProperty("messages.ackReaction", " ");
    expect(result.changes).toContain(
      'Removed channels.whatsapp.ackReaction; applied effective legacy emoji "🤖" to messages.ackReaction; kept existing messages.ackReactionScope over legacy scope "direct".',
    );

    // Mirrors the trim-then-identity-fallback contract of resolveWhatsAppAckEmoji
    // as an oracle over the migrated config: with the raw whitespace value
    // preserved, each routed agent still resolves its own identity emoji
    // instead of the default agent's "🤖" getting baked in for everyone.
    const resolveForAgent = (agentId: string): string => {
      const configured = getPath(result.raw, "messages.ackReaction");
      const trimmed = typeof configured === "string" ? configured.trim() : "";
      if (trimmed) {
        return trimmed;
      }
      const agentList = getPath(result.raw, "agents.list") as Array<Record<string, unknown>>;
      const agent = agentList.find((candidate) => candidate.id === agentId);
      return (getPath(agent, "identity.emoji") as string | undefined)?.trim() || "👀";
    };
    expect(resolveForAgent("routed")).toBe("🚀");
    expect(resolveForAgent("main")).toBe("🤖");
  });

  it("reports the default fallback emoji when no legacy emoji or identity exists", () => {
    const result = applyAll({
      messages: { ackReaction: "🔥" },
      channels: { whatsapp: { ackReaction: { direct: false, group: "always" } } },
    });

    expect(result.changes).toContain(
      'Removed channels.whatsapp.ackReaction; applied legacy scope "group-all" to messages.ackReactionScope; kept existing messages.ackReaction over effective legacy emoji "👀".',
    );
  });

  it("stays on the clean-move message when the canonical emoji equals the fallback", () => {
    const result = applyAll({
      messages: { ackReaction: "👀" },
      channels: { whatsapp: { ackReaction: { direct: false, group: "always" } } },
    });

    expect(result.raw).toHaveProperty("messages.ackReaction", "👀");
    expect(result.raw).toHaveProperty("messages.ackReactionScope", "group-all");
    expect(result.changes).toContain(
      "Moved translatable channels.whatsapp.ackReaction settings to messages ack settings.",
    );
  });

  it("reports both kept halves when messages ack settings are fully set", () => {
    const result = applyAll({
      messages: { ackReaction: "🔥", ackReactionScope: "group-mentions" },
      channels: {
        whatsapp: { ackReaction: { emoji: "✅", direct: true, group: "never" } },
      },
    });

    expect(result.raw).not.toHaveProperty("channels.whatsapp.ackReaction");
    expect(result.raw).toHaveProperty("messages.ackReaction", "🔥");
    expect(result.raw).toHaveProperty("messages.ackReactionScope", "group-mentions");
    expect(result.changes).toContain(
      'Removed channels.whatsapp.ackReaction; kept existing messages.ackReaction over effective legacy emoji "✅"; kept existing messages.ackReactionScope over legacy scope "direct".',
    );
  });

  it("keeps the clean-move message when existing keys equal the legacy values", () => {
    const result = applyAll({
      messages: { ackReactionScope: "direct" },
      channels: {
        whatsapp: { ackReaction: { emoji: "✅", direct: true, group: "never" } },
      },
    });

    expect(result.raw).toHaveProperty("messages.ackReaction", "✅");
    expect(result.raw).toHaveProperty("messages.ackReactionScope", "direct");
    expect(result.changes).toContain(
      "Moved translatable channels.whatsapp.ackReaction settings to messages ack settings.",
    );
  });

  it("moves aliases and strips dead keys", () => {
    const result = applyAll({
      tui: { footer: { showRemoteHost: true } },
      defaultModel: "openai/gpt-5.6",
      commands: { modelsWrite: true },
      messages: { messagePrefix: "[wa]" },
      cron: { webhook: "https://example.com", webhookToken: "keep" },
      session: { maintenance: { pruneDays: 7 }, resetByType: { dm: { mode: "idle" } } },
      talk: { realtime: { voice: "alloy" } },
      mcp: { servers: { docs: { connectTimeout: 2, timeout: 3 } } },
      nodeHost: { mcp: { servers: { local: { connect_timeout: 4 } } } },
      tools: {
        media: {
          asyncCompletion: { directSend: true },
          audio: { deepgram: { smartFormat: true } },
        },
        message: { allowCrossContextSend: true },
      },
    });

    expect(result.raw).toMatchObject({
      channels: { whatsapp: { responsePrefix: "[wa]" } },
      agents: { defaults: { model: "openai/gpt-5.6" } },
      cron: { webhookToken: "keep" },
      session: { maintenance: { pruneAfter: 7 }, resetByType: { direct: { mode: "idle" } } },
      talk: { realtime: { speakerVoice: "alloy" } },
      mcp: { servers: { docs: { connectionTimeoutMs: 2000, requestTimeoutMs: 3000 } } },
      nodeHost: { mcp: { servers: { local: { connectionTimeoutMs: 4000 } } } },
      tools: {
        media: {},
        message: { crossContext: { allowWithinProvider: true, allowAcrossProviders: true } },
      },
    });
    expect(result.raw).not.toHaveProperty("tui");
    expect(result.raw).not.toHaveProperty("commands.modelsWrite");
    expect(result.changes.length).toBeGreaterThan(8);
  });

  it("lifts the retired plan-tool switch out of the tools.experimental container", () => {
    const result = applyAll({ tools: { experimental: { planTool: false } } });

    expect(result.raw).toHaveProperty("tools.updatePlan", false);
    expect(result.raw).not.toHaveProperty("tools.experimental");
    expect(result.changes).toContain("Moved tools.experimental.planTool → tools.updatePlan.");
  });

  it("drops the tools.experimental container when the canonical plan-tool switch wins", () => {
    const canonicalWins = applyAll({
      tools: { updatePlan: true, experimental: { planTool: false } },
    });
    const emptyContainer = applyAll({ tools: { experimental: {} } });

    expect(canonicalWins.raw).toHaveProperty("tools.updatePlan", true);
    expect(canonicalWins.raw).not.toHaveProperty("tools.experimental");
    expect(emptyContainer.raw).not.toHaveProperty("tools.experimental");
    expect(emptyContainer.changes).toContain(
      "Removed tools.experimental; tools.updatePlan now owns the switch.",
    );
  });

  it("consolidates the approved tier-eval tranche with canonical values winning", () => {
    const result = applyAll({
      mcp: { servers: { docs: { cwd: "/canonical", workingDirectory: "/legacy" } } },
      nodeHost: { mcp: { servers: { local: { workingDirectory: "/node" } } } },
      session: {
        idleMinutes: 45,
        reset: { idleMinutes: 90 },
        threadBindings: { enabled: false, idleHours: 12 },
      },
      channels: {
        signal: { httpHost: "127.0.0.2", httpPort: 9090 },
        googlechat: { serviceAccountRef: { source: "env" } },
        discord: { threadBindings: { enabled: false, idleHours: 12 } },
        whatsapp: {},
      },
      agents: {
        defaults: {
          cliBackends: { custom: { sessionArg: "--session" } },
          heartbeat: { ackMaxChars: 10, includeReasoning: true },
          memory: { search: { query: { hybrid: { enabled: false } } } },
        },
        entries: {
          main: {
            groupChat: { visibleReplies: "automatic" },
            tools: { exec: { security: "allowlist", ask: "on-miss" } },
          },
        },
      },
      tools: {
        exec: { mode: "deny", security: "full", ask: "off" },
        media: {
          models: [
            {
              provider: "openai",
              model: "whisper-1",
              capabilities: ["audio"],
              baseUrl: "https://legacy.example/v1",
              headers: { "x-legacy": "1" },
            },
          ],
          audio: { request: { auth: { mode: "none" } } },
        },
      },
      models: { providers: { openai: { headers: { "x-canonical": "1" } } } },
      memory: {
        qmd: { mcporter: { enabled: true }, update: { interval: "1m" } },
        search: {
          experimental: { sessionMemory: true },
          remote: { nonBatchConcurrency: 4, batch: { enabled: true, concurrency: 3 } },
          sync: { watch: false },
          store: { driver: "sqlite", vector: { enabled: false } },
        },
      },
      messages: { responsePrefix: "[bot]" },
      web: { enabled: false },
      logging: { redactSensitive: "off" },
      commands: { useAccessGroups: false },
      gateway: {
        controlUi: { allowInsecureAuth: true, dangerouslyDisableDeviceAuth: true },
      },
      proxy: { enabled: true, proxyUrl: "http://proxy.example" },
      discovery: { wideArea: { enabled: true, domain: "openclaw.internal" } },
    });

    expect(result.raw).toMatchObject({
      mcp: { servers: { docs: { cwd: "/canonical" } } },
      nodeHost: { mcp: { servers: { local: { cwd: "/node" } } } },
      session: { reset: { idleMinutes: 90 }, threadBindings: { enabled: false, idleHours: 12 } },
      channels: {
        signal: { httpUrl: "http://127.0.0.2:9090", autoStart: true },
        googlechat: { serviceAccount: { source: "env" } },
        discord: { threadBindings: { enabled: false, idleHours: 12 } },
        whatsapp: { enabled: false, responsePrefix: "[bot]" },
      },
      agents: {
        defaults: { cliBackends: { custom: { sessionArgs: ["--session", "{sessionId}"] } } },
        entries: { main: { tools: { exec: { mode: "ask" } } } },
      },
      tools: {
        exec: { mode: "deny" },
        media: {
          models: [
            {
              provider: "openai",
              model: "whisper-1",
              capabilities: ["audio"],
              baseUrl: "https://legacy.example/v1",
              headers: { "x-legacy": "1" },
            },
          ],
          audio: { request: { auth: { mode: "none" } } },
        },
      },
      models: {
        providers: {
          openai: { headers: { "x-canonical": "1" } },
        },
      },
      memory: {
        search: {
          experimental: { sessionMemory: true },
          remote: { batch: { enabled: true } },
          store: { vector: { enabled: false } },
        },
      },
      proxy: { proxyUrl: "http://proxy.example" },
      discovery: { wideArea: { domain: "openclaw.internal" } },
    });
    expect(result.raw).toHaveProperty("messages.responsePrefix", "[bot]");
    expect(result.raw).not.toHaveProperty("web");
    expect(result.raw).not.toHaveProperty("logging.redactSensitive");
    expect(result.raw).not.toHaveProperty("commands.useAccessGroups");
    expect(result.raw).not.toHaveProperty("gateway.controlUi.allowInsecureAuth");
    expect(result.raw).not.toHaveProperty("memory.qmd");
  });

  it("keeps evidence mismatches while stripping canonical conflict aliases", () => {
    const result = applyAll({
      session: { threadBindings: { enabled: true } },
      tools: { media: { audio: { baseUrl: "https://provider-required.example" } } },
      proxy: { enabled: false, proxyUrl: "http://disabled-proxy.example" },
      discovery: { wideArea: { enabled: false, domain: "disabled.example" } },
      channels: {
        telegram: { threadBindings: { enabled: false } },
        googlechat: { serviceAccount: "plain", serviceAccountRef: { source: "env" } },
        whatsapp: { enabled: true },
      },
      web: { enabled: false },
    });

    expect(result.raw).toHaveProperty("channels.telegram.threadBindings.enabled", false);
    expect(result.raw).toHaveProperty(
      "tools.media.audio.baseUrl",
      "https://provider-required.example",
    );
    expect(result.raw).toHaveProperty("proxy", {
      enabled: false,
      proxyUrl: "http://disabled-proxy.example",
    });
    expect(result.raw).not.toHaveProperty("discovery.wideArea.domain");
    expect(result.raw).not.toHaveProperty("channels.googlechat.serviceAccountRef");
    expect(result.raw).toHaveProperty("channels.googlechat.serviceAccount", { source: "env" });
    expect(result.raw).not.toHaveProperty("web");
  });

  it("keeps nonrepresentable exec and inherited memory policies", () => {
    const result = applyAll({
      tools: { exec: { security: "allowlist", ask: "always" } },
      memory: { search: { provider: "openai", store: { vector: { enabled: false } } } },
      agents: {
        entries: {
          malformed: { tools: { exec: { security: "deny " } } },
          onMissFull: { tools: { exec: { security: "full", ask: "on-miss" } } },
        },
      },
    });

    expect(result.raw).toHaveProperty("tools.exec.ask", "always");
    expect(result.raw).not.toHaveProperty("tools.exec.mode");
    expect(result.raw).toHaveProperty("agents.entries.malformed.tools.exec.security", "deny ");
    expect(result.raw).toHaveProperty("agents.entries.onMissFull.tools.exec.ask", "on-miss");
    expect(result.raw).not.toHaveProperty("agents.entries.onMissFull.tools.exec.mode");
    expect(result.raw).toHaveProperty("memory.search.provider", "openai");
    expect(result.raw).toHaveProperty("memory.search.store.vector.enabled", false);
    expect(result.changes).toEqual([]);
  });

  it("uses the inherited exec policy when migrating a partial agent override", () => {
    const result = applyAll({
      tools: { exec: { security: "allowlist", ask: "on-miss" } },
      agents: {
        entries: {
          nonInteractive: { tools: { exec: { ask: "off" } } },
        },
      },
    });

    expect(result.raw).toHaveProperty("tools.exec.mode", "ask");
    expect(result.raw).toHaveProperty("agents.entries.nonInteractive.tools.exec.mode", "allowlist");
    expect(result.raw).not.toHaveProperty("agents.entries.nonInteractive.tools.exec.ask");
  });

  it("preserves idle mode when migrating a standalone session idle timeout", () => {
    const result = applyAll({ session: { idleMinutes: 45 } });

    expect(result.raw).toHaveProperty("session.reset", { mode: "idle", idleMinutes: 45 });
  });

  it("brackets IPv6 Signal hosts when migrating the legacy endpoint fields", () => {
    const result = applyAll({
      channels: { signal: { httpHost: "::1", httpPort: 9090 } },
    });

    expect(result.raw).toHaveProperty("channels.signal.httpUrl", "http://[::1]:9090");
  });

  it("preserves inherited Signal host values for partial account overrides", () => {
    const result = applyAll({
      channels: {
        signal: {
          httpHost: "10.0.0.5",
          httpPort: 8080,
          accounts: { work: { httpPort: 9090 } },
        },
      },
    });

    expect(result.raw).toHaveProperty(
      "channels.signal.accounts.work.httpUrl",
      "http://10.0.0.5:9090",
    );
  });

  it("keeps an inherited canonical Signal URL over account legacy fields", () => {
    const result = applyAll({
      channels: {
        signal: {
          httpUrl: "http://signal.example:8080",
          accounts: { work: { httpPort: 9090 } },
        },
      },
    });

    expect(result.raw).not.toHaveProperty("channels.signal.accounts.work.httpUrl");
    expect(result.raw).not.toHaveProperty("channels.signal.accounts.work.httpPort");
    expect(result.raw).toHaveProperty("channels.signal.httpUrl", "http://signal.example:8080");
  });

  it("moves the global TTS preference path while retaining scoped agent paths", () => {
    const result = applyAll({
      tts: { prefsPath: "/global/tts.json" },
      agents: { entries: { voice: { tts: { prefsPath: "/voice/tts.json" } } } },
    });

    expect(result.raw).not.toHaveProperty("tts.prefsPath");
    expect(result.raw).toHaveProperty("agents.entries.voice.tts.prefsPath", "/voice/tts.json");
  });

  it("strips TTS persona prompts with a prepareSynthesis migration pointer", () => {
    const result = applyAll({
      tts: {
        personas: {
          alfred: {
            prompt: { style: "dry" },
            providers: {
              custom: { tts: { personas: { voice: { prompt: { owned: true } } } } },
            },
          },
        },
      },
      agents: {
        entries: {
          voice: { tts: { personas: { narrator: { prompt: { pacing: "slow" } } } } },
        },
      },
    });

    expect(result.raw).not.toHaveProperty("tts.personas.alfred.prompt");
    expect(result.raw).toHaveProperty(
      "tts.personas.alfred.providers.custom.tts.personas.voice.prompt.owned",
      true,
    );
    expect(result.raw).not.toHaveProperty("agents.entries.voice.tts.personas.narrator.prompt");
    expect(result.changes.join("\n")).toContain("prepareSynthesis");
  });

  it("strips compaction prompt config with provider and hook pointers", () => {
    const result = applyAll({
      agents: {
        defaults: {
          compaction: {
            customInstructions: "Keep decisions.",
            identifierPolicy: "custom",
            identifierInstructions: "Keep ticket IDs.",
            postCompactionSections: ["Red Lines"],
            memoryFlush: { prompt: "Write memory.", systemPrompt: "Be careful." },
          },
        },
      },
    });

    expect(result.raw).toHaveProperty("agents.defaults.compaction.identifierPolicy", "strict");
    expect(result.raw).not.toHaveProperty("agents.defaults.compaction.customInstructions");
    expect(result.raw).not.toHaveProperty("agents.defaults.compaction.identifierInstructions");
    expect(result.raw).toHaveProperty("agents.defaults.compaction.postCompactionSections", [
      "Red Lines",
    ]);
    expect(result.raw).not.toHaveProperty("agents.defaults.compaction.memoryFlush.prompt");
    expect(result.raw).not.toHaveProperty("agents.defaults.compaction.memoryFlush.systemPrompt");
    expect(result.changes.join("\n")).toContain("summarize()");
    expect(result.changes.join("\n")).toContain("before_prompt_build");
  });

  it("copies responsePrefix to supported channels while retaining custom-channel fallback", () => {
    const result = applyAll({
      messages: { responsePrefix: "[bot]" },
      channels: { whatsapp: {}, custom: { enabled: true } },
    });

    expect(result.raw).toHaveProperty("channels.whatsapp.responsePrefix", "[bot]");
    expect(result.raw).toHaveProperty("messages.responsePrefix", "[bot]");
    expect(applyAll(result.raw).changes).toEqual([]);
  });

  it("keeps the inherited session-memory policy", () => {
    const result = applyAll({
      memory: {
        search: {
          rememberAcrossConversations: true,
          sources: ["memory"],
          experimental: { sessionMemory: true },
        },
      },
    });

    expect(result.raw).toHaveProperty("memory.search.sources", ["memory"]);
    expect(result.raw).toHaveProperty("memory.search.experimental.sessionMemory", true);
  });
});
