// Memory Core tests cover asynchronous manager state helpers.
import { describe, expect, it, vi } from "vitest";
import { awaitPendingManagerWork, startAsyncSearchSync } from "./manager-async-state.js";

describe("memory manager async state", () => {
  it("waits for in-flight search sync during close", async () => {
    let releaseSync = () => {};
    const pendingSync = new Promise<void>((resolve) => {
      releaseSync = () => resolve();
    });

    let closed = false;
    const closePromise = awaitPendingManagerWork({ pendingSync }).then(() => {
      closed = true;
    });

    await Promise.resolve();
    expect(closed).toBe(false);

    releaseSync();
    await closePromise;
  });

  it.each([
    {
      name: "pending sync",
      pendingKey: "pendingSync" as const,
      error: new Error("sync failed"),
    },
    {
      name: "pending provider initialization",
      pendingKey: "pendingProviderInit" as const,
      error: new Error("provider init failed"),
    },
  ])("reports $name failures during close", async ({ pendingKey, error }) => {
    const onError = vi.fn();

    await awaitPendingManagerWork({
      [pendingKey]: Promise.reject(error),
      onError,
    });

    expect(onError).toHaveBeenCalledWith(error);
  });

  it("does not report errors for completed pending close work", async () => {
    const onError = vi.fn();

    await awaitPendingManagerWork({
      pendingSync: Promise.resolve(),
      pendingProviderInit: Promise.resolve(),
      onError,
    });

    expect(onError).not.toHaveBeenCalled();
  });

  it("skips background search sync when search-triggered sync is disabled", async () => {
    const syncMock = vi.fn(async () => {});
    await startAsyncSearchSync({
      enabled: false,
      dirty: true,
      sessionsDirty: false,
      sync: syncMock,
      onError: vi.fn(),
    });
    expect(syncMock).not.toHaveBeenCalled();
  });

  it.each([
    { name: "dirty only", dirty: true, sessionsDirty: false },
    { name: "sessions dirty only", dirty: false, sessionsDirty: true },
    { name: "dirty and sessions dirty", dirty: true, sessionsDirty: true },
  ])("fires $name search sync without blocking the caller", async ({ dirty, sessionsDirty }) => {
    let releaseSync = () => {};
    const pendingSync = new Promise<void>((resolve) => {
      releaseSync = () => resolve();
    });
    const syncMock = vi.fn(async () => await pendingSync);

    await startAsyncSearchSync({
      enabled: true,
      dirty,
      sessionsDirty,
      sync: syncMock,
      onError: vi.fn(),
    });

    // The caller returns immediately without waiting for the sync to settle.
    await vi.waitFor(() => expect(syncMock).toHaveBeenCalledWith({ reason: "search" }));
    releaseSync();
  });

  it("reports dirty search sync failures", async () => {
    const syncError = new Error("sync failed");
    const onError = vi.fn();

    await startAsyncSearchSync({
      enabled: true,
      dirty: true,
      sessionsDirty: false,
      sync: vi.fn(async () => {
        throw syncError;
      }),
      onError,
    });

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(syncError));
  });
});
