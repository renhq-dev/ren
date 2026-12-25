import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const LAUNCH_TIMEOUT_MS = 15_000;
const EXPORT_TIMEOUT_MS = 30_000;

const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
];

export async function findChrome(candidates = CHROME_CANDIDATES): Promise<string | null> {
  const override = process.env.REN_VISUALS_CHROME?.trim();
  for (const candidate of override ? [override] : candidates) {
    try {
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

class Cdp {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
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
    socket.addEventListener("close", () => {
      for (const waiter of this.pending.values())
        waiter.reject(new Error("Chrome closed the connection"));
      this.pending.clear();
    });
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
    child.stderr?.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffered);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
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

function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(new Error("PNG export was canceled"));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("PNG export timed out")), ms);
      onAbort = () => reject(new Error("PNG export was canceled"));
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
  ]).finally(() => {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  });
}

const SETTLE = `(async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const doc = document.documentElement;
  const body = document.body;
  return Math.ceil(Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0));
})()`;

async function capture(cdp: Cdp, html: string): Promise<{ data: string; height: number }> {
  const { targetId } = (await cdp.send("Target.createTarget", { url: "about:blank" })) as {
    targetId: string;
  };
  const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as {
    sessionId: string;
  };
  const metrics = (height: number) =>
    cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width: CANVAS_WIDTH, height, deviceScaleFactor: SCALE, mobile: false },
      sessionId,
    );
  const measure = async () => {
    const { result } = (await cdp.send(
      "Runtime.evaluate",
      { expression: SETTLE, awaitPromise: true, returnByValue: true },
      sessionId,
    )) as { result: { value?: number } };
    return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Number(result.value) || MIN_HEIGHT));
  };
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send(
    "Emulation.setEmulatedMedia",
    { features: [{ name: "prefers-color-scheme", value: "dark" }] },
    sessionId,
  );
  await metrics(1);
  const { frameTree } = (await cdp.send("Page.getFrameTree", {}, sessionId)) as {
    frameTree: { frame: { id: string } };
  };
  await cdp.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html }, sessionId);
  let height = await measure();
  await metrics(height);
  const settled = await measure();
  if (settled !== height) {
    height = settled;
    await metrics(height);
    await measure();
  }
  const { data } = (await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId)) as {
    data: string;
  };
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
  let cdp: Cdp | null = null;
  const pngPath = htmlPath.replace(/\.html?$/i, "") + ".png";
  const tmp = `${pngPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const { data, height } = await withTimeout(
      (async () => {
        cdp = await Cdp.open(await waitForEndpoint(child));
        return capture(cdp, html);
      })(),
      EXPORT_TIMEOUT_MS,
      signal,
    );
    await writeFile(tmp, Buffer.from(data, "base64"));
    await rename(tmp, pngPath);
    return { path: pngPath, width: CANVAS_WIDTH * SCALE, height: height * SCALE };
  } finally {
    (cdp as Cdp | null)?.close();
    child.kill("SIGKILL");
    await rm(tmp, { force: true });
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
};
