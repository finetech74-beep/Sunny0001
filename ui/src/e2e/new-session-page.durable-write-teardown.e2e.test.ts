import path from "node:path";
import { expect, it } from "vitest";
import {
  controlUiSessionPath,
  createNewSessionPageE2eSuite,
  installMockGateway,
  navigateInApp,
} from "./new-session-page.test-support.ts";

const suite = createNewSessionPageE2eSuite();

suite.define(() => {
  it("restores prompt text and files after page teardown and reload", async () => {
    const context = await suite.browser.newContext({
      locale: "en-US",
      serviceWorkers: "block",
      viewport: { height: 900, width: 1280 },
    });
    try {
      const text = "keep this draft through page teardown";
      const fileName = "favicon-32.png";
      const firstPage = await context.newPage();
      await installMockGateway(firstPage);
      await firstPage.goto(`${suite.server.baseUrl}new`);
      await firstPage.locator(".new-session-page__message").fill(text);
      await firstPage
        .locator(".agent-chat__photo-input")
        .setInputFiles(path.join(process.cwd(), "ui/public/favicon-32.png"));
      await firstPage.getByRole("button", { name: `Open image ${fileName}` }).waitFor();
      await firstPage.evaluate(() => {
        document.querySelector("openclaw-new-session-page")?.remove();
      });
      await firstPage.close();

      const restoredPage = await context.newPage();
      await installMockGateway(restoredPage);
      await restoredPage.goto(`${suite.server.baseUrl}new`);
      await expect
        .poll(() => restoredPage.locator(".new-session-page__message").inputValue())
        .toBe(text);
      await restoredPage.getByRole("button", { name: `Open image ${fileName}` }).waitFor();
    } finally {
      await context.close();
    }
  });

  it("isolates route drafts and retires incognito and submitted drafts", async () => {
    const context = await suite.browser.newContext({
      locale: "en-US",
      serviceWorkers: "block",
      viewport: { height: 900, width: 1280 },
    });
    try {
      const page = await context.newPage();
      await installMockGateway(page, {
        methodResponses: {
          "sessions.create": { key: "agent:main:retired-draft", runStarted: true },
        },
      });
      await page.goto(`${suite.server.baseUrl}new?agent=main`);
      const message = page.locator(".new-session-page__message");
      await message.fill("main route draft");
      await navigateInApp(page, "new-session", "?agent=writer");
      await expect.poll(() => message.inputValue()).toBe("");
      await message.fill("writer route draft");
      await navigateInApp(page, "new-session", "?agent=main");
      await expect.poll(() => message.inputValue()).toBe("main route draft");

      await page.getByRole("switch", { name: "Incognito" }).click();
      await page.reload();
      await expect.poll(() => message.inputValue()).toBe("");
      await navigateInApp(page, "new-session", "?agent=writer");
      await expect.poll(() => message.inputValue()).toBe("writer route draft");
      await page.getByRole("button", { name: "Start session" }).click();
      await page.waitForURL(
        (url) => url.pathname === controlUiSessionPath("agent:main:retired-draft"),
      );
      await page.close();
      const restoredPage = await context.newPage();
      await installMockGateway(restoredPage);
      await restoredPage.goto(`${suite.server.baseUrl}new?agent=writer`);
      await expect
        .poll(() => restoredPage.locator(".new-session-page__message").inputValue())
        .toBe("");
    } finally {
      await context.close();
    }
  });
});
