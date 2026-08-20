const synthesizedTimeoutErrorPayloads = new WeakSet<object>();

/** Marks the exact assistant timeout payload that terminal finalization may replace. */
export function markReplyPayloadAsSynthesizedTimeoutError<T extends object>(payload: T): T {
  synthesizedTimeoutErrorPayloads.add(payload);
  return payload;
}

/** Returns true only for the producer-owned synthesized timeout payload identity. */
export function isReplyPayloadSynthesizedTimeoutError(payload: object): boolean {
  return synthesizedTimeoutErrorPayloads.has(payload);
}
