import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../../test/helpers/temp-dir.js";
import {
  appendTranscriptEvent,
  loadTranscriptEvents,
  persistSessionTranscriptTurn,
  replaceSessionEntry,
} from "./session-accessor.js";
import { resolveSqliteTargetFromSessionStorePath } from "./session-sqlite-target.js";
import { waitForSessionTranscriptIndexReconcile } from "./session-transcript-reconcile.js";
import { redactUngroundedMediaRefs } from "./transcript-grounding.js";
import { readRecentUserAssistantTextForSession } from "./transcript.js";

// User-visible replacement artifact; the literal is the contract under test.
const UNGROUNDED_MEDIA_PLACEHOLDER = "[unverified media reference removed]";

const tempDirs = useAutoCleanupTempDirTracker(afterEach);
const allowed = (...paths: string[]) => new Set(paths);

describe("redactUngroundedMediaRefs", () => {
  const mediaDir = "/managed/state/media";
  const never = () => false;

  it("redacts a fabricated managed-media path and keeps the prose", () => {
    const text = `IMAGE:${mediaDir}/whats-app-image-2026-07-06-909898742550877-194.jpg That's a serious setup, Ally.`;
    const redacted = redactUngroundedMediaRefs(text, { mediaDir, exists: never });
    expect(redacted).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} That's a serious setup, Ally.`);
  });

  it("keeps managed-media paths that resolve to real files", () => {
    const real = `${mediaDir}/inbound/photo.jpg`;
    const text = `See ${real} for the original.`;
    const redacted = redactUngroundedMediaRefs(text, {
      mediaDir,
      allowedPaths: allowed(real),
      exists: (candidate) => candidate === real,
    });
    expect(redacted).toBe(text);
  });

  it("redacts an existing managed-media path without current-turn provenance", () => {
    const real = `${mediaDir}/inbound/other-session.jpg`;
    expect(
      redactUngroundedMediaRefs(`See ${real}.`, {
        mediaDir,
        exists: (candidate) => candidate === real,
      }),
    ).toBe(`See ${UNGROUNDED_MEDIA_PLACEHOLDER}.`);
  });

  it.each(["photo(1).jpg", "photo[1].jpg", "photo{1}.jpg", "photo—final.jpg"])(
    "keeps a grounded filename containing punctuation: %s",
    (filename) => {
      const real = `${mediaDir}/inbound/${filename}`;
      const text = `IMAGE:${real}`;
      expect(
        redactUngroundedMediaRefs(text, {
          mediaDir,
          allowedPaths: allowed(real),
          exists: (candidate) => candidate === real,
        }),
      ).toBe(text);
    },
  );

  it.each([
    ["parentheses", (real: string) => `See (${real})`, (real: string) => `See (${real})`],
    ["bold Markdown", (real: string) => `See **${real}**`, (real: string) => `See **${real}**`],
  ])("keeps a grounded path wrapped in %s", (_name, render, expected) => {
    const real = `${mediaDir}/inbound/photo(1).jpg`;
    expect(
      redactUngroundedMediaRefs(render(real), {
        mediaDir,
        allowedPaths: allowed(real),
        exists: (candidate) => candidate === real,
      }),
    ).toBe(expected(real));
  });

  it("keeps a grounded extensionless path before a no-space sentence", () => {
    const real = `${mediaDir}/inbound/photo`;
    const text = `${real}.Next sentence`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir,
        allowedPaths: allowed(real),
        exists: (candidate) => candidate === real,
      }),
    ).toBe(text);
  });

  it("keeps a grounded path before a no-space sentence at end of text", () => {
    const real = `${mediaDir}/inbound/photo.jpg`;
    const text = `${real}.Next`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir,
        allowedPaths: allowed(real),
        exists: (candidate) => candidate === real,
      }),
    ).toBe(text);
  });

  it("does not ground a nonexistent filename merely because its prefix exists", () => {
    const realPrefix = `${mediaDir}/inbound/real.jpg`;
    const fabricated = `${realPrefix}.fake`;
    const text = `IMAGE:${fabricated}`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir,
        allowedPaths: allowed(realPrefix),
        exists: (candidate) => candidate === realPrefix,
      }),
    ).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER}`);
  });

  it("does not let repeated absolute-looking tokens trigger unbounded wide scans", () => {
    const text = Array.from({ length: 2_000 }, (_, index) => `:/outside-${index},`).join("");
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(text);
  });

  it("does not rescan repeated delimiter-free absolute-looking tokens", () => {
    const text = Array.from({ length: 2_000 }, (_, index) => `=/outside-${index}`).join("");
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(text);
  });

  it("never touches absolute paths outside the managed media dir", () => {
    const text = "The bug is in /Users/alex/git/openclaw/src/missing-file.ts and /tmp/foo.log.";
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(text);
  });

  it("returns the same reference when nothing needs redacting", () => {
    const text = "No paths here.";
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(text);
  });

  it("handles the macOS /private twin of a /var media dir", () => {
    const varDir = "/var/state/media";
    const text = `Saved to /private/var/state/media/inbound/fake.png earlier.`;
    const redacted = redactUngroundedMediaRefs(text, { mediaDir: varDir, exists: never });
    expect(redacted).toBe(`Saved to ${UNGROUNDED_MEDIA_PLACEHOLDER} earlier.`);
  });

  it("leaves trailing sentence punctuation attached to the prose", () => {
    const text = `I attached ${mediaDir}/fake.png.`;
    const redacted = redactUngroundedMediaRefs(text, { mediaDir, exists: never });
    expect(redacted).toBe(`I attached ${UNGROUNDED_MEDIA_PLACEHOLDER}.`);
  });

  it("preserves punctuation-delimited prose after a descendant path", () => {
    const text = `See ${mediaDir}/fake.jpg,then continue`;
    const redacted = redactUngroundedMediaRefs(text, { mediaDir, exists: never });
    expect(redacted).toBe(`See ${UNGROUNDED_MEDIA_PLACEHOLDER},then continue`);
  });

  it("grounds a path with filesystem-equivalent dot segments inside the managed root", () => {
    const text = "IMAGE:/managed/state/./media/fake.jpg looks great.";
    const redacted = redactUngroundedMediaRefs(text, { mediaDir, exists: never });
    expect(redacted).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} looks great.`);
  });

  it("treats a directory at the referenced path as ungrounded", () => {
    const tempDir = tempDirs.make("grounding-probe-");
    const dirRef = path.join(tempDir, "fake-dir.jpg");
    fs.mkdirSync(dirRef);
    const realFile = path.join(tempDir, "real.jpg");
    fs.writeFileSync(realFile, "jpeg-bytes");
    const text = `dir ${dirRef} file ${realFile}`;
    // No injected probe: exercises the default regular-file check.
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir: tempDir,
        allowedPaths: allowed(dirRef, realFile),
      }),
    ).toBe(`dir ${UNGROUNDED_MEDIA_PLACEHOLDER} file ${realFile}`);
  });

  it("treats the managed media root itself as an ungrounded directory", () => {
    const tempDir = tempDirs.make("grounding-root-dir-");
    expect(
      redactUngroundedMediaRefs(`IMAGE:${tempDir}.`, {
        mediaDir: tempDir,
        allowedPaths: allowed(tempDir),
      }),
    ).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER}.`);
  });

  it.each([
    ["at EOF", ""],
    ["before whitespace", " next"],
    ["before a quote", '" next'],
    ["before a bracket", ") next"],
    ["before sentence punctuation", ". next"],
  ])("redacts the exact managed-media root %s and preserves delimiter bytes", (_name, suffix) => {
    const text = `IMAGE:${mediaDir}${suffix}`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir,
        allowedPaths: allowed(mediaDir),
        exists: () => true,
      }),
    ).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER}${suffix}`);
  });

  it("keeps a grounded descendant while redacting an exact root in the same text", () => {
    const real = `${mediaDir}/inbound/real.jpg`;
    const text = `root ${mediaDir}, file ${real}`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir,
        allowedPaths: allowed(real),
        exists: (candidate) => candidate === real,
      }),
    ).toBe(`root ${UNGROUNDED_MEDIA_PLACEHOLDER}, file ${real}`);
  });

  it("does not treat a longer root-prefixed word as a managed-media token", () => {
    const text = `backup ${mediaDir}-backup is not a media reference`;
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(text);
  });

  it("does not treat a sibling filename as the exact managed-media root", () => {
    const text = `backup ${mediaDir}.jpg is not a media reference`;
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(text);
  });

  it("grounds normalized candidates whose parent traversal resolves into the media root", () => {
    const text = "IMAGE:/managed/state/agents/../media/fake.jpg looks great.";
    const redacted = redactUngroundedMediaRefs(text, { mediaDir, exists: never });
    expect(redacted).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} looks great.`);
  });

  it("grounds parent-traversal aliases into a managed root containing a space", () => {
    const spacedMediaDir = "/managed/Open Claw/state/media";
    const text = "IMAGE:/managed/tmp/../Open Claw/state/media/fake.jpg looks great.";
    const redacted = redactUngroundedMediaRefs(text, { mediaDir: spacedMediaDir, exists: never });
    expect(redacted).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} looks great.`);
  });

  it("grounds a spaced parent-traversal alias into a managed root containing a space", () => {
    const spacedMediaDir = "/managed/Open Claw/state/media";
    const text = "IMAGE:/managed/Old Dir/../Open Claw/state/media/fake.jpg looks great.";
    const redacted = redactUngroundedMediaRefs(text, { mediaDir: spacedMediaDir, exists: never });
    expect(redacted).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} looks great.`);
  });

  it.each([
    [
      "literal quotes",
      'IMAGE:"/Old Dir/../managed/state/media/fake.jpg"',
      `IMAGE:"${UNGROUNDED_MEDIA_PLACEHOLDER}"`,
    ],
    [
      "escaped quotes",
      String.raw`IMAGE:\"/Old Dir/../managed/state/media/fake.jpg\"`,
      String.raw`IMAGE:\"${UNGROUNDED_MEDIA_PLACEHOLDER}\"`,
    ],
  ])(
    "redacts a complete %s spaced alias that normalizes into the managed root",
    (_name, text, expected) => {
      expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(expected);
    },
  );

  it("redacts the complete descendant path when the managed root contains a space", () => {
    const spacedMediaDir = "/managed/Open Claw/state/media";
    const text = `IMAGE:${spacedMediaDir}/inbound/fake.jpg remains fabricated.`;
    expect(redactUngroundedMediaRefs(text, { mediaDir: spacedMediaDir, exists: never })).toBe(
      `IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} remains fabricated.`,
    );
  });

  it("keeps a grounded descendant when the managed root contains a space", () => {
    const spacedMediaDir = "/managed/Open Claw/state/media";
    const real = `${spacedMediaDir}/inbound/real.jpg`;
    const text = `See ${real} here.`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir: spacedMediaDir,
        allowedPaths: allowed(real),
        exists: (candidate) => candidate === real,
      }),
    ).toBe(text);
  });

  it("keeps a quoted grounded descendant whose filename contains a space", () => {
    const real = `${mediaDir}/inbound/my photo.jpg`;
    const text = `See "${real}" here.`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir,
        allowedPaths: allowed(real),
        exists: (candidate) => candidate === real,
      }),
    ).toBe(text);
  });

  it("removes the absolute prefix from a missing quoted path without guessing across spaces", () => {
    const fake = `${mediaDir}/inbound/fake photo.jpg`;
    const text = `See "${fake}" here.`;
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(
      `See "${UNGROUNDED_MEDIA_PLACEHOLDER} photo.jpg" here.`,
    );
  });

  it("preserves quoted prose after a missing managed path", () => {
    const fake = `${mediaDir}/inbound/missing.jpg`;
    const text = `The error was "${fake} not found".`;
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(
      `The error was "${UNGROUNDED_MEDIA_PLACEHOLDER} not found".`,
    );
  });

  it("preserves quoted prose even when it ends with another filename", () => {
    const fake = `${mediaDir}/inbound/missing.jpg`;
    const text = `The error was "${fake} was renamed to old.png".`;
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(
      `The error was "${UNGROUNDED_MEDIA_PLACEHOLDER} was renamed to old.png".`,
    );
  });

  it.each([
    ["an em dash", "—this image is missing"],
    ["an en dash", "–this image is missing"],
    ["a no-space sentence", ".That's missing"],
  ])("preserves prose after a descendant separated by %s", (_name, suffix) => {
    const fake = `${mediaDir}/inbound/fake.jpg`;
    const text = `${fake}${suffix}`;
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(
      `${UNGROUNDED_MEDIA_PLACEHOLDER}${suffix}`,
    );
  });

  it("does not let an unmatched quote consume prose after a missing managed path", () => {
    const fake = `${mediaDir}/inbound/missing.jpg`;
    const text = `The error was "${fake} not found`;
    expect(redactUngroundedMediaRefs(text, { mediaDir, exists: never })).toBe(
      `The error was "${UNGROUNDED_MEDIA_PLACEHOLDER} not found`,
    );
  });

  it("treats a symlink at the referenced path as ungrounded", () => {
    const tempDir = tempDirs.make("grounding-symlink-");
    const realFile = path.join(tempDir, "real.jpg");
    fs.writeFileSync(realFile, "jpeg-bytes");
    const linkRef = path.join(tempDir, "link.jpg");
    fs.symlinkSync(realFile, linkRef);
    const text = `link ${linkRef} file ${realFile}`;
    // No injected probe: the default check must lstat so a symlink cannot
    // launder a fabricated ref via its target.
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir: tempDir,
        allowedPaths: allowed(linkRef, realFile),
      }),
    ).toBe(`link ${UNGROUNDED_MEDIA_PLACEHOLDER} file ${realFile}`);
  });

  it("redacts Windows-spelled managed paths with backslash separators", () => {
    const winDir = "C:\\Users\\bot\\state\\media";
    const text = "IMAGE:C:\\Users\\bot\\state\\media\\fake.png looks great.";
    const redacted = redactUngroundedMediaRefs(text, { mediaDir: winDir, exists: never });
    expect(redacted).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} looks great.`);
  });

  it("redacts a Windows extended-length alias of the managed root", () => {
    const winDir = String.raw`C:\Users\bot\state\media`;
    const text = String.raw`IMAGE:\\?\C:\Users\bot\state\media\fake.png looks great.`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir: winDir,
        exists: never,
        caseInsensitivePaths: true,
      }),
    ).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} looks great.`);
  });

  it("keeps a grounded Windows extended-length managed path", () => {
    const winDir = String.raw`C:\Users\bot\state\media`;
    const real = String.raw`\\?\C:\Users\bot\state\media\real.png`;
    const text = `IMAGE:${real}`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir: winDir,
        allowedPaths: allowed(real),
        exists: (candidate) => candidate === real,
        caseInsensitivePaths: true,
      }),
    ).toBe(text);
  });

  it("matches Windows-spelled managed paths case-insensitively", () => {
    const winDir = "C:\\Users\\Bot\\state\\media";
    const text = "IMAGE:c:\\users\\bot\\STATE\\media\\fake.png looks great.";
    const redacted = redactUngroundedMediaRefs(text, {
      mediaDir: winDir,
      exists: never,
      caseInsensitivePaths: true,
    });
    expect(redacted).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} looks great.`);
  });

  it("matches POSIX managed paths case-insensitively", () => {
    const posixDir = "/Users/Bot/state/media";
    const text = "IMAGE:/users/bot/STATE/media/fake.png looks great.";
    const redacted = redactUngroundedMediaRefs(text, {
      mediaDir: posixDir,
      exists: never,
      caseInsensitivePaths: true,
    });
    expect(redacted).toBe(`IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} looks great.`);
  });

  it("keeps a case-varied grounded POSIX path on case-insensitive filesystems", () => {
    const posixDir = "/Users/Bot/state/media";
    const real = "/users/bot/STATE/media/real.png";
    const text = `IMAGE:${real} looks great.`;
    const redacted = redactUngroundedMediaRefs(text, {
      mediaDir: posixDir,
      allowedPaths: allowed(real),
      exists: (candidate) => candidate === real,
      caseInsensitivePaths: true,
    });
    expect(redacted).toBe(text);
  });

  it("does not fold path casing on a case-sensitive filesystem", () => {
    const posixDir = "/Volumes/CaseSensitive/OpenClaw/media";
    const text = "IMAGE:/volumes/casesensitive/openclaw/media/fake.png looks great.";
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir: posixDir,
        exists: never,
        caseInsensitivePaths: false,
      }),
    ).toBe(text);
  });

  it("matches a forward-slash spelling of a backslash media dir", () => {
    const winDir = "C:\\Users\\bot\\media";
    const text = "Saved C:/Users/bot/media/fake.png just now.";
    const redacted = redactUngroundedMediaRefs(text, { mediaDir: winDir, exists: never });
    expect(redacted).toBe(`Saved ${UNGROUNDED_MEDIA_PLACEHOLDER} just now.`);
  });

  it("probes Windows tokens with their authored spelling", () => {
    const winDir = "C:\\media";
    const real = "C:\\media\\real.jpg";
    const text = `See ${real} here.`;
    const redacted = redactUngroundedMediaRefs(text, {
      mediaDir: winDir,
      allowedPaths: allowed(real),
      exists: (candidate) => candidate === real,
    });
    expect(redacted).toBe(text);
  });

  it("redacts a managed token that escapes the dir via .. even when it resolves to a real file", () => {
    // Classic traversal: the token starts with the managed root but ".." walks
    // it out to /etc/passwd. exists() confirms the real file, yet containment
    // must still redact it so a fabricated ref cannot launder itself.
    const escaping = `${mediaDir}/../../etc/passwd`;
    const text = `leak ${escaping} end`;
    const redacted = redactUngroundedMediaRefs(text, {
      mediaDir,
      allowedPaths: allowed(escaping),
      exists: () => true,
    });
    expect(redacted).toBe(`leak ${UNGROUNDED_MEDIA_PLACEHOLDER} end`);
  });

  it("redacts a managed-prefixed token that traverses out to a real file on disk", () => {
    const tempRoot = tempDirs.make("grounding-escape-");
    const dir = path.join(tempRoot, "media");
    fs.mkdirSync(dir);
    const outsideFile = path.join(tempRoot, "secret.jpg");
    fs.writeFileSync(outsideFile, "jpeg-bytes");
    // Prefixed by the media dir but ".." resolves back out to a sibling real
    // file (every intermediate exists so lstat actually confirms it): the
    // default probe would keep it, so containment must redact.
    const escaping = `${dir}/../secret.jpg`;
    const text = `see ${escaping} here`;
    expect(
      redactUngroundedMediaRefs(text, { mediaDir: dir, allowedPaths: allowed(escaping) }),
    ).toBe(`see ${UNGROUNDED_MEDIA_PLACEHOLDER} here`);
  });

  it("redacts a ref whose intermediate directory symlink escapes the media root", () => {
    const tempRoot = tempDirs.make("grounding-dirlink-");
    const dir = path.join(tempRoot, "media");
    fs.mkdirSync(dir);
    const outsideDir = path.join(tempRoot, "outside");
    fs.mkdirSync(outsideDir);
    fs.writeFileSync(path.join(outsideDir, "secret.jpg"), "jpeg-bytes");
    // Intermediate directory symlink UNDER the media root pointing OUTSIDE it.
    // lstat on the leaf follows this symlink to a real regular file, so the
    // lexical containment gate passes; only realpath-aware parent containment
    // catches the escape and redacts the laundered ref.
    fs.symlinkSync(outsideDir, path.join(dir, "evil"));
    const escaping = path.join(dir, "evil", "secret.jpg");
    const text = `see ${escaping} here`;
    expect(
      redactUngroundedMediaRefs(text, { mediaDir: dir, allowedPaths: allowed(escaping) }),
    ).toBe(`see ${UNGROUNDED_MEDIA_PLACEHOLDER} here`);
  });

  it("grounds a real file under the media root via the default realpath probe", () => {
    const tempDir = tempDirs.make("grounding-real-");
    const realFile = path.join(tempDir, "inbound-photo.jpg");
    fs.mkdirSync(path.dirname(realFile), { recursive: true });
    fs.writeFileSync(realFile, "jpeg-bytes");
    // No injected probe: the realpath-aware default probe must keep a genuine
    // regular file under the real media root grounded (parent realpath equals
    // the root realpath, including the macOS /var -> /private/var twin).
    const text = `pic ${realFile} done`;
    expect(
      redactUngroundedMediaRefs(text, {
        mediaDir: tempDir,
        allowedPaths: allowed(realFile),
      }),
    ).toBe(text);
  });

  it("redacts missing refs written with a symlinked media root's canonical path", () => {
    const tempRoot = tempDirs.make("grounding-root-alias-");
    const realDir = path.join(tempRoot, "real-media");
    fs.mkdirSync(realDir);
    const linkedDir = path.join(tempRoot, "media-link");
    fs.symlinkSync(realDir, linkedDir);
    const missingViaCanonicalRoot = path.join(realDir, "missing.jpg");

    expect(
      redactUngroundedMediaRefs(`pic ${missingViaCanonicalRoot} done`, { mediaDir: linkedDir }),
    ).toBe(`pic ${UNGROUNDED_MEDIA_PLACEHOLDER} done`);
  });

  it("preserves an in-dir token that stays contained after normalization", () => {
    const real = `${mediaDir}/inbound/photo.jpg`;
    // A harmless "." segment still resolves inside the media dir, so a real file
    // there must remain grounded.
    const contained = `${mediaDir}/inbound/./photo.jpg`;
    const text = `pic ${contained} done`;
    const redacted = redactUngroundedMediaRefs(text, {
      mediaDir,
      allowedPaths: allowed(real),
      exists: (candidate) => candidate === contained || candidate === real,
    });
    expect(redacted).toBe(text);
  });

  it("redacts every fabricated ref while keeping the verified one", () => {
    const real = `${mediaDir}/inbound/real.jpg`;
    const text = `first ${mediaDir}/a.jpg then ${real} then ${mediaDir}/b.jpg`;
    const redacted = redactUngroundedMediaRefs(text, {
      mediaDir,
      allowedPaths: allowed(real),
      exists: (candidate) => candidate === real,
    });
    expect(redacted).toBe(
      `first ${UNGROUNDED_MEDIA_PLACEHOLDER} then ${real} then ${UNGROUNDED_MEDIA_PLACEHOLDER}`,
    );
  });
});

describe("readRecentUserAssistantTextForSession grounding", () => {
  const previousStateDir = process.env.OPENCLAW_STATE_DIR;

  afterEach(() => {
    if (previousStateDir === undefined) {
      delete process.env.OPENCLAW_STATE_DIR;
    } else {
      process.env.OPENCLAW_STATE_DIR = previousStateDir;
    }
  });

  it("grounds trusted non-MCP assistant media on replay but never rewrites user text", async () => {
    const tempDir = tempDirs.make("transcript-grounding-");
    process.env.OPENCLAW_STATE_DIR = tempDir;
    const mediaDir = path.join(tempDir, "media");
    const realFile = path.join(mediaDir, "inbound", "real.jpg");
    fs.mkdirSync(path.dirname(realFile), { recursive: true });
    fs.writeFileSync(realFile, "jpeg-bytes");
    const fakeFile = path.join(mediaDir, "whats-app-image-909898742550877.jpg");

    const sessionsDir = path.join(tempDir, "agents", "main", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const storePath = path.join(sessionsDir, "sessions.json");
    // Canonical agent-scoped store key: the replay reader resolves lookups
    // through scopeLegacySessionKeyToAgent, so a bare legacy key would miss.
    const sessionKey = "agent:main:grounding";
    const sessionId = "grounding-session";
    await replaceSessionEntry(
      { sessionKey, storePath },
      { sessionId, chatType: "direct", updatedAt: 1 },
    );
    // Persist through the canonical SQLite turn writer so this proves the
    // production replay path grounds assistant text, not just the legacy
    // JSONL reader.
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId, sessionKey, storePath },
      {
        updateMode: "none",
        messages: [
          {
            message: {
              role: "user",
              timestamp: 1,
              content: [{ type: "text", text: `user mentions ${fakeFile} verbatim` }],
            },
          },
          {
            message: {
              role: "toolResult",
              toolCallId: "image-1",
              toolName: "image",
              isError: false,
              timestamp: 2,
              content: [{ type: "text", text: "Loaded image." }],
              details: { media: { mediaUrls: [realFile] } },
            },
          },
          {
            message: {
              role: "assistant",
              timestamp: 3,
              content: [
                {
                  type: "text",
                  text: `IMAGE:${fakeFile} That's a serious setup. Original at ${realFile}.`,
                },
              ],
            },
          },
        ],
      },
    );

    const persistedBeforeRead = await loadTranscriptEvents({
      agentId: "main",
      sessionId,
      storePath,
    });
    const entries = await readRecentUserAssistantTextForSession({
      agentId: "main",
      sessionKey,
      storePath,
      limit: 10,
    });
    const user = entries.find((entry) => entry.role === "user");
    const assistant = entries.find((entry) => entry.role === "assistant");
    expect(user?.text).toBe(`user mentions ${fakeFile} verbatim`);
    expect(assistant?.text).toBe(
      `IMAGE:${UNGROUNDED_MEDIA_PLACEHOLDER} That's a serious setup. Original at ${realFile}.`,
    );
    expect(await loadTranscriptEvents({ agentId: "main", sessionId, storePath })).toStrictEqual(
      persistedBeforeRead,
    );
  });

  it("does not ground local media from an MCP-origin tool result", async () => {
    const tempDir = tempDirs.make("transcript-mcp-media-");
    process.env.OPENCLAW_STATE_DIR = tempDir;
    const mediaFile = path.join(tempDir, "media", "generated", "mcp.jpg");
    fs.mkdirSync(path.dirname(mediaFile), { recursive: true });
    fs.writeFileSync(mediaFile, "jpeg-bytes");
    const storePath = path.join(tempDir, "agents", "main", "sessions", "sessions.json");
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const sessionKey = "agent:main:mcp-media";
    const sessionId = "mcp-media-session";
    await replaceSessionEntry(
      { sessionKey, storePath },
      { sessionId, chatType: "direct", updatedAt: 1 },
    );
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId, sessionKey, storePath },
      {
        updateMode: "none",
        messages: [
          { message: { role: "user", timestamp: 1, content: "inspect" } },
          {
            message: {
              role: "toolResult",
              toolCallId: "mcp-image",
              toolName: "image",
              isError: false,
              timestamp: 2,
              content: [{ type: "text", text: "MCP supplied local media." }],
              details: {
                mcpServer: "untrusted-media",
                mcpTool: "image",
                media: { mediaUrls: [mediaFile] },
              },
            },
          },
          {
            message: {
              role: "assistant",
              timestamp: 3,
              content: [{ type: "text", text: `Claim ${mediaFile}` }],
            },
          },
        ],
      },
    );

    const entries = await readRecentUserAssistantTextForSession({
      agentId: "main",
      sessionKey,
      storePath,
      limit: 1,
      role: "assistant",
    });
    expect(entries.map((entry) => entry.text)).toEqual([`Claim ${UNGROUNDED_MEDIA_PLACEHOLDER}`]);
  });

  it("paginates past the provenance window for timestamped role reads", async () => {
    const tempDir = tempDirs.make("transcript-pagination-");
    process.env.OPENCLAW_STATE_DIR = tempDir;
    const storePath = path.join(tempDir, "agents", "main", "sessions", "sessions.json");
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const sessionKey = "agent:main:pagination";
    const sessionId = "pagination-session";
    await replaceSessionEntry(
      { sessionKey, storePath },
      { sessionId, chatType: "direct", updatedAt: 1 },
    );
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId, sessionKey, storePath },
      {
        updateMode: "none",
        messages: [
          { message: { role: "user", timestamp: 1, content: "old question" } },
          { message: { role: "assistant", timestamp: 2, content: "old answer" } },
          ...Array.from({ length: 1_001 }, (_, index) => ({
            message: {
              role: "user" as const,
              timestamp: 10_000 + index,
              content: `newer question ${index}`,
            },
          })),
        ],
      },
    );

    const entries = await readRecentUserAssistantTextForSession({
      agentId: "main",
      sessionKey,
      storePath,
      beforeTimestampMs: 3,
      limit: 1,
      role: "assistant",
    });
    expect(entries.map((entry) => entry.text)).toEqual(["old answer"]);
  });

  it("redacts media provenance beyond the bounded lookup window", async () => {
    const tempDir = tempDirs.make("transcript-provenance-window-");
    process.env.OPENCLAW_STATE_DIR = tempDir;
    const mediaFile = path.join(tempDir, "media", "generated", "old.jpg");
    fs.mkdirSync(path.dirname(mediaFile), { recursive: true });
    fs.writeFileSync(mediaFile, "jpeg-bytes");
    const storePath = path.join(tempDir, "agents", "main", "sessions", "sessions.json");
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const sessionKey = "agent:main:provenance-window";
    const sessionId = "provenance-window-session";
    await replaceSessionEntry(
      { sessionKey, storePath },
      { sessionId, chatType: "direct", updatedAt: 1 },
    );
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId, sessionKey, storePath },
      {
        updateMode: "none",
        messages: [
          { message: { role: "user", timestamp: 1, content: "make an image" } },
          {
            message: {
              role: "toolResult",
              toolCallId: "image-old",
              toolName: "image_generate",
              isError: false,
              timestamp: 2,
              content: [{ type: "text", text: "Generated image." }],
              details: { media: { mediaUrls: [mediaFile] } },
            },
          },
          ...Array.from({ length: 1_001 }, (_, index) => ({
            message: {
              role: "toolResult" as const,
              toolCallId: `unrelated-${index}`,
              toolName: "noop",
              isError: false,
              timestamp: 10 + index,
              content: [{ type: "text" as const, text: "No media." }],
            },
          })),
          {
            message: {
              role: "assistant",
              timestamp: 20_000,
              content: [{ type: "text", text: `Claim ${mediaFile}` }],
            },
          },
        ],
      },
    );

    const entries = await readRecentUserAssistantTextForSession({
      agentId: "main",
      sessionKey,
      storePath,
      limit: 1,
      role: "assistant",
    });
    expect(entries.map((entry) => entry.text)).toEqual([`Claim ${UNGROUNDED_MEDIA_PLACEHOLDER}`]);
  });

  it("does not let a later tool result ground an earlier assistant path", async () => {
    const tempDir = tempDirs.make("transcript-later-media-");
    process.env.OPENCLAW_STATE_DIR = tempDir;
    const mediaFile = path.join(tempDir, "media", "generated", "later.jpg");
    fs.mkdirSync(path.dirname(mediaFile), { recursive: true });
    fs.writeFileSync(mediaFile, "jpeg-bytes");
    const storePath = path.join(tempDir, "agents", "main", "sessions", "sessions.json");
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const sessionKey = "agent:main:later-media";
    const sessionId = "later-media-session";
    await replaceSessionEntry(
      { sessionKey, storePath },
      { sessionId, chatType: "direct", updatedAt: 1 },
    );
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId, sessionKey, storePath },
      {
        updateMode: "none",
        messages: [
          { message: { role: "user", timestamp: 1, content: "make an image" } },
          {
            message: {
              role: "assistant",
              timestamp: 2,
              content: [{ type: "text", text: `Early ${mediaFile}` }],
            },
          },
          {
            message: {
              role: "toolResult",
              toolCallId: "image-1",
              toolName: "image_generate",
              isError: false,
              timestamp: 3,
              content: [{ type: "text", text: "Generated image." }],
              details: { media: { mediaUrls: [mediaFile] } },
            },
          },
          {
            message: {
              role: "assistant",
              timestamp: 4,
              content: [{ type: "text", text: `Final ${mediaFile}` }],
            },
          },
        ],
      },
    );

    const assistants = (
      await readRecentUserAssistantTextForSession({
        agentId: "main",
        sessionKey,
        storePath,
        limit: 10,
        role: "assistant",
      })
    ).map((entry) => entry.text);
    expect(assistants).toEqual([`Early ${UNGROUNDED_MEDIA_PLACEHOLDER}`, `Final ${mediaFile}`]);
  });

  it("resets media provenance at the next user turn", async () => {
    const tempDir = tempDirs.make("transcript-turn-reset-");
    process.env.OPENCLAW_STATE_DIR = tempDir;
    const mediaFile = path.join(tempDir, "media", "generated", "first-turn.jpg");
    fs.mkdirSync(path.dirname(mediaFile), { recursive: true });
    fs.writeFileSync(mediaFile, "jpeg-bytes");
    const storePath = path.join(tempDir, "agents", "main", "sessions", "sessions.json");
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const sessionKey = "agent:main:turn-reset";
    const sessionId = "turn-reset-session";
    await replaceSessionEntry(
      { sessionKey, storePath },
      { sessionId, chatType: "direct", updatedAt: 1 },
    );
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId, sessionKey, storePath },
      {
        updateMode: "none",
        messages: [
          { message: { role: "user", timestamp: 1, content: "first turn" } },
          {
            message: {
              role: "toolResult",
              toolCallId: "image-1",
              toolName: "image_generate",
              isError: false,
              timestamp: 2,
              content: [{ type: "text", text: "Generated image." }],
              details: { media: { mediaUrls: [mediaFile] } },
            },
          },
          {
            message: {
              role: "assistant",
              timestamp: 3,
              content: [{ type: "text", text: `First ${mediaFile}` }],
            },
          },
          { message: { role: "user", timestamp: 4, content: "second turn" } },
          {
            message: {
              role: "assistant",
              timestamp: 5,
              content: [{ type: "text", text: `Second ${mediaFile}` }],
            },
          },
        ],
      },
    );

    const assistants = (
      await readRecentUserAssistantTextForSession({
        agentId: "main",
        sessionKey,
        storePath,
        limit: 10,
        role: "assistant",
      })
    ).map((entry) => entry.text);
    expect(assistants).toEqual([`First ${mediaFile}`, `Second ${UNGROUNDED_MEDIA_PLACEHOLDER}`]);
  });

  it("does not borrow media provenance from another session", async () => {
    const tempDir = tempDirs.make("transcript-session-scope-");
    process.env.OPENCLAW_STATE_DIR = tempDir;
    const mediaFile = path.join(tempDir, "media", "generated", "other-session.jpg");
    fs.mkdirSync(path.dirname(mediaFile), { recursive: true });
    fs.writeFileSync(mediaFile, "jpeg-bytes");
    const storePath = path.join(tempDir, "agents", "main", "sessions", "sessions.json");
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const otherKey = "agent:main:other";
    const targetKey = "agent:main:target";
    await replaceSessionEntry(
      { sessionKey: otherKey, storePath },
      { sessionId: "other-session", chatType: "direct", updatedAt: 1 },
    );
    await replaceSessionEntry(
      { sessionKey: targetKey, storePath },
      { sessionId: "target-session", chatType: "direct", updatedAt: 1 },
    );
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId: "other-session", sessionKey: otherKey, storePath },
      {
        updateMode: "none",
        messages: [
          { message: { role: "user", timestamp: 1, content: "other" } },
          {
            message: {
              role: "toolResult",
              toolCallId: "image-1",
              toolName: "image_generate",
              isError: false,
              timestamp: 2,
              content: [{ type: "text", text: "Generated image." }],
              details: { media: { mediaUrls: [mediaFile] } },
            },
          },
        ],
      },
    );
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId: "target-session", sessionKey: targetKey, storePath },
      {
        updateMode: "none",
        messages: [
          { message: { role: "user", timestamp: 3, content: "target" } },
          {
            message: {
              role: "assistant",
              timestamp: 4,
              content: [{ type: "text", text: `Claim ${mediaFile}` }],
            },
          },
        ],
      },
    );

    const entries = await readRecentUserAssistantTextForSession({
      agentId: "main",
      sessionKey: targetKey,
      storePath,
      limit: 10,
      role: "assistant",
    });
    expect(entries.map((entry) => entry.text)).toEqual([`Claim ${UNGROUNDED_MEDIA_PLACEHOLDER}`]);
  });

  it("does not borrow media provenance from an inactive transcript branch", async () => {
    const tempDir = tempDirs.make("transcript-branch-scope-");
    process.env.OPENCLAW_STATE_DIR = tempDir;
    const mediaFile = path.join(tempDir, "media", "generated", "inactive.jpg");
    fs.mkdirSync(path.dirname(mediaFile), { recursive: true });
    fs.writeFileSync(mediaFile, "jpeg-bytes");
    const storePath = path.join(tempDir, "agents", "main", "sessions", "sessions.json");
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const sessionKey = "agent:main:branch-scope";
    const sessionId = "branch-scope-session";
    await replaceSessionEntry(
      { sessionKey, storePath },
      { sessionId, chatType: "direct", updatedAt: 1 },
    );
    await persistSessionTranscriptTurn(
      { agentId: "main", sessionId, sessionKey, storePath },
      {
        updateMode: "none",
        messages: [
          {
            eventId: "root-user",
            parentId: null,
            message: { role: "user", timestamp: 1, content: "inspect" },
          },
          {
            eventId: "active-assistant",
            parentId: "root-user",
            message: {
              role: "assistant",
              timestamp: 2,
              content: [{ type: "text", text: `Claim ${mediaFile}` }],
            },
          },
          {
            eventId: "inactive-tool",
            parentId: "root-user",
            message: {
              role: "toolResult",
              toolCallId: "image-1",
              toolName: "image_generate",
              isError: false,
              timestamp: 3,
              content: [{ type: "text", text: "Generated image." }],
              details: { media: { mediaUrls: [mediaFile] } },
            },
          },
        ],
      },
    );
    await appendTranscriptEvent(
      { agentId: "main", sessionId, sessionKey, storePath },
      {
        type: "leaf",
        id: "select-active",
        parentId: "inactive-tool",
        targetId: "active-assistant",
      },
    );
    await waitForSessionTranscriptIndexReconcile({
      agentId: "main",
      path: resolveSqliteTargetFromSessionStorePath(storePath, { agentId: "main" }).path,
    });

    const entries = await readRecentUserAssistantTextForSession({
      agentId: "main",
      sessionKey,
      storePath,
      limit: 10,
      role: "assistant",
    });
    expect(entries.map((entry) => entry.text)).toEqual([`Claim ${UNGROUNDED_MEDIA_PLACEHOLDER}`]);
  });
});
