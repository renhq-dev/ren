import { EventEmitter } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { seededPick, tempDir } from "../test-utils/testkit.js";
import { exportPng } from "./png.js";

const endpoint = "ws://127.0.0.1:1234/devtools/browser/abc";
const png =
  "iVBORw0KGgoAAAANSUhEUgAABQAAAACgAQAAAAB7u/wTAAAAL0lEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPBqZKAAAUIXTboAAAAASUVORK5CYII=";
const launch = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn: launch }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  launch.mockReset();
});

async function chrome(chunks: string[], noise: string[], data: unknown = png) {
  const dir = await tempDir();
  const html = join(dir, "image.html");
  await writeFile(html, "<p>test</p>");
  vi.stubEnv("REN_VISUALS_CHROME", process.execPath);
  const stderr = new EventEmitter();
  const kill = vi.fn();
  launch.mockImplementation(() => {
    queueMicrotask(() => {
      for (const chunk of chunks) stderr.emit("data", Buffer.from(chunk));
    });
    return Object.assign(new EventEmitter(), { stderr, kill });
  });
  const opened: string[] = [];
  class Socket extends EventTarget {
    constructor(url: string) {
      super();
      opened.push(url);
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send(raw: string) {
      const { id, method } = JSON.parse(raw);
      const reply = (value: string) =>
        this.dispatchEvent(new MessageEvent("message", { data: value }));
      if (id === 1) for (const value of noise) reply(value);
      const result: Record<string, unknown> = {
        "Target.createTarget": { targetId: "t" },
        "Target.attachToTarget": { sessionId: "s" },
        "Page.getFrameTree": { frameTree: { frame: { id: "f" } } },
        "Runtime.evaluate": { result: { value: 80 } },
        "Page.captureScreenshot": { data },
      };
      reply(JSON.stringify({ id, result: result[method] ?? {} }));
      reply(JSON.stringify({ id, error: { message: "duplicate" } }));
    }
    close() {
      this.dispatchEvent(new Event("close"));
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  return { opened, kill, html, out: join(dir, "image.png") };
}

const line = "DevTools listening on " + endpoint + "\n";
it.each([0xab3, 0x501f, 0x2719])(
  "handles fragmented diagnostics and unrelated CDP messages, seed %i",
  async (seed) => {
    const pick = seededPick(seed);
    const chunks = ["log".repeat(65536) + "\n"];
    for (let i = 0; i < line.length;) {
      const size = pick([1, 3, 4, 9]);
      chunks.push(line.slice(i, i + size));
      i += size;
    }
    const noise = Array.from({ length: 12 }, () =>
      pick([
        "{",
        "null",
        "[]",
        "1",
        "\ud800",
        '{"id":1,',
        '{"id":9999}',
        '{"id":"1"}',
        '{"method":"event"}',
      ]),
    );
    const { html, opened, out, kill } = await chrome(chunks, noise);
    expect(await exportPng(html)).toEqual({ path: out, width: 1280, height: 160 });
    expect(opened).toEqual([endpoint]);
    expect((await readFile(out)).toString("base64")).toBe(png);
    expect(kill).toHaveBeenCalledOnce();
  },
);

it("waits for the full Chrome URL before opening the socket", async () => {
  const { html, opened } = await chrome(
    ["DevTools listening on ws://1", line.slice(line.indexOf("27."))],
    [],
  );
  await exportPng(html);
  expect(opened).toEqual([endpoint]);
});

it.each([
  ["invalid alphabet", png + "!"],
  ["invalid signature", "AAAA" + png.slice(4)],
  ["truncated PNG", png.slice(0, 44)],
  ["wrong header", png.slice(0, 16) + "AAAA" + png.slice(20)],
  ["wrong dimensions", png.slice(0, 24) + "AAAA" + png.slice(28)],
  ["missing data", null],
] as const)("preserves an existing export for %s", async (_, data) => {
  const { html, out, kill } = await chrome([line], [], data);
  await writeFile(out, "previous");
  await expect(exportPng(html)).rejects.toThrow(/Chrome/);
  expect(await readFile(out, "utf8")).toBe("previous");
  expect(kill).toHaveBeenCalledOnce();
});

it("allows a CDP envelope large enough for a full-height RGB screenshot", async () => {
  const encodedSize = (1280 * 8000 * 3 * 4) / 3;
  const { html } = await chrome([line], [" ".repeat(encodedSize) + "{}"]);
  await expect(exportPng(html)).resolves.toMatchObject({ width: 1280, height: 160 });
});

it("rejects oversized CDP messages without waiting for the export deadline", async () => {
  const { html } = await chrome([line], ["x".repeat(64 * 1024 * 1024 + 1)]);
  await expect(exportPng(html)).rejects.toThrow(/too large/);
});
