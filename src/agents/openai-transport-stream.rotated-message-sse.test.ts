import { createServer } from "node:http";
import {
  createAzureOpenAIResponsesTransportStreamFn,
  createOpenAIResponsesTransportStreamFn,
} from "@openclaw/ai/transports";
import type { Model } from "openclaw/plugin-sdk/llm";
import { describe, expect, it } from "vitest";

const transports = [
  {
    api: "openai-responses" as const,
    provider: "custom-openai",
    createStream: createOpenAIResponsesTransportStreamFn,
  },
  {
    api: "azure-openai-responses" as const,
    provider: "azure-openai-responses-devdiv",
    createStream: createAzureOpenAIResponsesTransportStreamFn,
  },
];

const message = (id: string, phase: "commentary" | "final_answer", text: string) => ({
  id,
  type: "message",
  role: "assistant",
  status: "completed",
  phase,
  content: [{ type: "output_text", text, annotations: [] }],
});

describe("rotated Responses terminal message ids over real SSE", () => {
  it.each(transports)(
    "reconciles terminal $api output by output_index without duplicates or tool execution",
    async (transport) => {
      let requestCount = 0;
      const server = createServer((request, response) => {
        requestCount += 1;
        request.resume();
        request.on("end", () => {
          response.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
          const events = [
            {
              type: "response.output_item.done",
              sequence_number: 0,
              output_index: 0,
              item: message("msg_stream_commentary", "commentary", "Checking..."),
            },
            {
              type: "response.output_item.done",
              sequence_number: 1,
              output_index: 1,
              item: message("msg_stream_answer", "final_answer", "Done."),
            },
            {
              type: "response.completed",
              sequence_number: 2,
              response: {
                id: "resp_rotated_terminal_messages",
                status: "completed",
                output: [
                  message("msg_terminal_commentary", "commentary", "Checking..."),
                  message("msg_terminal_answer", "final_answer", "Done."),
                ],
                usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
              },
            },
          ];
          response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
        });
      });

      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      try {
        const address = server.address();
        if (!address || typeof address === "string") {
          throw new Error("Missing loopback server address");
        }
        const model = {
          id: "gpt-5.6-sol",
          name: "GPT-5.6 Sol",
          api: transport.api,
          provider: transport.provider,
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128_000,
          maxTokens: 4_096,
        } satisfies Model;

        const stream = await transport.createStream()(
          model,
          {
            messages: [{ role: "user", content: "Check and answer", timestamp: 0 }],
            tools: [],
          },
          { apiKey: "test-key", maxRetries: 0 },
        );
        const events = [];
        for await (const event of stream) {
          events.push(event);
        }

        const errors = events.filter((event) => event.type === "error");
        const terminal = events.find((event) => event.type === "done");
        expect(requestCount).toBe(1);
        expect(errors).toEqual([]);
        expect(terminal).toMatchObject({
          type: "done",
          reason: "stop",
          message: {
            stopReason: "stop",
            content: [
              { type: "text", text: "Checking..." },
              { type: "text", text: "Done." },
            ],
          },
        });
        if (terminal?.type === "done") {
          expect(terminal.message.content.filter((block) => block.type === "text")).toHaveLength(2);
          expect(terminal.message.content.some((block) => block.type === "toolCall")).toBe(false);
        }
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
    },
  );
});
