import fs from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearConfigCache, clearRuntimeConfigSnapshot } from "../src/config/config.js";
import { clearSessionStoreCacheForTest } from "../src/config/sessions/store-writer-state.js";
import {
  disconnectGatewayClient,
  startGatewayWithClient,
} from "../src/gateway/test-helpers.e2e.js";
import { buildMockOpenAiResponsesProvider } from "../src/gateway/test-openai-responses-model.js";
import { captureEnv, setTestEnvValue } from "../src/test-utils/env.js";
import { useAutoCleanupTempDirTracker } from "./helpers/temp-dir.js";

const envKeys = [
  "HOME",
  "OPENCLAW_STATE_DIR",
  "OPENCLAW_CONFIG_PATH",
  "OPENCLAW_GATEWAY_TOKEN",
  "OPENCLAW_SKIP_CHANNELS",
  "OPENCLAW_SKIP_GMAIL_WATCHER",
  "OPENCLAW_SKIP_CRON",
  "OPENCLAW_SKIP_CANVAS_HOST",
  "OPENCLAW_SKIP_BROWSER_CONTROL_SERVER",
  "OPENCLAW_SKIP_PROVIDERS",
  "OPENCLAW_BUNDLED_PLUGINS_DIR",
  "OPENCLAW_DISABLE_BUNDLED_PLUGINS",
] as const;

const message = (id: string, phase: "commentary" | "final_answer", text: string) => ({
  id,
  type: "message",
  role: "assistant",
  status: "completed",
  phase,
  content: [{ type: "output_text", text, annotations: [] }],
});

const tempDirs = useAutoCleanupTempDirTracker(afterEach);

