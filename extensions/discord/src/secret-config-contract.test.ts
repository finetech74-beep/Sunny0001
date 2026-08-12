import { describe, expect, it } from "vitest";
import { secretTargetRegistryEntries } from "./secret-config-contract.js";

describe("discord secret target registry", () => {
  it("registers Discord voice TTS persona SecretRefs for plan/audit/configure", () => {
    const root = secretTargetRegistryEntries.find(
      (entry) => entry.id === "channels.discord.voice.tts.personas.*.providers.*.apiKey",
    );
    const account = secretTargetRegistryEntries.find(
      (entry) => entry.id === "channels.discord.accounts.*.voice.tts.personas.*.providers.*.apiKey",
    );
    expect(root?.includeInPlan).toBe(true);
    expect(root?.includeInAudit).toBe(true);
    expect(root?.includeInConfigure).toBe(true);
    expect(root?.providerIdPathSegmentIndex).toBe(7);
    expect(account?.includeInPlan).toBe(true);
    expect(account?.includeInAudit).toBe(true);
    expect(account?.includeInConfigure).toBe(true);
    expect(account?.providerIdPathSegmentIndex).toBe(9);
  });
});
