import { wakeMessageId, type EndReason, type WakeEvent } from "@ren/protocol/ren/pr-watch";
import { formatWake } from "./message.js";
import { prUrl, samePr } from "./pr-ref.js";
import type { WakeRecord, Watch } from "./types.js";

const MAX_BACKOFF_MS = 10 * 60_000;
const SEND_RETRIES = 5;

export interface WakeDeliveryDeps {
  send(agentId: string, text: string, messageId: string): Promise<void>;
  now: () => number;
  batchMs: number;
  log: (message: string, error?: unknown) => void;
  isDisposed: () => boolean;
  hasWatch: (watch: Watch) => boolean;
  onFinish: (watch: Watch, reason: EndReason, detail: string | null) => void;
  save: () => Promise<void>;
  notify: () => void;
}

export function isWatchCancelled(watch: Watch): boolean {
  return (
    watch.endReason === "stopped" ||
    watch.endReason === "archived" ||
    watch.endReason === "replaced"
  );
}

export function createWakeDelivery(deps: WakeDeliveryDeps) {
  const batchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const clearBatch = (watch: Watch) => {
    const timer = batchTimers.get(watch.id);
    if (timer) clearTimeout(timer);
    batchTimers.delete(watch.id);
  };

  const cancelRetries = (watch: Watch) => {
    for (const wake of watch.wakes) {
      const timer = retryTimers.get(wake.messageId);
      if (timer) clearTimeout(timer);
      retryTimers.delete(wake.messageId);
    }
  };

  const deliverable = (watch: Watch, wake: WakeRecord) =>
    !deps.isDisposed() &&
    deps.hasWatch(watch) &&
    watch.wakes.includes(wake) &&
    wake.events.length > 0 &&
    (!isWatchCancelled(watch) || wake.ending === "replaced");

  const sendWake = async (watch: Watch, wake: WakeRecord, attempt = 0): Promise<void> => {
    if (!deliverable(watch, wake)) return;
    const text = formatWake(watch.id, wake.events, wake.ending);
    try {
      await deps.send(watch.agentId, text, wake.messageId);
      wake.sent = true;
      await deps.save();
    } catch (error) {
      if (deps.isDisposed()) return;
      deps.log(`Couldn't wake thread ${watch.agentId} for ${wake.messageId}`, error);
      if (attempt + 1 >= SEND_RETRIES || !deliverable(watch, wake)) return;
      const timer = setTimeout(
        () => {
          retryTimers.delete(wake.messageId);
          void sendWake(watch, wake, attempt + 1);
        },
        Math.min(MAX_BACKOFF_MS, 15_000 * 2 ** attempt),
      );
      retryTimers.set(wake.messageId, timer);
    }
  };

  const flush = async (watch: Watch) => {
    clearBatch(watch);
    const pending = watch.pending;
    if (!pending) return;
    watch.pending = null;
    if (pending.ending) deps.onFinish(watch, pending.ending, watch.endDetail);
    if (pending.events.length === 0) {
      await deps.save();
      deps.notify();
      return;
    }
    watch.seq += 1;
    const wake: WakeRecord = {
      seq: watch.seq,
      messageId: wakeMessageId(watch.id, watch.seq),
      at: new Date(deps.now()).toISOString(),
      events: pending.events,
      ending: pending.ending,
      sent: false,
    };
    watch.wakes.push(wake);
    await deps.save();
    deps.notify();
    await sendWake(watch, wake);
  };

  const queue = (
    watch: Watch,
    events: WakeEvent[],
    ending: EndReason | null,
    detail: string | null = null,
  ) => {
    if (deps.isDisposed() || watch.status !== "active" || (events.length === 0 && !ending)) return;
    if (!watch.pending) watch.pending = { events: [], firstAt: deps.now(), ending: null };
    watch.pending.events.push(...events);
    if (ending) {
      watch.pending.ending = ending;
      if (detail) watch.endDetail = detail;
      void flush(watch);
      return;
    }
    if (!batchTimers.has(watch.id)) {
      const delay = Math.max(0, watch.pending.firstAt + deps.batchMs - deps.now());
      batchTimers.set(
        watch.id,
        setTimeout(() => void flush(watch), delay),
      );
    }
  };

  const restore = (watches: readonly Watch[]) => {
    for (const watch of watches) {
      for (const wake of watch.wakes) if (!wake.sent) void sendWake(watch, wake);
      if (watch.status !== "active" || !watch.pending) continue;
      const delay = Math.max(0, watch.pending.firstAt + deps.batchMs - deps.now());
      batchTimers.set(
        watch.id,
        setTimeout(() => void flush(watch), delay),
      );
    }
  };

  const prunePrs = (watch: Watch, urls: readonly string[]) => {
    const keepEvent = (event: WakeEvent) => !urls.some((entry) => samePr(entry, prUrl(event)));
    if (watch.pending) {
      watch.pending.events = watch.pending.events.filter(keepEvent);
      if (watch.pending.events.length === 0 && !watch.pending.ending) {
        watch.pending = null;
        clearBatch(watch);
      }
    }
    const keptWakes: WakeRecord[] = [];
    for (const wake of watch.wakes) {
      if (wake.sent) {
        keptWakes.push(wake);
        continue;
      }
      wake.events = wake.events.filter(keepEvent);
      if (wake.events.length > 0) {
        keptWakes.push(wake);
      } else {
        const timer = retryTimers.get(wake.messageId);
        if (timer) clearTimeout(timer);
        retryTimers.delete(wake.messageId);
      }
    }
    watch.wakes.splice(0, watch.wakes.length, ...keptWakes);
  };

  const dropUnsentWakes = (watch: Watch): boolean => {
    if (watch.wakes.every((wake) => wake.sent)) return false;
    cancelRetries(watch);
    watch.wakes.splice(0, watch.wakes.length, ...watch.wakes.filter((wake) => wake.sent));
    return true;
  };

  const dispose = () => {
    for (const timer of batchTimers.values()) clearTimeout(timer);
    batchTimers.clear();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
  };

  return {
    clearBatch,
    cancelRetries,
    flush,
    queue,
    restore,
    prunePrs,
    dropUnsentWakes,
    dispose,
  };
}
