import { describe, expect, it, vi } from "vitest";
import { createWakeSource, NATIVE_WAKE_EVENT } from "../platform/wake";
import type { DaemonConnState } from "./daemon";
import { recoverOnWake } from "./wakeRecovery";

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
