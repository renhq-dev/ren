import type { HighlightWorkerRequest, Language } from "./highlightEngine";
import {
  decodeSpansToCodeLines,
  decodeSpansToPreviewLines,
  parseHighlightWorkerResponse,
  type CodeToken,
} from "./highlightSpans";

export type HighlightLineMode = "code" | "preview";

export interface HighlightWorkerPort {
  postMessage(message: HighlightWorkerRequest): void;
  addEventListener(type: "message", listener: (event: MessageEvent<unknown>) => void): void;
  addEventListener(type: "error" | "messageerror", listener: () => void): void;
  terminate(): void;
}

export interface HighlightJobCallbacks {
  readonly onLines: (lines: CodeToken[][] | null) => void;
  readonly onFallback: () => void;
}

interface PendingHighlightJob {
  readonly slotId: number;
  readonly language: Language;
  readonly code: string;
  readonly mode: HighlightLineMode;
  readonly onLines: (lines: CodeToken[][] | null) => void;
  readonly onFallback: () => void;
}

interface ActiveHighlightJob {
  readonly slotId: number;
  readonly language: Language;
  readonly code: string;
  readonly mode: HighlightLineMode;
  onLines: (lines: CodeToken[][] | null) => void;
  onFallback: () => void;
  readonly id: number;
  cancelled: boolean;
}

export interface HighlightWorkerClient {
  isAvailable(): boolean;
  schedule(
    slotId: number,
    language: Language,
    code: string,
    mode: HighlightLineMode,
    callbacks: HighlightJobCallbacks,
  ): boolean;
  cancel(slotId: number): void;
}

export function createHighlightWorkerClient(
  createWorker: () => HighlightWorkerPort | null,
  isSupported: () => boolean,
): HighlightWorkerClient {
  let worker: HighlightWorkerPort | null = null;
  let broken = false;
  let nextRequestId = 0;
  let inFlight: ActiveHighlightJob | null = null;
  const pendingBySlot = new Map<number, PendingHighlightJob>();

  function failWorker(skipSlotId?: number): void {
    broken = true;
    if (worker) {
      worker.terminate();
      worker = null;
    }
    const toFallback: HighlightJobCallbacks[] = [];
    if (inFlight && !inFlight.cancelled && inFlight.slotId !== skipSlotId) {
      toFallback.push(inFlight);
    }
    inFlight = null;
    for (const job of pendingBySlot.values()) {
      if (job.slotId !== skipSlotId) toFallback.push(job);
    }
    pendingBySlot.clear();
    for (const job of toFallback) job.onFallback();
  }

  function handleMessage(event: MessageEvent<unknown>): void {
    const response = parseHighlightWorkerResponse(event.data);
    if (!response || !inFlight || response.id !== inFlight.id) return;
    const job = inFlight;
    inFlight = null;
    if (!job.cancelled && !pendingBySlot.has(job.slotId)) {
      switch (response.kind) {
        case "spans": {
          const spans = new Uint32Array(response.buffer, 0, response.length);
          const decoded =
            job.mode === "code"
              ? decodeSpansToCodeLines(job.code, spans)
              : decodeSpansToPreviewLines(job.code, spans);
          job.onLines(decoded);
          break;
        }
        case "plain":
          job.onLines(null);
          break;
        case "error":
          job.onFallback();
          break;
      }
    }
    pump();
  }

  function ensureWorker(): HighlightWorkerPort | null {
    if (broken) return null;
    if (worker) return worker;
    let instance: HighlightWorkerPort | null;
    try {
      instance = createWorker();
    } catch {
      broken = true;
      return null;
    }
    if (!instance) {
      broken = true;
      return null;
    }
    instance.addEventListener("message", handleMessage);
    instance.addEventListener("error", () => failWorker());
    instance.addEventListener("messageerror", () => failWorker());
    worker = instance;
    return instance;
  }

  function pump(syncSlotId?: number): boolean {
    if (broken || inFlight || pendingBySlot.size === 0) return !broken;
    const first = pendingBySlot.entries().next();
    if (first.done) return true;
    const [slotId, next] = first.value;
    pendingBySlot.delete(slotId);
    const activeWorker = ensureWorker();
    if (!activeWorker) {
      failWorker(syncSlotId);
      return false;
    }
    const id = ++nextRequestId;
    inFlight = { ...next, id, cancelled: false };
    try {
      activeWorker.postMessage({ id, language: next.language, code: next.code });
    } catch {
      failWorker(syncSlotId);
      return false;
    }
    return true;
  }

  return {
    isAvailable: () => !broken && isSupported(),
    schedule(slotId, language, code, mode, callbacks) {
      if (broken || !isSupported()) return false;
      if (
        inFlight?.slotId === slotId &&
        !inFlight.cancelled &&
        inFlight.language === language &&
        inFlight.code === code &&
        inFlight.mode === mode
      ) {
        inFlight.onLines = callbacks.onLines;
        inFlight.onFallback = callbacks.onFallback;
        pendingBySlot.delete(slotId);
        return true;
      }
      if (inFlight?.slotId === slotId) inFlight.cancelled = true;
      if (!ensureWorker()) return false;
      pendingBySlot.set(slotId, { slotId, language, code, mode, ...callbacks });
      return pump(slotId);
    },
    cancel(slotId) {
      pendingBySlot.delete(slotId);
      if (inFlight?.slotId === slotId) inFlight.cancelled = true;
    },
  };
}

export function createDefaultHighlightWorkerPort(): HighlightWorkerPort | null {
  if (typeof Worker !== "function") return null;
  return new Worker(new URL("./highlightWorker.ts", import.meta.url), { type: "module" });
}
