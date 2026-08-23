// Doctor state integrity cloud-storage tests cover macOS cloud-synced state directory detection.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempDirTracker } from "../../test/helpers/temp-dir.js";
import { detectMacCloudSyncedStateDir } from "./doctor-state-integrity.js";

const tempDirs = createTempDirTracker();

afterEach(() => {
  tempDirs.cleanup();
});

describe("detectMacCloudSyncedStateDir", () => {
  const home = "/Users/tester";

  it("detects state dir under iCloud Drive", () => {
    const stateDir = path.join(
      home,
      "Library",
      "Mobile Documents",
      "com~apple~CloudDocs",
      "OpenClaw",
      ".openclaw",
    );

    const result = detectMacCloudSyncedStateDir(stateDir, {
      platform: "darwin",
      homedir: home,
    });

    expect(result).toEqual({
      path: path.resolve(stateDir),
      storage: "iCloud Drive",
    });
  });

  it("detects state dir under Library/CloudStorage", () => {
    const stateDir = path.join(home, "Library", "CloudStorage", "Dropbox", "OpenClaw", ".openclaw");

    const result = detectMacCloudSyncedStateDir(stateDir, {
      platform: "darwin",
      homedir: home,
    });

    expect(result).toEqual({
      path: path.resolve(stateDir),
      storage: "CloudStorage provider",
    });
  });

  it("detects cloud-synced target when state dir resolves via symlink", () => {
    const symlinkPath = "/tmp/openclaw-state";
    const resolvedCloudPath = path.join(
      home,
      "Library",
      "CloudStorage",
      "OneDrive-Personal",
      "OpenClaw",
      ".openclaw",
    );

    const result = detectMacCloudSyncedStateDir(symlinkPath, {
      platform: "darwin",
      homedir: home,
      resolveRealPath: () => resolvedCloudPath,
    });

    expect(result).toEqual({
      path: path.resolve(resolvedCloudPath),
      storage: "CloudStorage provider",
    });
  });

  it("ignores cloud-synced symlink prefix when resolved target is local", () => {
    const symlinkPath = path.join(
      home,
      "Library",
      "CloudStorage",
      "OneDrive-Personal",
      "OpenClaw",
      ".openclaw",
    );
    const resolvedLocalPath = path.join(home, ".openclaw");

    const result = detectMacCloudSyncedStateDir(symlinkPath, {
      platform: "darwin",
      homedir: home,
      resolveRealPath: () => resolvedLocalPath,
    });

    expect(result).toBeNull();
  });

  it("ignores a symlink prefix when the state dir leaf does not exist yet", () => {
    // A fresh install has not created the leaf, so realpath on the state dir
    // itself fails. Resolving only the existing ancestor still follows the
    // symlink out of the sync root, so no warning should fire.
    const symlinkRoot = path.join(home, "Library", "CloudStorage", "OneDrive-Personal", "OpenClaw");
    const stateDir = path.join(symlinkRoot, ".openclaw");
    const resolvedLocalRoot = path.join(home, "local-openclaw");

    const result = detectMacCloudSyncedStateDir(stateDir, {
      platform: "darwin",
      homedir: home,
      resolveRealPath: (target) =>
        target === path.resolve(symlinkRoot) ? resolvedLocalRoot : null,
    });

    expect(result).toBeNull();
  });

  it("still warns when a missing leaf resolves to a path inside the sync root", () => {
    const cloudRoot = path.join(
      home,
      "Library",
      "Mobile Documents",
      "com~apple~CloudDocs",
      "OpenClaw",
    );
    const stateDir = path.join(cloudRoot, ".openclaw");

    const result = detectMacCloudSyncedStateDir(stateDir, {
      platform: "darwin",
      homedir: home,
      resolveRealPath: (target) =>
        target === path.resolve(cloudRoot) ? path.resolve(cloudRoot) : null,
    });

    expect(result).toEqual({
      path: path.resolve(stateDir),
      storage: "iCloud Drive",
    });
  });

  it("follows a real symlink out of the sync root when the state dir leaf is absent", () => {
    // The two cases above inject resolveRealPath, so neither reaches
    // safeRealpathSync -- the filesystem boundary this fix actually changes.
    // Build the shape on disk instead: a real link inside Library/CloudStorage
    // pointing at local storage, with the leaf a fresh install has not created.
    const sandbox = fs.realpathSync(tempDirs.make("openclaw-cloud-storage-symlink-"));
    const realHome = path.join(sandbox, "home");
    const cloudStorage = path.join(realHome, "Library", "CloudStorage");
    const localTarget = path.join(sandbox, "local-openclaw");
    fs.mkdirSync(cloudStorage, { recursive: true });
    fs.mkdirSync(localTarget, { recursive: true });
    const syncedLink = path.join(cloudStorage, "OneDrive-Personal");
    fs.symlinkSync(localTarget, syncedLink, process.platform === "win32" ? "junction" : "dir");

    const stateDir = path.join(syncedLink, "OpenClaw", ".openclaw");
    expect(fs.existsSync(stateDir)).toBe(false);

    const result = detectMacCloudSyncedStateDir(stateDir, {
      platform: "darwin",
      homedir: realHome,
    });

    expect(result).toBeNull();
  });

  it("still warns for a real absent leaf that stays inside the sync root", () => {
    // Same filesystem boundary, opposite direction: nothing is linked out, so
    // resolving through the existing ancestor has to keep the warning.
    const sandbox = fs.realpathSync(tempDirs.make("openclaw-cloud-storage-real-"));
    const realHome = path.join(sandbox, "home");
    const syncedDir = path.join(
      realHome,
      "Library",
      "CloudStorage",
      "OneDrive-Personal",
      "OpenClaw",
    );
    fs.mkdirSync(syncedDir, { recursive: true });

    const stateDir = path.join(syncedDir, ".openclaw");
    expect(fs.existsSync(stateDir)).toBe(false);

    const result = detectMacCloudSyncedStateDir(stateDir, {
      platform: "darwin",
      homedir: realHome,
    });

    expect(result).toEqual({
      path: path.resolve(stateDir),
      storage: "CloudStorage provider",
    });
  });

  it("anchors cloud detection to OS homedir when OPENCLAW_HOME is overridden", () => {
    const stateDir = path.join(home, "Library", "CloudStorage", "iCloud Drive", ".openclaw");
    const originalOpenClawHome = process.env.OPENCLAW_HOME;
    process.env.OPENCLAW_HOME = "/tmp/openclaw-home-override";
    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(home);
    try {
      const result = detectMacCloudSyncedStateDir(stateDir, {
        platform: "darwin",
      });

      expect(result).toEqual({
        path: path.resolve(stateDir),
        storage: "CloudStorage provider",
      });
    } finally {
      homedirSpy.mockRestore();
      if (originalOpenClawHome === undefined) {
        delete process.env.OPENCLAW_HOME;
      } else {
        process.env.OPENCLAW_HOME = originalOpenClawHome;
      }
    }
  });

  it("returns null outside darwin", () => {
    const stateDir = path.join(
      home,
      "Library",
      "Mobile Documents",
      "com~apple~CloudDocs",
      "OpenClaw",
      ".openclaw",
    );

    const result = detectMacCloudSyncedStateDir(stateDir, {
      platform: "linux",
      homedir: home,
    });

    expect(result).toBeNull();
  });
});
