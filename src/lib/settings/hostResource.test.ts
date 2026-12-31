import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { bindHostResource, bindVanishedDetailFallback } from "./hostResource";

describe("bindHostResource", () => {
  it("invokes sync and async resources and releases cleanups on disconnect or late resolution", async () => {
    const events: string[] = [];
    let resolveLate: ((cleanup: () => void) => void) | undefined;

    const { setTarget, dispose } = createRoot((stop) => {
      const [target, setTarget] = createSignal<string | null>(null);
      bindHostResource(target, (id, isLive) => {
        events.push(`start:${id}:${isLive()}`);
        if (id === "late") {
          return new Promise<() => void>((resolve) => {
            resolveLate = resolve;
          });
        }
        return () => events.push(`release:${id}`);
      });
      return { setTarget, dispose: stop };
    });

    flush();
    expect(events).toEqual([]);

    setTarget("sync");
    flush();
    expect(events).toEqual(["start:sync:true"]);

    setTarget("late");
    flush();
    expect(events).toEqual(["start:sync:true", "release:sync", "start:late:true"]);

    setTarget(null);
    flush();
    resolveLate?.(() => events.push("release:late"));
    await Promise.resolve();
    expect(events).toEqual(["start:sync:true", "release:sync", "start:late:true", "release:late"]);
    dispose();
  });

  it("reports isLive() as false for a superseded async open after close and reopen", async () => {
    const resolves: Array<() => void> = [];
    const warmed: number[] = [];
    const released: number[] = [];
    let attempt = 0;

    const { setOpen, dispose } = createRoot((stop) => {
      const [open, setOpen] = createSignal(true);
      bindHostResource(open, (_value, isLive) => {
        const id = ++attempt;
        return new Promise<void>((resolve) => {
          resolves.push(resolve);
        }).then(() => {
          if (!isLive()) return undefined;
          warmed.push(id);
          return () => released.push(id);
        });
      });
      return { setOpen, dispose: stop };
    });

    flush();
    setOpen(false);
    flush();
    setOpen(true);
    flush();

    resolves[1]?.();
    resolves[0]?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(warmed).toEqual([2]);
    expect(released).toEqual([]);

    dispose();
    expect(released).toEqual([2]);
  });
});

describe("bindVanishedDetailFallback", () => {
  it("fires onVanished only when in detail, loaded, and the item disappears", () => {
    const onVanished = vi.fn();
    const { setInDetail, setLoaded, setFound, dispose } = createRoot((stop) => {
      const [inDetail, setInDetail] = createSignal(true);
      const [loaded, setLoaded] = createSignal(false);
      const [found, setFound] = createSignal(false);
      bindVanishedDetailFallback({ inDetail, loaded, found, onVanished });
      return { setInDetail, setLoaded, setFound, dispose: stop };
    });

    flush();
    expect(onVanished).not.toHaveBeenCalled();

    setFound(true);
    setLoaded(true);
    flush();
    expect(onVanished).not.toHaveBeenCalled();

    setFound(false);
    flush();
    expect(onVanished).toHaveBeenCalledTimes(1);

    setInDetail(false);
    setFound(true);
    flush();
    setFound(false);
    flush();
    expect(onVanished).toHaveBeenCalledTimes(1);

    dispose();
  });
});
