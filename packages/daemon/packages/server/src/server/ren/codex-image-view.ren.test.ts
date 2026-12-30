import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentSessionConfig, AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { CodexAppServerAgentSession } from "../agent/providers/codex-app-server-agent.js";
import { providerImagesRoot } from "../attachment-files.js";
import {
  codexImageViewImagesToTimeline,
  mapCodexImageViewToolCall,
  snapshotLocalImageFile,
} from "./codex-image-view.js";

const PNG_A = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x01,
]);
const PNG_B = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x02,
]);
const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const GIF89_BYTES = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00", "latin1");
const WEBP_BYTES = Buffer.from("RIFF\x0c\x00\x00\x00WEBP", "latin1");

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function expectedFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(normalized)) {
    return `file:///${normalized.slice(0, 2)}${normalized
      .slice(2)
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/")}`;
  }
  return `file://${normalized
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
}

function createCodexSession(cwd: string) {
  const config: AgentSessionConfig = {
    provider: "codex",
    cwd,
  };
  const session = new CodexAppServerAgentSession(config, null, createTestLogger(), () => {
    throw new Error("Test session cannot spawn Codex app-server");
  });
  const internals = session as unknown as {
    connectionState: string;
    currentThreadId: string | null;
    savedThreadId: string | null;
    activeForegroundTurnId: string | null;
    client: unknown;
    instructionSnapshot: { recordNewThread(id: string): void };
    handleNotification(method: string, params: unknown): Promise<void>;
  };
  internals.connectionState = "connected";
  internals.currentThreadId = "test-thread";
  internals.savedThreadId = "test-thread";
  internals.instructionSnapshot.recordNewThread("test-thread");
  internals.activeForegroundTurnId = "test-turn";
  return { session, internals };
}

describe("codex imageView pairing and snapshotting", () => {
  let rootDir: string;
  let renHome: string;
  let worktreeDir: string;
  let prevRenDaemonHome: string | undefined;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "ren-codex+image-view-"));
    renHome = path.join(rootDir, "daemon-home");
    worktreeDir = path.join(renHome, "worktrees", "wt-1");
    await fs.mkdir(worktreeDir, { recursive: true });
    prevRenDaemonHome = process.env.REN_DAEMON_HOME;
    process.env.REN_DAEMON_HOME = renHome;
  });

  afterEach(async () => {
    if (prevRenDaemonHome === undefined) {
      delete process.env.REN_DAEMON_HOME;
    } else {
      process.env.REN_DAEMON_HOME = prevRenDaemonHome;
    }
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it("snapshots overwritten scratch files into distinct content-hashed attachments across live imageView completions", async () => {
    const viewPath = path.join(worktreeDir, "DerivedData", "qa", "view.png");
    await fs.mkdir(path.dirname(viewPath), { recursive: true });

    const { session, internals } = createCodexSession(worktreeDir);
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    await fs.writeFile(viewPath, PNG_A);
    await internals.handleNotification("item/started", {
      item: {
        id: "exec-view-1",
        type: "ImageView",
        path: pathToFileURL(viewPath).href,
      },
    });
    await internals.handleNotification("item/completed", {
      item: {
        id: "exec-view-1",
        type: "ImageView",
        path: pathToFileURL(viewPath).href,
      },
    });

    await fs.writeFile(viewPath, PNG_B);
    await internals.handleNotification("item/completed", {
      item: {
        id: "exec-view-2",
        type: "ImageView",
        path: pathToFileURL(viewPath).href,
      },
    });

    await fs.unlink(viewPath);

    const expectedA = path.join(providerImagesRoot(renHome), `${sha256(PNG_A)}.png`);
    const expectedB = path.join(providerImagesRoot(renHome), `${sha256(PNG_B)}.png`);

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "tool_call",
          callId: "exec-view-1",
          name: "view_image",
          status: "completed",
          error: null,
          detail: {
            type: "read",
            filePath: "DerivedData/qa/view.png",
          },
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "assistant_message",
          messageId: "tool-image:exec-view-1:0",
          text: `\n\n![Image](${expectedFileUri(expectedA)})\n\n`,
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "tool_call",
          callId: "exec-view-2",
          name: "view_image",
          status: "completed",
          error: null,
          detail: {
            type: "read",
            filePath: "DerivedData/qa/view.png",
          },
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "assistant_message",
          messageId: "tool-image:exec-view-2:0",
          text: `\n\n![Image](${expectedFileUri(expectedB)})\n\n`,
        },
      },
    ]);

    expect(await fs.readFile(expectedA)).toEqual(PNG_A);
    expect(await fs.readFile(expectedB)).toEqual(PNG_B);
  });

  it("deduplicates duplicate item/completed notifications and identical image bytes", async () => {
    const viewPath = path.join(worktreeDir, "shot.png");
    await fs.writeFile(viewPath, PNG_A);

    const { session, internals } = createCodexSession(worktreeDir);
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    await internals.handleNotification("item/completed", {
      item: { id: "dup-1", type: "imageView", path: viewPath },
    });
    await internals.handleNotification("item/completed", {
      item: { id: "dup-1", type: "imageView", path: viewPath },
    });
    await internals.handleNotification("item/completed", {
      item: { id: "dup-2", type: "imageView", path: viewPath },
    });

    expect(events).toHaveLength(4);
    const attachmentFiles = await fs.readdir(providerImagesRoot(renHome));
    expect(attachmentFiles).toEqual([`${sha256(PNG_A)}.png`]);
  });

  it("replays history imageView items as paired read tool calls without writing snapshots to disk", async () => {
    const viewPath = path.join(worktreeDir, "replay shot.png");
    await fs.writeFile(viewPath, PNG_A);

    const { session, internals } = createCodexSession(worktreeDir);
    internals.client = {
      request: vi.fn(async () => ({
        thread: {
          turns: [
            {
              items: [
                {
                  type: "ImageView",
                  id: "hist-view-1",
                  path: pathToFileURL(viewPath).href,
                },
              ],
            },
          ],
        },
      })),
    };

    const replayed: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) {
      replayed.push(event);
    }
    expect(replayed).toEqual([
      {
        type: "timeline",
        provider: "codex",
        item: {
          type: "tool_call",
          callId: "hist-view-1",
          name: "view_image",
          status: "completed",
          error: null,
          detail: {
            type: "read",
            filePath: "replay shot.png",
          },
        },
        timestamp: undefined,
      },
      {
        type: "timeline",
        provider: "codex",
        item: {
          type: "assistant_message",
          messageId: "tool-image:hist-view-1:0",
          text: `\n\n![Image](${expectedFileUri(viewPath)})\n\n`,
        },
        timestamp: undefined,
      },
    ]);

    await expect(fs.stat(providerImagesRoot(renHome))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves standalone fallback for id-less imageView and leaves imageGeneration unpaired", async () => {
    const { session, internals } = createCodexSession(worktreeDir);
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    await internals.handleNotification("item/completed", {
      item: { type: "imageView", path: "/tmp/no-id.png" },
    });
    await internals.handleNotification("item/completed", {
      item: {
        id: "gen-1",
        type: "imageGeneration",
        status: "completed",
        savedPath: "/tmp/generated.png",
      },
    });

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "assistant_message",
          text: "\n\n![Image](file:///tmp/no-id.png)\n\n",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "test-turn",
        item: {
          type: "assistant_message",
          messageId: "tool-image:gen-1:0",
          text: "\n\n![Image](file:///tmp/generated.png)\n\n",
        },
      },
    ]);
  });

  it("sniffs raster extensions and rejects non-raster files, daemon secrets, and symlinked secrets", async () => {
    const jpgPath = path.join(worktreeDir, "a.bin");
    const gifPath = path.join(worktreeDir, "b.bin");
    const webpPath = path.join(worktreeDir, "c.bin");
    const textPath = path.join(worktreeDir, "note.png");
    const svgPath = path.join(worktreeDir, "vector.svg");
    const secretPath = path.join(renHome, "hosts.json");
    const secretLink = path.join(worktreeDir, "escape.png");
    const daemonPng = path.join(renHome, "internal.png");

    await fs.writeFile(jpgPath, JPEG_BYTES);
    await fs.writeFile(gifPath, GIF89_BYTES);
    await fs.writeFile(webpPath, WEBP_BYTES);
    await fs.writeFile(textPath, "not actually a png");
    await fs.writeFile(svgPath, "<svg><script>alert(1)</script></svg>");
    await fs.writeFile(secretPath, PNG_A);
    await fs.writeFile(daemonPng, PNG_B);
    await fs.symlink(secretPath, secretLink);

    expect(await snapshotLocalImageFile(jpgPath, { renHome })).toBe(
      path.join(providerImagesRoot(renHome), `${sha256(JPEG_BYTES)}.jpg`),
    );
    expect(await snapshotLocalImageFile(gifPath, { renHome })).toBe(
      path.join(providerImagesRoot(renHome), `${sha256(GIF89_BYTES)}.gif`),
    );
    expect(await snapshotLocalImageFile(webpPath, { renHome })).toBe(
      path.join(providerImagesRoot(renHome), `${sha256(WEBP_BYTES)}.webp`),
    );

    expect(await snapshotLocalImageFile(textPath, { renHome })).toBeNull();
    expect(await snapshotLocalImageFile(svgPath, { renHome })).toBeNull();
    expect(await snapshotLocalImageFile(secretPath, { renHome })).toBeNull();
    expect(await snapshotLocalImageFile(secretLink, { renHome })).toBeNull();
    expect(await snapshotLocalImageFile(daemonPng, { renHome })).toBeNull();
    expect(await snapshotLocalImageFile("https://example.com/a.png", { renHome })).toBeNull();
    expect(await snapshotLocalImageFile("relative.png", { renHome })).toBeNull();
    expect(await snapshotLocalImageFile("a.bin", { cwd: worktreeDir, renHome })).toBe(
      path.join(providerImagesRoot(renHome), `${sha256(JPEG_BYTES)}.jpg`),
    );
  });

  it("allows snapshotting images from a custom worktrees.root inside renHome while still blocking daemon secrets", async () => {
    const customWorktree = path.join(renHome, "custom-wt", "wt-custom");
    await fs.mkdir(customWorktree, { recursive: true });
    await fs.writeFile(
      path.join(renHome, "config.json"),
      JSON.stringify({ version: 1, worktrees: { root: "custom-wt" } }),
    );
    const shotPath = path.join(customWorktree, "view.png");
    const secretPath = path.join(renHome, "hosts.json");
    const otherDaemonPath = path.join(renHome, "other.png");
    await fs.writeFile(shotPath, PNG_A);
    await fs.writeFile(secretPath, PNG_B);
    await fs.writeFile(otherDaemonPath, PNG_B);

    expect(await snapshotLocalImageFile(shotPath, { cwd: customWorktree, renHome })).toBe(
      path.join(providerImagesRoot(renHome), `${sha256(PNG_A)}.png`),
    );
    expect(await snapshotLocalImageFile(secretPath, { cwd: customWorktree, renHome })).toBeNull();
    expect(
      await snapshotLocalImageFile(otherDaemonPath, { cwd: customWorktree, renHome }),
    ).toBeNull();
  });

  it("reuses an existing paseo-attachments file without duplicating it", async () => {
    const first = path.join(worktreeDir, "first.png");
    await fs.writeFile(first, PNG_A);
    const saved = await snapshotLocalImageFile(first, { renHome });
    expect(saved).toBe(path.join(providerImagesRoot(renHome), `${sha256(PNG_A)}.png`));
    expect(await snapshotLocalImageFile(saved!, { renHome })).toBe(saved);
  });

  it.skipIf(process.platform === "win32")(
    "refuses to write into a group/world-readable attachments directory",
    async () => {
      const first = path.join(worktreeDir, "first.png");
      await fs.writeFile(first, PNG_A);
      const insecureHome = path.join(rootDir, "insecure-home");
      const insecureDir = providerImagesRoot(insecureHome);
      await fs.mkdir(insecureDir, { recursive: true, mode: 0o755 });
      await fs.chmod(insecureDir, 0o755);
      expect(await snapshotLocalImageFile(first, { renHome: insecureHome })).toBeNull();
    },
  );

  it("ignores empty paths and skips non-imageView items in companion extraction", async () => {
    expect(
      mapCodexImageViewToolCall(
        { id: "v1", type: "imageView", path: path.join(worktreeDir, "shot.png") },
        { cwd: worktreeDir },
      ),
    ).toEqual({
      type: "tool_call",
      callId: "v1",
      name: "view_image",
      status: "completed",
      error: null,
      detail: {
        type: "read",
        filePath: "shot.png",
      },
    });
    expect(mapCodexImageViewToolCall({ id: "v2", type: "imageView", path: "   " })).toBeNull();
    expect(
      await codexImageViewImagesToTimeline(
        { id: "v1", type: "imageGeneration", path: path.join(worktreeDir, "shot.png") },
        { cwd: worktreeDir, snapshot: true, renHome },
      ),
    ).toEqual([]);
  });
});
