import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { createFirstRunBootGate } from "./firstRunBoot";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
});

function deferred() {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createFirstRunBootGate", () => {
  it("holds boot while HostSetupCard is shown until it mounts", async () => {
    const hostPreload = deferred();
    const ctx = createRoot((stop) => {
      dispose = stop;
      const [active, setActive] = createSignal(true);
      const [showHostSetup, setShowHostSetup] = createSignal(false);
      const [hostSetupMounted, setHostSetupMounted] = createSignal(false);
      const gate = createFirstRunBootGate({
        active,
        showHostSetup,
        harnessBlocked: () => false,
        hostSetupMounted,
        harnessSetupMounted: () => false,
        preloadHostSetup: () => hostPreload.promise,
        preloadHarnessSetup: () => Promise.resolve(),
      });
      return { gate, setActive, setShowHostSetup, setHostSetupMounted };
    });
    flush();

    expect(ctx.gate.ready()).toBe(true);

    ctx.setShowHostSetup(true);
    flush();
    expect(ctx.gate.ready()).toBe(false);

    ctx.setHostSetupMounted(true);
    flush();
    expect(ctx.gate.ready()).toBe(true);

    ctx.setHostSetupMounted(false);
    ctx.setActive(false);
    flush();
    expect(ctx.gate.ready()).toBe(true);

    hostPreload.resolve();
    await Promise.resolve();
  });

  it("holds boot for HarnessSetup when blocked and releases if chunk preload rejects", async () => {
    const harnessPreload = deferred();
    const ctx = createRoot((stop) => {
      dispose = stop;
      const [mounted, setMounted] = createSignal(false);
      const gate = createFirstRunBootGate({
        active: () => true,
        showHostSetup: () => false,
        harnessBlocked: () => true,
        hostSetupMounted: () => false,
        harnessSetupMounted: mounted,
        preloadHostSetup: () => Promise.resolve(),
        preloadHarnessSetup: () => harnessPreload.promise,
      });
      return { gate, setMounted };
    });
    flush();

    expect(ctx.gate.ready()).toBe(false);

    harnessPreload.reject(new Error("chunk failed"));
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(ctx.gate.ready()).toBe(true);
  });
});
