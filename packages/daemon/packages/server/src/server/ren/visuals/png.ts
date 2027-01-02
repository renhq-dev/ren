import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { asRecord } from "@ren/protocol/ren/records";
import { withTimeout } from "../../../utils/promise-timeout.js";
import { writePrivateAtomic } from "../json-file.js";
import { CANVAS_WIDTH } from "./html.js";

interface PngResult {
  path: string;
  width: number;
  height: number;
}

export type PngExporter = (htmlPath: string, signal?: AbortSignal) => Promise<PngResult>;

const SCALE = 2;
const MIN_HEIGHT = 80;
const MAX_HEIGHT = 4000;
const MAX_CDP_MESSAGE_CHARS = 64 * 1024 * 1024;
const LAUNCH_TIMEOUT_MS = 15_000;
const EXPORT_TIMEOUT_MS = 30_000;

const MACOS_CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
];

const PATH_CHROME_BINARIES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "brave-browser",
];

export function pathChromeCandidates(pathEnv = process.env.PATH): string[] {
  if (!pathEnv) return [];
  const dirs = [...new Set(pathEnv.split(delimiter).filter(Boolean))];
  return PATH_CHROME_BINARIES.flatMap((binary) => dirs.map((dir) => join(dir, binary)));
}

export async function findChrome(
  candidates?: readonly string[],
  pathEnv = process.env.PATH,
): Promise<string | null> {
  const override = process.env.REN_VISUALS_CHROME?.trim();
  const list = override
    ? [override]
    : (candidates ?? [...MACOS_CHROME_CANDIDATES, ...pathChromeCandidates(pathEnv)]);
  for (const candidate of list) {
    try {
      const info = await stat(candidate);
      if (!info.isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
};

class Cdp {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      if (event.data.length > MAX_CDP_MESSAGE_CHARS) {
        this.rejectPending(new Error("Chrome CDP response too large"));
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      const message = asRecord(parsed);
      if (!message || typeof message.id !== "number") return;
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      const error = asRecord(message.error);
      if (error) {
        waiter.reject(
          new Error(typeof error.message === "string" ? error.message : "Chrome CDP error"),
        );
      } else {
        waiter.resolve(asRecord(message.result) ?? {});
      }
    });
    socket.addEventListener("close", () =>
      this.rejectPending(new Error("Chrome closed the connection")),
    );
  }

  private rejectPending(error: Error): void {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }

  static open(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Cdp(socket)), { once: true });
      socket.addEventListener("error", () => reject(new Error("Couldn't connect to Chrome")), {
        once: true,
      });
    });
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  close(): void {
    this.socket.close();
  }
}

function waitForEndpoint(child: ReturnType<typeof spawn>): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffered = "";
    const timer = setTimeout(
      () => reject(new Error("Chrome didn't start in time")),
      LAUNCH_TIMEOUT_MS,
    );
    const onData = (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      const match = /DevTools listening on (ws:\/\/\S+)\s/.exec(buffered);
      const endpoint = match?.[1];
      if (endpoint) {
        clearTimeout(timer);
        child.stderr?.off("data", onData);
        resolve(endpoint);
      }
      buffered = buffered.slice(-4096);
    };
    child.stderr?.on("data", onData);
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("Chrome exited before it was ready"));
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function runWithBudget<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    void promise.catch(() => undefined);
    throw new Error("PNG export was canceled");
  }
  const timed = withTimeout(promise, ms, "PNG export timed out");
  if (!signal) return timed;
  void timed.catch(() => undefined);
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      timed,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error("PNG export was canceled"));
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") throw new Error(`Chrome CDP response missing ${key}`);
  return value;
}

const SETTLE = `(async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const doc = document.documentElement;
  const body = document.body;
  return Math.ceil(Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0));
})()`;

async function capture(cdp: Cdp, html: string): Promise<{ data: string; height: number }> {
  const targetId = requireString(
    await cdp.send("Target.createTarget", { url: "about:blank" }),
    "targetId",
  );
  const sessionId = requireString(
    await cdp.send("Target.attachToTarget", { targetId, flatten: true }),
    "sessionId",
  );
  const metrics = (height: number) =>
    cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width: CANVAS_WIDTH, height, deviceScaleFactor: SCALE, mobile: false },
      sessionId,
    );
  const measure = async () => {
    const evaluated = await cdp.send(
      "Runtime.evaluate",
      { expression: SETTLE, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    const value = asRecord(evaluated.result)?.value;
    return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Number(value) || MIN_HEIGHT));
  };
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send(
    "Emulation.setEmulatedMedia",
    { features: [{ name: "prefers-color-scheme", value: "dark" }] },
    sessionId,
  );
  await metrics(1);
  const tree = await cdp.send("Page.getFrameTree", {}, sessionId);
  const frameId = requireString(asRecord(asRecord(tree.frameTree)?.frame) ?? {}, "id");
  await cdp.send("Page.setDocumentContent", { frameId, html }, sessionId);
  let height = await measure();
  await metrics(height);
  const settled = await measure();
  if (settled !== height) {
    height = settled;
    await metrics(height);
    await measure();
  }
  const data = requireString(
    await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId),
    "data",
  );
  return { data, height };
}

export const exportPng: PngExporter = async (htmlPath, signal) => {
  if (typeof WebSocket === "undefined")
    throw new Error("PNG export needs a Node.js runtime with WebSocket");
  const chrome = await findChrome();
  if (!chrome) throw new Error("PNG export needs Chrome; set REN_VISUALS_CHROME to its executable");
  const html = await readFile(htmlPath, "utf8");
  const profile = await mkdtemp(join(tmpdir(), "ren-visuals-chrome-"));
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--hide-scrollbars",
      "--mute-audio",
      "--proxy-server=127.0.0.1:9",
      "--proxy-bypass-list=<-loopback>",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const active: { cdp: Cdp | null } = { cdp: null };
  const pngPath = htmlPath.replace(/\.html?$/i, "") + ".png";
  try {
    const { data, height } = await runWithBudget(
      (async () => {
        active.cdp = await Cdp.open(await waitForEndpoint(child));
        return capture(active.cdp, html);
      })(),
      EXPORT_TIMEOUT_MS,
      signal,
    );
    const png = Buffer.from(data, "base64");
    if (
      png.length < 45 ||
      png.toString("latin1", 0, 16) !== "\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR" ||
      png.readUInt32BE(16) !== CANVAS_WIDTH * SCALE ||
      png.readUInt32BE(20) !== height * SCALE ||
      png.toString("latin1", png.length - 12) !== "\x00\x00\x00\x00IEND\xae\x42\x60\x82" ||
      png.toString("base64") !== data
    )
      throw new Error("Chrome returned an invalid PNG screenshot");
    await writePrivateAtomic(pngPath, png);
    return { path: pngPath, width: CANVAS_WIDTH * SCALE, height: height * SCALE };
  } finally {
    active.cdp?.close();
    child.kill("SIGKILL");
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
};
