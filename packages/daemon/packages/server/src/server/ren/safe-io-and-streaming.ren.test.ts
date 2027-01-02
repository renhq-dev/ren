import { EventEmitter } from "node:events";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PositionalFileHandle } from "@ren/plugin/internal/file-io";
import { readHandleBounded } from "../../git-metadata/internal/safe-file-read.js";
import { PiChildSessionFollower } from "../agent/providers/pi/extensions/child-session.js";
import { edxethPiSubagents } from "../agent/providers/pi/extensions/edxeth-pi-subagents/index.js";
import { createPiExtensionHost } from "../agent/providers/pi/extensions/index.js";
import { PluginOutputCapture } from "../plugins/runtime.js";
import { tailFileHandle } from "../session/daemon/diagnostics.js";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function createShortReadMockHandle(
  source: Buffer,
  stepPattern: readonly number[] = [1, 3, 2, 7, 5, 4, 6],
): PositionalFileHandle & { stat(): Promise<{ size: number }>; calls: number } {
  let stepIndex = 0;
  const handle = {
    calls: 0,
    async stat() {
      return { size: source.length };
    },
    async read(buffer: Buffer, offset: number, length: number, position: number | null) {
      handle.calls += 1;
      const start = position ?? 0;
      if (start >= source.length || length <= 0) {
        return { bytesRead: 0 };
      }
      const cap = stepPattern[stepIndex % stepPattern.length] ?? 1;
      stepIndex += 1;
      const count = Math.min(length, cap, source.length - start);
      source.copy(buffer, offset, start, start + count);
      return { bytesRead: count };
    },
  };
  return handle;
}

describe("short-read safe daemon helpers", () => {
  it("readHandleBounded loops until EOF on 1-7 byte short reads and enforces maxBytes", async () => {
    const payload = Buffer.from(
      "ref: refs/heads/main\n".repeat(12) + "end-marker-0123456789",
      "utf8",
    );
    const handle = createShortReadMockHandle(payload);

    const outcome = await readHandleBounded(handle, payload.length, 4096);
    expect(outcome).toEqual({ kind: "ok", buffer: payload });
    expect(handle.calls).toBeGreaterThan(30);

    const tooLargeHandle = createShortReadMockHandle(payload);
    const tooLarge = await readHandleBounded(tooLargeHandle, payload.length, payload.length - 1);
    expect(tooLarge).toEqual({ kind: "too_large" });
  });

  it("tailFileHandle reassembles tail lines across 1-7 byte short reads without trailing zeros", async () => {
    const content = [
      "line-1-old",
      "line-2-old",
      "line-3-kept",
      "line-4-kept",
      "line-5-final",
      "",
    ].join("\n");
    const buffer = Buffer.from(content, "utf8");
    const handle = createShortReadMockHandle(buffer);

    const tail = await tailFileHandle(handle, 3, 4096);
    expect(tail).toBe(["  line-3-kept", "  line-4-kept", "  line-5-final"].join("\n"));
    expect(tail).not.toContain("\0");
    expect(handle.calls).toBeGreaterThan(10);

    const smallWindowHandle = createShortReadMockHandle(buffer);
    const slicedTail = await tailFileHandle(smallWindowHandle, 2, 26);
    expect(slicedTail).toBe(["  line-4-kept", "  line-5-final"].join("\n"));
  });
});

