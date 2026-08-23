import { describe, expect, it } from "vitest";
import { createQaBusState } from "./bus-state.js";
import { runLoadedScenarioFlow } from "./scenario-flow-runner.test-support.js";

function createBuzzThreadTransport(nestedReplyOrdinal: number) {
  const state = createQaBusState();
  let waitCount = 0;

  return {
    state,
    transport: {
      id: "buzz",
      label: "Buzz test",
      accountId: "sut",
      state,
      reset: async () => {
        state.reset();
      },
      sendInbound: async (input: Parameters<typeof state.addInboundMessage>[0]) =>
        state.addInboundMessage({ ...input, accountId: "sut", senderId: "driver" }),
      waitForOutbound: async (input: {
        conversation?: { id: string; kind: string };
        sinceIndex?: number;
        textIncludes?: string;
        threadId?: string;
        timeoutMs?: number;
      }) => {
        waitCount += 1;
        const inbound = state
          .getSnapshot()
          .messages.findLast((message) => message.direction === "inbound");
        if (!inbound) {
          throw new Error("missing inbound fixture message");
        }
        const replyOrdinal = waitCount - 1;
        const threadId = inbound.threadId;
        state.addOutboundMessage({
          accountId: "sut",
          to: `${inbound.conversation.kind}:${inbound.conversation.id}`,
          text:
            waitCount === 1
              ? "QA-THREAD-ROOT-OK"
              : waitCount === 2
                ? "QA-THREAD-FOLLOW-UP-OK"
                : "QA-THREAD-FOLLOW-UP-TWO-OK",
          threadId,
          replyToId: replyOrdinal === nestedReplyOrdinal ? inbound.id : (threadId ?? inbound.id),
        });

        const match = state
          .getSnapshot()
          .messages.filter((message) => message.direction === "outbound")
          .slice(input.sinceIndex ?? 0)
          .find(
            (message) =>
              (!input.conversation || message.conversation.id === input.conversation.id) &&
              (!input.conversation || message.conversation.kind === input.conversation.kind) &&
              (!input.textIncludes || message.text.includes(input.textIncludes)) &&
              (!input.threadId || message.threadId === input.threadId),
          );
        if (!match) {
          throw new Error(`timed out after ${input.timeoutMs}ms waiting for Buzz outbound marker`);
        }
        return match;
      },
    },
  };
}

describe("thread-follow-up scenario", () => {
  it.each([1, 2])("rejects Buzz reply %i when it nests below the thread root", async (ordinal) => {
    const { state, transport } = createBuzzThreadTransport(ordinal);

    await expect(
      runLoadedScenarioFlow("thread-follow-up", {
        state,
        api: { transport },
      }),
    ).rejects.toThrow(`Buzz reply ${ordinal} nested below the thread root`);
  });
});