describe("Responses rotated terminal message IDs gateway proof", () => {
  it(
    "persists one complete assistant turn without duplicate output or terminal failure",
    { timeout: 90_000 },
    async () => {
      const envSnapshot = captureEnv([...envKeys]);
      let providerServer: ReturnType<typeof createServer> | undefined;
      let gateway: Awaited<ReturnType<typeof startGatewayWithClient>> | undefined;

      try {
        const gatewayEvents: Array<{ event?: string; payload?: unknown }> = [];
        const tempHome = tempDirs.make("openclaw-rotated-message-proof-");
        const stateDir = path.join(tempHome, ".openclaw");
        const workspaceDir = path.join(tempHome, "workspace");
        const configPath = path.join(stateDir, "openclaw.json");
        const bundledPluginsDir = path.join(tempHome, "bundled-plugins");
        await Promise.all([
          fs.mkdir(workspaceDir, { recursive: true }),
          fs.mkdir(bundledPluginsDir, { recursive: true }),
          fs.mkdir(path.dirname(configPath), { recursive: true }),
        ]);
        for (const [key, value] of Object.entries({
          HOME: tempHome,
          OPENCLAW_STATE_DIR: stateDir,
          OPENCLAW_CONFIG_PATH: configPath,
          OPENCLAW_GATEWAY_TOKEN: "rotated-message-proof-token",
          OPENCLAW_SKIP_CHANNELS: "1",
          OPENCLAW_SKIP_GMAIL_WATCHER: "1",
          OPENCLAW_SKIP_CRON: "1",
          OPENCLAW_SKIP_CANVAS_HOST: "1",
          OPENCLAW_SKIP_BROWSER_CONTROL_SERVER: "1",
          OPENCLAW_SKIP_PROVIDERS: "1",
          OPENCLAW_BUNDLED_PLUGINS_DIR: bundledPluginsDir,
          OPENCLAW_DISABLE_BUNDLED_PLUGINS: "1",
        })) {
          setTestEnvValue(key, value);
        }

        providerServer = createServer((request, response) => {
          request.resume();
          request.on("end", () => {
            response.writeHead(200, { "content-type": "text/event-stream" });
            const events = [
              {
                type: "response.output_item.done",
                output_index: 0,
                item: message("msg_stream_commentary", "commentary", "ROTATED_CHECKING"),
              },
              {
                type: "response.output_item.done",
                output_index: 1,
                item: message("msg_stream_answer", "final_answer", "ROTATED_DONE"),
              },
              {
                type: "response.completed",
                response: {
                  id: "resp_rotated_gateway_proof",
                  status: "completed",
                  output: [
                    message("msg_terminal_commentary", "commentary", "ROTATED_CHECKING"),
                    message("msg_terminal_answer", "final_answer", "ROTATED_DONE"),
                  ],
                  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
                },
              },
            ];
            response.end(
              events
                .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                .concat("data: [DONE]\n\n")
                .join(""),
            );
          });
        });
        await new Promise<void>((resolve, reject) => {
          providerServer?.once("error", reject);
          providerServer?.listen(0, "127.0.0.1", resolve);
        });
        const providerAddress = providerServer.address();
        if (!providerAddress || typeof providerAddress === "string") {
          throw new Error("proof provider did not bind a loopback port");
        }
        const provider = buildMockOpenAiResponsesProvider(
          `http://127.0.0.1:${providerAddress.port}/v1`,
          "gpt-5.6-sol",
        );
        const cfg = {
          agents: {
            defaults: {
              workspace: workspaceDir,
              skipBootstrap: true,
              model: { primary: provider.modelRef },
              models: {
                [provider.modelRef]: { params: { transport: "sse", openaiWsWarmup: false } },
              },
            },
            entries: { main: { default: true } },
          },
          models: { mode: "replace", providers: { [provider.providerId]: provider.config } },
          gateway: { auth: { mode: "token", token: "rotated-message-proof-token" } },
        };
        const sessionKey = "agent:main:rotated-terminal-message-proof";
        gateway = await startGatewayWithClient({
          cfg,
          configPath,
          token: "rotated-message-proof-token",
          clientDisplayName: "rotated-terminal-message-proof",
          onEvent: (event) => gatewayEvents.push(event),
        });
        const started = await gateway.client.request<{ runId?: string; status?: string }>(
          "chat.send",
          {
            sessionKey,
            message: "Exercise rotated terminal message reconciliation",
            deliver: false,
            idempotencyKey: "rotated-terminal-message-proof-turn",
          },
        );
        expect(started.status).toBe("started");
        await expect(
          gateway.client.request(
            "agent.wait",
            { runId: started.runId, timeoutMs: 30_000 },
            { timeoutMs: 35_000 },
          ),
        ).resolves.toMatchObject({ status: "ok" });

        const runAgentEvents = gatewayEvents
          .filter((event) => event.event === "agent")
          .map((event) => event.payload)
          .filter(
            (
              payload,
            ): payload is {
              runId?: string;
              stream?: string;
              data?: { delta?: string; phase?: string };
            } =>
              Boolean(payload) &&
              typeof payload === "object" &&
              (payload as { runId?: unknown }).runId === started.runId,
          );
        const assistantText = runAgentEvents
          .filter((event) => event.stream === "assistant")
          .map((event) => event.data?.delta ?? "")
          .join("");
        expect(assistantText).toBe("ROTATED_CHECKINGROTATED_DONE");
        expect(assistantText.match(/ROTATED_CHECKING/gu) ?? []).toHaveLength(1);
        expect(assistantText.match(/ROTATED_DONE/gu) ?? []).toHaveLength(1);
        expect(
          runAgentEvents.filter(
            (event) =>
              event.stream === "lifecycle" &&
              (event.data?.phase === "end" || event.data?.phase === "error"),
          ),
        ).toHaveLength(1);
        expect(runAgentEvents.some((event) => event.data?.phase === "error")).toBe(false);
        expect(JSON.stringify(gatewayEvents)).not.toContain("LLM request failed");
      } finally {
        if (gateway) {
          await disconnectGatewayClient(gateway.client).catch(() => undefined);
          await gateway.server.close().catch(() => undefined);
        }
        if (providerServer?.listening) {
          await new Promise<void>((resolve) => {
            providerServer?.close(() => resolve());
          });
        }
        envSnapshot.restore();
        clearRuntimeConfigSnapshot();
        clearConfigCache();
        clearSessionStoreCacheForTest();
      }
    },
  );
});
