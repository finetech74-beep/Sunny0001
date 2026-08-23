// Text-output tests cover the recovery-key discoverability fix: --include-recovery-key
// fetches the raw key, but text mode must never print a secret by default. Without a
// hint, that flag silently did nothing in text mode -- an operator who didn't already
// know --json exists had no way to discover it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { printVerificationStatus, type MatrixCliVerificationStatus } from "./cli-shared.js";

function baseStatus(
  overrides: Partial<MatrixCliVerificationStatus> = {},
): MatrixCliVerificationStatus {
  return {
    encryptionEnabled: true,
    userId: "@ping:example.org",
    deviceId: "DEVICE123",
    verified: true,
    localVerified: true,
    crossSigningVerified: true,
    signedByOwner: true,
    recoveryKeyStored: true,
    recoveryKeyCreatedAt: "2026-08-22T00:00:00.000Z",
    recoveryKeyId: "key-1",
    backupVersion: "27713",
    backup: {
      serverVersion: "27713",
      activeVersion: "27713",
      trusted: true,
      matchesDecryptionKey: true,
      decryptionKeyCached: true,
      keyLoadAttempted: false,
      keyLoadError: null,
    },
    serverDeviceKnown: true,
    pendingVerifications: 0,
    ...overrides,
  };
}

describe("printVerificationStatus recovery key hint", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  function loggedLines(): string[] {
    return logSpy.mock.calls.map((call: unknown[]) => String(call[0]));
  }

  it("hints at --json when --include-recovery-key populated a raw key (non-verbose)", () => {
    printVerificationStatus(baseStatus({ recoveryKey: "EsTx recovery key material" }), false);

    expect(loggedLines()).toContain(
      "Recovery key: available (re-run with --json to include the raw key value in output)",
    );
  });

  it("hints at --json when --include-recovery-key populated a raw key (verbose)", () => {
    printVerificationStatus(baseStatus({ recoveryKey: "EsTx recovery key material" }), true);

    expect(loggedLines()).toContain(
      "Recovery key: available (re-run with --json to include the raw key value in output)",
    );
  });

  it("never prints the raw recovery key value itself in text mode", () => {
    printVerificationStatus(baseStatus({ recoveryKey: "EsTx recovery key material" }), true);

    expect(loggedLines().some((line) => line.includes("EsTx recovery key material"))).toBe(false);
  });

  it("stays silent about the hint when --include-recovery-key was not requested", () => {
    printVerificationStatus(baseStatus({ recoveryKey: undefined }), true);

    expect(loggedLines().some((line) => line.startsWith("Recovery key: available"))).toBe(false);
  });

  it("stays silent about the hint when a key was requested but none is stored", () => {
    printVerificationStatus(baseStatus({ recoveryKeyStored: false, recoveryKey: null }), true);

    expect(loggedLines().some((line) => line.startsWith("Recovery key: available"))).toBe(false);
    expect(loggedLines()).toContain("Recovery key stored: no");
  });
});