describe("PluginOutputCapture O(N) buffering", () => {
  it("accumulates many small chunks and concats once on newline without quadratic copies", () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { stdout, stderr });
    const emitted: Array<{ stream: "stdout" | "stderr"; message: string }> = [];

    const capture = new PluginOutputCapture(child, (stream, message) => {
      emitted.push({ stream, message });
    });
    expect(capture).toBeInstanceOf(PluginOutputCapture);

    const concatSpy = vi.spyOn(Buffer, "concat");
    const payload = "chunk-".repeat(250);
    for (let i = 0; i < payload.length; i += 3) {
      stdout.emit("data", Buffer.from(payload.slice(i, i + 3), "utf8"));
    }
    expect(emitted).toEqual([]);
    expect(concatSpy).not.toHaveBeenCalled();

    stdout.emit("data", Buffer.from("\r\nsecond-line", "utf8"));
    stderr.emit("data", Buffer.from("err-tail", "utf8"));
    expect(emitted).toEqual([{ stream: "stdout", message: payload }]);
    expect(concatSpy).toHaveBeenCalledTimes(1);

    child.emit("close");
    expect(emitted).toEqual([
      { stream: "stdout", message: payload },
      { stream: "stdout", message: "second-line" },
      { stream: "stderr", message: "err-tail" },
    ]);
  });

  it("bounds overflowed lines and preserves trailing bytes on close", () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { stdout, stderr });
    const emitted: Array<{ stream: "stdout" | "stderr"; message: string }> = [];

    const capture = new PluginOutputCapture(child, (stream, message) => {
      emitted.push({ stream, message });
    });
    expect(capture).toBeInstanceOf(PluginOutputCapture);

    const huge = Buffer.alloc(40_000, 0x61);
    stdout.emit("data", huge);
    stdout.emit("data", Buffer.from("ignored-tail\r\n", "utf8"));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.message.length).toBe(16 * 1024);
  });
});

describe("PiChildSessionFollower incremental tailing", () => {
  it("tails partial lines across polls and honors maxBytes", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ren-pi-child-follower-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "child.jsonl");
    const row1 = JSON.stringify({
      type: "model_change",
      provider: "openai",
      modelId: "gpt-5",
      timestamp: "2026-01-01T00:00:00Z",
    });
    const row2 = JSON.stringify({
      type: "message",
      timestamp: "2026-01-01T00:00:01Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "done" }],
      },
    });
    await writeFile(filePath, `${row1}\n${row2.slice(0, 20)}`, "utf8");

    const follower = new PiChildSessionFollower("child-1", filePath);
    const first = await follower.readNew();
    expect(first).toEqual([
      {
        type: "upsert",
        id: "child-1",
        model: "openai/gpt-5",
        timestamp: "2026-01-01T00:00:00Z",
      },
    ]);

    expect(await follower.readNew()).toEqual([]);

    await appendFile(filePath, `${row2.slice(20)}\n`, "utf8");
    const second = await follower.readNew();
    expect(second).toHaveLength(1);
    expect(second[0]?.type).toBe("timeline");
  });

  it("isolates malformed rows in one child so valid sibling timelines survive PiExtensionHost replay", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ren-pi-child-batch-"));
    tempDirs.push(dir);
    const validFile = path.join(dir, "valid.jsonl");
    const malformedFile = path.join(dir, "malformed.jsonl");

    await writeFile(
      validFile,
      `${JSON.stringify({
        type: "message",
        timestamp: "2026-01-01T00:00:01Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "valid sibling reply" }],
        },
      })}\n`,
      "utf8",
    );
    await writeFile(
      malformedFile,
      [
        JSON.stringify({
          type: "message",
          timestamp: "2026-01-01T00:00:02Z",
          message: { role: "assistant" },
        }),
        JSON.stringify({
          type: "message",
          timestamp: "2026-01-01T00:00:03Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "recovered row" }],
          },
        }),
        "",
      ].join("\n"),
      "utf8",
    );

    const host = createPiExtensionHost(undefined, [edxethPiSubagents]);
    const mapped = host.mapToolCall({
      callId: "batch-1",
      toolName: "subagent",
      args: {},
      status: "completed",
      result: {
        details: {
          status: "batch",
          children: [
            { id: "run-good", name: "good-child", status: "completed", sessionFile: validFile },
            { id: "run-bad", name: "bad-child", status: "completed", sessionFile: malformedFile },
          ],
        },
      },
    });

    expect(mapped).toBeDefined();
    const hydrated = await mapped?.hydration;
    const timelineEvents = (hydrated ?? []).filter(
      (event) => event.type === "provider_subagent" && event.event.type === "timeline",
    );
    expect(timelineEvents).toHaveLength(2);
    expect(
      timelineEvents.map((event) =>
        event.type === "provider_subagent" &&
        event.event.type === "timeline" &&
        event.event.item.type === "assistant_message"
          ? event.event.item.text
          : null,
      ),
    ).toEqual(["valid sibling reply", "recovered row"]);
  });
});
