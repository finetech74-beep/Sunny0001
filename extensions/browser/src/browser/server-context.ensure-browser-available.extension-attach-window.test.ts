// Regression coverage for #127728: an extension profile must get a bounded
// window to (re)connect after OpenClaw starts its relay, instead of being
// declared unavailable by a single probe taken while the relay is still cold.
import { afterEach, describe, expect, it, vi } from "vitest";
import "./server-context.chrome-test-harness.js";
import * as chromeModule from "./chrome.js";
import { createBrowserRouteContext } from "./server-context.js";
import { makeBrowserServerState } from "./server-context.test-harness.js";

const ensureExtensionRelayForProfile = vi.fn(async () => ({}));

vi.mock("./extension-relay.runtime.js", () => ({
  getExtensionRelayModule: async () => ({
    ensureExtensionRelayForProfile,
    EXTENSION_PAIRING_HINT: "pairing hint",
  }),
}));

function createExtensionProfile() {
  const state = makeBrowserServerState({
    profile: {
      name: "chrome",
      cdpUrl: "http://127.0.0.1:18808",
      cdpHost: "127.0.0.1",
      cdpIsLoopback: true,
      cdpPort: 18808,
      color: "#00AA00",
      driver: "extension",
      headless: false,
      attachOnly: true,
    },
    resolvedOverrides: { defaultProfile: "chrome", ssrfPolicy: {} },
  });
  const ctx = createBrowserRouteContext({ getState: () => state });
  return { profile: ctx.forProfile("chrome"), state };
}

describe("extension relay attach window", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("waits for a remote extension that reconnects after the relay starts (#127728)", async () => {
    vi.useFakeTimers();
    const isChromeReachable = vi.mocked(chromeModule.isChromeReachable);
    // A remote extension needs its 1s reconnect backoff plus a TLS/WS
    // handshake, so the relay answers "no extension" for the first probes.
    isChromeReachable.mockResolvedValueOnce(false);
    isChromeReachable.mockResolvedValueOnce(false);
    isChromeReachable.mockResolvedValue(true);

    const { profile } = createExtensionProfile();
    const promise = profile.ensureBrowserAvailable();

    await vi.advanceTimersByTimeAsync(2000);

    await expect(promise).resolves.toBeUndefined();
    expect(isChromeReachable.mock.calls.length).toBeGreaterThan(1);
  });

  it("still reports the pairing hint when no extension ever attaches", async () => {
    vi.useFakeTimers();
    vi.mocked(chromeModule.isChromeReachable).mockResolvedValue(false);

    const { profile } = createExtensionProfile();
    const promise = profile.ensureBrowserAvailable();
    const assertion = expect(promise).rejects.toThrow(
      'The OpenClaw Chrome extension is not connected for profile "chrome"',
    );

    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});
