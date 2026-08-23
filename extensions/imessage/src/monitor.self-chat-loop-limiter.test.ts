// Imessage tests cover monitor self-chat loop rate limiter plugin behavior.
import { createTestInboundDebounceFlush } from "openclaw/plugin-sdk/channel-test-helpers";
import { createPluginRuntimeMock } from "openclaw/plugin-sdk/plugin-test-runtime";
import type { dispatchReplyWithBufferedBlockDispatcher } from "openclaw/plugin-sdk/reply-runtime";
import type { waitForTransportReady } from "openclaw/plugin-sdk/transport-ready-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createIMessageRpcClient } from "./client.js";
import { monitorIMessageProvider } from "./monitor.js";
import { installIMessageStateRuntimeForTest } from "./test-support/runtime.js";

const waitForTransportReadyMock = vi.hoisted(() =>
  vi.fn<typeof waitForTransportReady>(async () => {}),
);
const createIMessageRpcClientMock = vi.hoisted(() => vi.fn<typeof createIMessageRpcClient>());
const readChannelAllowFromStoreMock = vi.hoisted(() => vi.fn(async () => [] as string[]));
const dispatchReplyWithBufferedBlockDispatcherMock = vi.hoisted(() =>
  vi.fn<typeof dispatchReplyWithBufferedBlockDispatcher>(async () => ({
    queuedFinal: false,
    counts: { tool: 0, block: 0, final: 0 },
  })),
);

vi.mock("openclaw/plugin-sdk/transport-ready-runtime", () => ({
  waitForTransportReady: waitForTransportReadyMock,
}));

vi.mock("openclaw/plugin-sdk/conversation-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("openclaw/plugin-sdk/conversation-runtime")>();
  return {
    ...actual,
    readChannelAllowFromStore: readChannelAllowFromStoreMock,
    recordInboundSession: vi.fn(),
    upsertChannelPairingRequest: vi.fn(),
  };
});

vi.mock("openclaw/plugin-sdk/channel-inbound", async (importOriginal) => {
  const actual = await importOriginal<typeof import("openclaw/plugin-sdk/channel-inbound")>();
  return {
    ...actual,
    createChannelInboundDebouncer: vi.fn((opts) => ({
      debouncer: {
        enqueue: async (entry: unknown) =>
          await opts.onFlush([entry], createTestInboundDebounceFlush).completion,
        flushKey: async () => {},
        cancelKey: () => false,
        drain: async () => {},
      },
    })),
    shouldDebounceTextInbound: vi.fn(() => false),
    runChannelInboundEvent: async (params: Parameters<typeof actual.runChannelInboundEvent>[0]) => {
      const runtime = createPluginRuntimeMock({
        channel: {
          reply: {
            dispatchReplyWithBufferedBlockDispatcher: dispatchReplyWithBufferedBlockDispatcherMock,
          },
        },
      });
      return await runtime.channel.inbound.run(params);
    },
  };
});

vi.mock("./client.js", () => ({
  createIMessageRpcClient: createIMessageRpcClientMock,
}));

vi.mock("./monitor/abort-handler.js", () => ({
  attachIMessageMonitorAbortHandler: vi.fn(() => () => {}),
}));

const SELF_HANDLE = "+15551234567";
const USER_MESSAGE_COUNT = 8;

describe("monitorIMessageProvider self-chat loop rate limiter", () => {
  beforeEach(() => {
    installIMessageStateRuntimeForTest();
    createIMessageRpcClientMock.mockReset();
    readChannelAllowFromStoreMock.mockReset().mockResolvedValue([]);
    dispatchReplyWithBufferedBlockDispatcherMock.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps delivering self-chat messages past the loop limit", async () => {
    const runtime = { error: vi.fn(), exit: vi.fn(), log: vi.fn() };
    let resolveAllMessagesDelivered: () => void = () => {};
    const allMessagesDelivered = new Promise<void>((resolve) => {
      resolveAllMessagesDelivered = resolve;
    });
    dispatchReplyWithBufferedBlockDispatcherMock.mockImplementation(async () => {
      if (dispatchReplyWithBufferedBlockDispatcherMock.mock.calls.length === USER_MESSAGE_COUNT) {
        resolveAllMessagesDelivered();
      }
      return {
        queuedFinal: false,
        counts: { tool: 0, block: 0, final: 0 },
      };
    });
    let onNotification:
      | ((message: { method: string; params: unknown }) => void | Promise<void>)
      | undefined;

    const selfChatRow = (params: {
      id: number;
      guid: string;
      text: string;
      createdAt: string;
      fromMe: boolean;
    }) => ({
      id: params.id,
      guid: params.guid,
      chat_id: 42,
      sender: SELF_HANDLE,
      chat_identifier: SELF_HANDLE,
      destination_caller_id: SELF_HANDLE,
      is_from_me: params.fromMe,
      is_group: false,
      text: params.text,
      created_at: params.createdAt,
      attachments: [],
    });

    const client = {
      request: vi.fn(async () => ({ subscription: 1 })),
      waitForClose: vi.fn(async () => {
        for (let index = 1; index <= USER_MESSAGE_COUNT; index += 1) {
          const text = `user message ${index}`;
          const createdAt = new Date(Date.now() + index).toISOString();
          for (const fromMe of [true, false]) {
            await onNotification?.({
              method: "message",
              params: {
                message: selfChatRow({
                  id: index * 2 + (fromMe ? 0 : 1),
                  guid: `${fromMe ? "sent" : "recv"}-${index}`,
                  text,
                  createdAt,
                  fromMe,
                }),
              },
            });
            await Promise.resolve();
            await Promise.resolve();
          }
        }
      }),
      stop: vi.fn(async () => {}),
    };

    createIMessageRpcClientMock.mockImplementation(async (params) => {
      onNotification = params?.onNotification;
      return client as never;
    });

    await monitorIMessageProvider({
      config: {
        channels: {
          imessage: {
            dmPolicy: "open",
            allowFrom: ["*"],
            groupPolicy: "open",
          },
        },
        messages: { inbound: { debounceMs: 0 } },
        session: { mainKey: "main" },
      } as never,
      runtime,
    });

    await allMessagesDelivered;

    const delivered = dispatchReplyWithBufferedBlockDispatcherMock.mock.calls.map(
      (call) => (call[0].ctx as { BodyForAgent?: string }).BodyForAgent,
    );
    expect(delivered).toEqual(
      Array.from({ length: USER_MESSAGE_COUNT }, (_, index) => `user message ${index + 1}`),
    );
    const logs = runtime.log.mock.calls.map(([message]) => String(message));
    expect(logs.filter((message) => message.includes("rate limiter tripped"))).toEqual([]);
  });
});
