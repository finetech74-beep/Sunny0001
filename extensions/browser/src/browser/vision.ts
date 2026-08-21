/**
 * Browser screenshot description helpers built on the shared media image
 * understanding contract. No browser-specific model registry lives here.
 */

import { readFile } from "node:fs/promises";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import type { describeImageFile as DescribeImageFileFn } from "openclaw/plugin-sdk/media-understanding-runtime";
import type { saveMediaBuffer as SaveMediaBufferFn } from "../sdk-setup-tools.js";
import type { normalizeBrowserScreenshot as NormalizeBrowserScreenshotFn } from "./screenshot.js";

/** Default prompt for turning browser screenshots into text-only page context. */
const DEFAULT_BROWSER_SCREENSHOT_DESCRIPTION_PROMPT =
  "Describe what is visible in this browser screenshot. Capture page layout, headings, primary content blocks, visible text, and notable interactive elements so a text-only assistant can reason about the page.";

/** Input context for browser screenshot image understanding. */
type BrowserScreenshotDescriptionContext = {
  cfg: OpenClawConfig;
  filePath: string;
  agentDir?: string;
  workspaceDir?: string;
  agentId?: string;
  activeModel?: {
    provider?: string;
    model?: string;
  };
  mediaScope?: {
    sessionKey?: string;
    channel?: string;
    chatType?: string;
  };
  imageSanitization?: {
    maxDimensionPx?: number;
  };
};

/** Dependencies injected so Browser tests can avoid loading media runtimes. */
type BrowserScreenshotDescriptionDeps = {
  describeImageFile: typeof DescribeImageFileFn;
  normalizeBrowserScreenshot: typeof NormalizeBrowserScreenshotFn;
  saveMediaBuffer: typeof SaveMediaBufferFn;
};

/** Result returned from browser screenshot description. */
type BrowserScreenshotDescriptionResult = {
  text: string;
  provider?: string;
  model?: string;
  decision?: unknown;
};

function normalizeActiveModel(
  activeModel: BrowserScreenshotDescriptionContext["activeModel"],
): { provider: string; model?: string } | undefined {
  const provider = activeModel?.provider?.trim();
  if (!provider) {
    return undefined;
  }
  const model = activeModel?.model?.trim();
  return model ? { provider, model } : { provider };
}

async function resolveImageUnderstandingFilePath(
  ctx: BrowserScreenshotDescriptionContext,
  deps: BrowserScreenshotDescriptionDeps,
): Promise<string> {
  const maxDimensionPx = ctx.imageSanitization?.maxDimensionPx;
  if (typeof maxDimensionPx !== "number" || !Number.isFinite(maxDimensionPx)) {
    return ctx.filePath;
  }

  const source = await readFile(ctx.filePath);
  const normalized = await deps.normalizeBrowserScreenshot(source, {
    maxSide: Math.max(1, Math.floor(maxDimensionPx)),
  });
  if (normalized.buffer === source) {
    return ctx.filePath;
  }
  const saved = await deps.saveMediaBuffer(
    normalized.buffer,
    normalized.contentType ?? "image/jpeg",
    "browser",
  );
  return saved.path;
}

/**
 * Resolves the effective agent id for image understanding. Callers that do not
 * thread an explicit agentDir or agentId (e.g. the gateway-proxied browser
 * tool) previously left both empty here, which made every screenshot
 * description fail with "Image understanding requires agentDir". The media
 * runtime owns the canonical agentId -> agentDir/auth resolution, so only the
 * identity is derived here. Both the explicit agent id and the session key go
 * through the canonical resolver together so a conflicting pair keeps being
 * rejected instead of silently selecting the explicit agent's directory.
 *
 * The agent-runtime import stays dynamic so this module adds nothing to the
 * startup bundle (the startup JS size budget is exact).
 */
async function resolveScreenshotAgentId(
  ctx: BrowserScreenshotDescriptionContext,
): Promise<string | undefined> {
  if (ctx.agentDir) {
    // An explicit directory wins in the media runtime; no id needed.
    return undefined;
  }
  const { resolveSessionAgentIds } = await import("openclaw/plugin-sdk/agent-runtime");
  return resolveSessionAgentIds({
    ...(ctx.agentId ? { agentId: ctx.agentId } : {}),
    sessionKey: ctx.mediaScope?.sessionKey,
    config: ctx.cfg,
  }).sessionAgentId;
}

/** Produces a text description for a browser screenshot, or null when no text was produced. */
export async function describeBrowserScreenshot(
  ctx: BrowserScreenshotDescriptionContext,
  deps: BrowserScreenshotDescriptionDeps,
): Promise<BrowserScreenshotDescriptionResult | null> {
  const filePath = await resolveImageUnderstandingFilePath(ctx, deps);
  const agentId = await resolveScreenshotAgentId(ctx);
  const described = await deps.describeImageFile({
    filePath,
    cfg: ctx.cfg,
    prompt: DEFAULT_BROWSER_SCREENSHOT_DESCRIPTION_PROMPT,
    ...(agentId ? { agentId } : {}),
    agentDir: ctx.agentDir,
    workspaceDir: ctx.workspaceDir,
    activeModel: normalizeActiveModel(ctx.activeModel),
    scopeContext: ctx.mediaScope,
  });
  const text = described.text?.trim();
  if (!text) {
    return null;
  }
  return {
    text,
    provider: described.provider,
    model: described.model,
    decision: described.decision,
  };
}

/** Neutralizes model-generated MEDIA directives before feeding text back to tools. */
export function neutralizeMediaDirectives(text: string): string {
  if (!text || !/media:/i.test(text)) {
    return text;
  }
  const lines = text.split("\n");
  let changed = false;
  for (const [i, line] of lines.entries()) {
    const leading = line.length - line.trimStart().length;
    const rest = line.slice(leading);
    if (/^MEDIA:/i.test(rest)) {
      lines[i] = `${line.slice(0, leading)}[neutralized] ${rest}`;
      changed = true;
    }
  }
  return changed ? lines.join("\n") : text;
}
