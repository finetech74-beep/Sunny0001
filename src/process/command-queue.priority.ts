import type { QueueEntry } from "./command-queue.state.js";
import { STARVATION_PROMOTION_MS } from "./lanes.js";

/** Numeric priority for user/foreground work. Must stay above aged lower tiers. */
const FOREGROUND_QUEUE_PRIORITY = 1;

/**
 * Promote entries that have waited longer than STARVATION_PROMOTION_MS by one
 * tier, capped strictly below foreground so fresh user work still wins.
 */
export function effectivePriority(entry: QueueEntry): number {
  if (entry.priority >= FOREGROUND_QUEUE_PRIORITY) {
    return entry.priority;
  }
  if (Date.now() - entry.enqueuedAt >= STARVATION_PROMOTION_MS) {
    return Math.min(entry.priority + 1, FOREGROUND_QUEUE_PRIORITY - 1);
  }
  return entry.priority;
}

/**
 * Highest effective priority wins. Ties break by enqueue time, then sequence.
 */
export function pickNextIndex(queue: QueueEntry[]): number {
  const first = queue[0];
  if (!first) {
    return 0;
  }
  let bestIdx = 0;
  let bestPri = effectivePriority(first);
  let bestEnqueuedAt = first.enqueuedAt;
  let bestSeq = first.sequence;
  for (let i = 1; i < queue.length; i++) {
    const candidate = queue[i];
    if (!candidate) {
      continue;
    }
    const pri = effectivePriority(candidate);
    const enqueuedAt = candidate.enqueuedAt;
    if (
      pri > bestPri ||
      (pri === bestPri &&
        (enqueuedAt < bestEnqueuedAt ||
          (enqueuedAt === bestEnqueuedAt && candidate.sequence < bestSeq)))
    ) {
      bestIdx = i;
      bestPri = pri;
      bestEnqueuedAt = enqueuedAt;
      bestSeq = candidate.sequence;
    }
  }
  return bestIdx;
}
