import { exceedsHighlightBudget } from "./highlightBudget";
import type { Language } from "./highlightEngine";
import type {
  HighlightJobCallbacks,
  HighlightLineMode,
  HighlightWorkerClient,
  HighlightWorkerPort,
} from "./highlightWorkerClient";

export const WORKER_HIGHLIGHT_MIN_CHARS = 20_000;

let nextWorkerSlotId = 0;
let workerSeq = 0;
let workerModuleBroken = false;
let workerClientLoaded: HighlightWorkerClient | null = null;
let workerClientPromise: Promise<HighlightWorkerClient> | null = null;
const pendingSlotSeq = new Map<number, number>();

export function canUseHighlightWorker(): boolean {
  if (workerModuleBroken || typeof Worker !== "function") return false;
  return workerClientLoaded ? workerClientLoaded.isAvailable() : true;
}

export function shouldUseHighlightWorker(code: string): boolean {
  return (
    code.length >= WORKER_HIGHLIGHT_MIN_CHARS &&
    !exceedsHighlightBudget(code) &&
    canUseHighlightWorker()
  );
}

export function allocateHighlightSlot(): number {
  return ++nextWorkerSlotId;
}

export function cancelHighlightJob(slotId: number): void {
  pendingSlotSeq.delete(slotId);
  workerClientLoaded?.cancel(slotId);
}

export function scheduleHighlightJob(
  slotId: number,
  language: Language,
  code: string,
  mode: HighlightLineMode,
  callbacks: HighlightJobCallbacks,
): boolean {
  if (!canUseHighlightWorker()) return false;
  if (workerClientLoaded) {
    pendingSlotSeq.delete(slotId);
    return workerClientLoaded.schedule(slotId, language, code, mode, callbacks);
  }
  const seq = ++workerSeq;
  pendingSlotSeq.set(slotId, seq);
  workerClientPromise ??= import("./highlightWorkerClient").then((mod) => {
    const createPort: () => HighlightWorkerPort | null = mod.createDefaultHighlightWorkerPort;
    const client = mod.createHighlightWorkerClient(createPort, () => typeof Worker === "function");
    workerClientLoaded = client;
    return client;
  });
  void workerClientPromise.then(
    (client) => {
      if (pendingSlotSeq.get(slotId) !== seq) return;
      pendingSlotSeq.delete(slotId);
      if (!client.schedule(slotId, language, code, mode, callbacks)) {
        callbacks.onFallback();
      }
    },
    () => {
      workerModuleBroken = true;
      workerClientPromise = null;
      if (pendingSlotSeq.get(slotId) !== seq) return;
      pendingSlotSeq.delete(slotId);
      callbacks.onFallback();
    },
  );
  return true;
}
