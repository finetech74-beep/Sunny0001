// Memory Core plugin module implements manager async state behavior.
export async function startAsyncSearchSync(params: {
  enabled: boolean;
  dirty: boolean;
  sessionsDirty: boolean;
  sync: (params: { reason: string }) => Promise<void>;
  onError: (err: unknown) => void;
}): Promise<void> {
  if (!params.enabled || (!params.dirty && !params.sessionsDirty)) {
    return;
  }
  // Search-triggered sync is background maintenance that refreshes the existing
  // index for subsequent searches. It must not block the bounded tool deadline;
  // a forced bootstrap sync already handles the empty-index case before this point.
  void params.sync({ reason: "search" }).catch(params.onError);
}

export async function awaitPendingManagerWork(params: {
  pendingSync?: Promise<void> | null;
  pendingProviderInit?: Promise<void> | null;
  onError?: (err: unknown) => void;
}): Promise<void> {
  if (params.pendingSync) {
    try {
      await params.pendingSync;
    } catch (err: unknown) {
      params.onError?.(err);
    }
  }
  if (params.pendingProviderInit) {
    try {
      await params.pendingProviderInit;
    } catch (err: unknown) {
      params.onError?.(err);
    }
  }
}
