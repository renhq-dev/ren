import { describe, expect, it, vi } from "vitest";
import { recoverOnWake } from "../daemon/wakeRecovery";
import type { DaemonConnState } from "../daemon/daemon";
import { createWakeSource, IDLE_FOCUS_MS, NATIVE_WAKE_EVENT, onVisibilityChange } from "./wake";

function setup() {
  let at = 1_000_000;
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const win = new EventTarget();
  const source = createWakeSource(
    () => ({ document: doc as Document, window: win }),
    () => at,
  );
  const show = (state: DocumentVisibilityState) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  return {
    source,
    advance: (ms: number) => {
      at += ms;
    },
    hideFor: (ms: number) => {
      show("hidden");
      at += ms;
      show("visible");
    },
    emit: (type: string, props: object = {}) =>
      win.dispatchEvent(Object.assign(new Event(type), props)),
    emitNative: (reason?: "foreground" | "network") =>
      win.dispatchEvent(
        reason
          ? new CustomEvent(NATIVE_WAKE_EVENT, { detail: { reason } })
          : new Event(NATIVE_WAKE_EVENT),
      ),
  };
}

describe("wake source", () => {
  it("wakes on show, network return, and page restore, and once when a restore follows a show", () => {
    const t = setup();
    const handler = vi.fn();
    const stop = t.source(handler);
    t.hideFor(1_000);
    t.emit("pageshow", { persisted: true });
    expect(handler).toHaveBeenCalledTimes(1);
    t.emit("online");
    expect(handler).toHaveBeenCalledTimes(2);
    t.advance(5_000);
    t.emit("pageshow", { persisted: false });
    expect(handler).toHaveBeenCalledTimes(2);
    t.emit("pageshow", { persisted: true });
    expect(handler).toHaveBeenCalledTimes(3);
    stop();
    t.hideFor(60_000);
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it("wakes on focus only after the window sat idle, and not right after another wake", () => {
    const t = setup();
    const handler = vi.fn();
    t.source(handler);
    t.emit("focus");
    t.emit("blur");
    t.advance(IDLE_FOCUS_MS - 1);
    t.emit("focus");
    expect(handler).not.toHaveBeenCalled();
    t.emit("blur");
    t.advance(IDLE_FOCUS_MS);
    t.emit("focus");
    expect(handler).toHaveBeenCalledTimes(1);
    t.emit("blur");
    t.hideFor(IDLE_FOCUS_MS);
    t.emit("focus");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("handles ren-native-wake, coalesces foreground events with visibilitychange, and lets network changes fire immediately", () => {
    const t = setup();
    const handler = vi.fn();
    const stop = t.source(handler);

    t.emitNative("foreground");
    expect(handler).toHaveBeenCalledTimes(1);
    t.advance(200);
    t.hideFor(0);
    expect(handler).toHaveBeenCalledTimes(1);

    t.advance(1_000);
    t.hideFor(0);
    expect(handler).toHaveBeenCalledTimes(2);
    t.advance(200);
    t.emitNative();
    expect(handler).toHaveBeenCalledTimes(2);

    t.advance(100);
    t.emitNative("network");
    expect(handler).toHaveBeenCalledTimes(3);

    t.advance(1_000);
    t.emitNative();
    expect(handler).toHaveBeenCalledTimes(4);

    stop();
    t.advance(2_000);
    t.emitNative("network");
    expect(handler).toHaveBeenCalledTimes(4);
  });
});

describe("recoverOnWake", () => {
  it("verifies a live or reconnecting daemon connection and reopens a failed one idempotently", async () => {
    const t = setup();
    let connState: DaemonConnState = "connected";
    let finishConnect!: () => void;
    const daemon = {
      connState: () => connState,
      connect: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishConnect = resolve;
          }),
      ),
      verifyConnection: vi.fn(),
    };
    const stop = recoverOnWake({ onWake: t.source, daemon });
    t.hideFor(1_000);
    t.emit("online");
    connState = "reconnecting";
    t.emitNative("network");
    expect([daemon.verifyConnection.mock.calls.length, daemon.connect.mock.calls.length]).toEqual([
      3, 0,
    ]);
    connState = "error";
    t.hideFor(1_000);
    t.emitNative("network");
    expect([daemon.verifyConnection.mock.calls.length, daemon.connect.mock.calls.length]).toEqual([
      3, 1,
    ]);
    finishConnect();
    await Promise.resolve();
    await Promise.resolve();
    t.emitNative("network");
    expect(daemon.connect).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("onVisibilityChange", () => {
  it("reports hidden state changes and respects unsubscribe and AbortSignal", () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const seen: boolean[] = [];
    const controller = new AbortController();
    const stopA = onVisibilityChange((hidden) => seen.push(hidden), { document: doc as Document });
    onVisibilityChange((hidden) => seen.push(hidden), {
      document: doc as Document,
      signal: controller.signal,
    });

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual([true, true]);

    controller.abort();
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual([true, true, false]);

    stopA();
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual([true, true, false]);
  });
});
