// Control UI assistant media e2e tests verify scoped media-ticket access through gateway HTTP routes.
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { installGatewayTestHooks, testState, withGatewayServer } from "./test-helpers.js";

installGatewayTestHooks({ scope: "suite" });

const CONTROL_UI_E2E_TOKEN = "test-gateway-token-1234567890";

describe("Control UI assistant media e2e", () => {
  test("serves local assistant media through scoped tickets over the gateway HTTP route", async () => {
    const stateDir = process.env.OPENCLAW_STATE_DIR;
    if (!stateDir) {
      throw new Error("OPENCLAW_STATE_DIR is required for gateway e2e media fixtures");
    }
    testState.gatewayAuth = { mode: "token", token: CONTROL_UI_E2E_TOKEN };

    const mediaDir = path.join(stateDir, "media", "control-ui-assistant-media-e2e");
    await fs.mkdir(mediaDir, { recursive: true });
    const filePath = path.join(mediaDir, "测试 ticketed (final).txt");
    await fs.writeFile(filePath, "ticketed control ui media\n", "utf8");

    await withGatewayServer(
      async ({ port }) => {
        const route = `http://127.0.0.1:${port}/__openclaw__/assistant-media`;
        const sourceParam = encodeURIComponent(filePath);

        const metadata = await fetch(`${route}?meta=1&source=${sourceParam}`, {
          headers: { Authorization: `Bearer ${CONTROL_UI_E2E_TOKEN}` },
        });
        expect(metadata.status).toBe(200);
        const payload = (await metadata.json()) as {
          available?: boolean;
          mediaTicket?: string;
          mediaTicketExpiresAt?: string;
        };
        expect(payload.available).toBe(true);
        expect(payload.mediaTicket).toMatch(/^v1\./);
        expect(Date.parse(payload.mediaTicketExpiresAt ?? "")).not.toBeNaN();

        const withoutTicket = await fetch(`${route}?source=${sourceParam}`);
        expect(withoutTicket.status).toBe(401);

        const ticketed = await fetch(
          `${route}?source=${sourceParam}&mediaTicket=${encodeURIComponent(payload.mediaTicket ?? "")}`,
        );
        expect(ticketed.status).toBe(200);
        expect(ticketed.headers.get("content-disposition")).toBe(
          `attachment; filename="__ ticketed (final).txt"; filename*=UTF-8''%E6%B5%8B%E8%AF%95%20ticketed%20%28final%29.txt`,
        );
        expect(await ticketed.text()).toBe("ticketed control ui media\n");

        const ranged = await fetch(
          `${route}?source=${sourceParam}&mediaTicket=${encodeURIComponent(payload.mediaTicket ?? "")}`,
          { headers: { Range: "bytes=9-15" } },
        );
        expect(ranged.status).toBe(206);
        expect(ranged.headers.get("accept-ranges")).toBe("bytes");
        expect(ranged.headers.get("content-range")).toBe("bytes 9-15/26");
        expect(ranged.headers.get("content-length")).toBe("7");
        expect(ranged.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]+"$/);
        expect(await ranged.text()).toBe("control");

        const head = await fetch(
          `${route}?source=${sourceParam}&mediaTicket=${encodeURIComponent(payload.mediaTicket ?? "")}`,
          { method: "HEAD" },
        );
        expect(head.status).toBe(200);
        expect(head.headers.get("accept-ranges")).toBe("bytes");
        expect(head.headers.get("content-length")).toBe("26");
        expect(head.headers.get("etag")).toBe(ranged.headers.get("etag"));
        expect(await head.text()).toBe("");

        for (const method of ["GET", "HEAD"]) {
          const notModified = await fetch(
            `${route}?source=${sourceParam}&mediaTicket=${encodeURIComponent(payload.mediaTicket ?? "")}`,
            {
              method,
              headers: {
                "If-None-Match": `W/${ranged.headers.get("etag")}`,
                Range: "bytes=9-15",
                "If-Range": '"stale"',
              },
            },
          );
          expect(notModified.status).toBe(304);
          expect(notModified.headers.get("etag")).toBe(ranged.headers.get("etag"));
          expect(notModified.headers.get("content-length")).toBeNull();
          expect(await notModified.text()).toBe("");
        }

        const emptyFilePath = path.join(mediaDir, "empty.bin");
        await fs.writeFile(emptyFilePath, Buffer.alloc(0));
        const empty = await fetch(`${route}?source=${encodeURIComponent(emptyFilePath)}`, {
          headers: { Authorization: `Bearer ${CONTROL_UI_E2E_TOKEN}` },
        });
        expect(empty.status).toBe(200);
        expect(empty.headers.get("content-length")).toBe("0");
        expect((await empty.arrayBuffer()).byteLength).toBe(0);

        const otherFilePath = path.join(mediaDir, "other-preview.txt");
        await fs.writeFile(otherFilePath, "other media\n", "utf8");
        const wrongSource = await fetch(
          `${route}?source=${encodeURIComponent(otherFilePath)}&mediaTicket=${encodeURIComponent(payload.mediaTicket ?? "")}`,
        );
        expect(wrongSource.status).toBe(401);
      },
      {
        serverOptions: {
          auth: { mode: "token", token: CONTROL_UI_E2E_TOKEN },
          controlUiEnabled: true,
        },
      },
    );
  });

  test("serves the same bytes for every canonical file URL form", async () => {
    const stateDir = process.env.OPENCLAW_STATE_DIR;
    if (!stateDir) {
      throw new Error("OPENCLAW_STATE_DIR is required for gateway e2e media fixtures");
    }
    testState.gatewayAuth = { mode: "token", token: CONTROL_UI_E2E_TOKEN };

    const mediaDir = path.join(stateDir, "media", "control-ui-assistant-media-scheme-case-e2e");
    await fs.mkdir(mediaDir, { recursive: true });
    const filePath = path.join(mediaDir, "scheme case.txt");
    await fs.writeFile(filePath, "scheme-case control ui media\n", "utf8");
    const lowercaseUrl = pathToFileURL(filePath).href;

    await withGatewayServer(
      async ({ port }) => {
        const route = `http://127.0.0.1:${port}/__openclaw__/assistant-media`;
        const headers = { Authorization: `Bearer ${CONTROL_UI_E2E_TOKEN}` };
        const get = async (source: string) =>
          await fetch(`${route}?source=${encodeURIComponent(source)}`, { headers });

        const lowercase = await get(lowercaseUrl);
        expect(lowercase.status).toBe(200);
        const served = await lowercase.text();

        // Every form below denotes the same file under RFC 3986/8089: the scheme is
        // case-insensitive and the empty authority is optional.
        const equivalentUrls = [
          lowercaseUrl.replace(/^file:/u, "FILE:"),
          lowercaseUrl.replace(/^file:/u, "File:"),
          lowercaseUrl.replace(/^file:\/\//u, "file:"),
          lowercaseUrl.replace(/^file:\/\//u, "FILE:"),
        ];
        for (const url of equivalentUrls) {
          const response = await get(url);
          expect(response.status).toBe(200);
          expect(await response.text()).toBe(served);
        }

        // Tickets are signed over the normalized path, so one minted for the
        // canonical spelling has to satisfy a ticket-only fetch that names the
        // same file another way. Before the scheme test recognized that spelling
        // the second request never reached the same normalized path.
        const metadata = await fetch(`${route}?meta=1&source=${encodeURIComponent(lowercaseUrl)}`, {
          headers,
        });
        expect(metadata.status).toBe(200);
        const ticket = ((await metadata.json()) as { mediaTicket?: string }).mediaTicket ?? "";
        expect(ticket).toMatch(/^v1\./);
        const ticketed = await fetch(
          `${route}?source=${encodeURIComponent(lowercaseUrl.replace(/^file:\/\//u, "FILE:"))}` +
            `&mediaTicket=${encodeURIComponent(ticket)}`,
        );
        expect(ticketed.status).toBe(200);
        expect(await ticketed.text()).toBe(served);

        // Recognizing more spellings must not widen what safeFileURLToPath refuses;
        // remote hosts stay rejected in every casing and authority form.
        for (const remote of [
          "file://evil-host/etc/hostname",
          "FILE://evil-host/etc/hostname",
          "File://evil-host/etc/hostname",
        ]) {
          expect((await get(remote)).status).toBe(404);
        }
      },
      {
        serverOptions: {
          auth: { mode: "token", token: CONTROL_UI_E2E_TOKEN },
          controlUiEnabled: true,
        },
      },
    );
  });
});
