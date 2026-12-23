import { describe, expect, it, vi } from "vitest";
import { recoverOnWake } from "../daemon/wakeRecovery";
import type { DaemonConnState } from "../daemon/daemon";
import { createWakeSource, IDLE_FOCUS_MS } from "./wake";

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
});

describe("recoverOnWake", () => {
  it("verifies a live daemon connection and reopens a failed one", () => {
    const t = setup();
    let connState: DaemonConnState = "connected";
    const daemon = {
      connState: () => connState,
      connect: vi.fn(async () => {}),
      verifyConnection: vi.fn(),
    };
    const stop = recoverOnWake({ onWake: t.source, daemon });
    t.hideFor(1_000);
    t.emit("online");
    expect([daemon.verifyConnection.mock.calls.length, daemon.connect.mock.calls.length]).toEqual([
      2, 0,
    ]);
    connState = "error";
    t.hideFor(1_000);
    expect([daemon.verifyConnection.mock.calls.length, daemon.connect.mock.calls.length]).toEqual([
      2, 1,
    ]);
    stop();
  });
});
