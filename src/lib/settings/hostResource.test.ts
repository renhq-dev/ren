import { createRoot, createSignal } from "solid-js";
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

    expect(events).toEqual([]);

    setTarget("sync");
    expect(events).toEqual(["start:sync:true"]);

    setTarget("late");
    expect(events).toEqual(["start:sync:true", "release:sync", "start:late:true"]);

    setTarget(null);
    resolveLate?.(() => events.push("release:late"));
    await Promise.resolve();
    expect(events).toEqual(["start:sync:true", "release:sync", "start:late:true", "release:late"]);
    dispose();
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

    expect(onVanished).not.toHaveBeenCalled();

    setFound(true);
    setLoaded(true);
    expect(onVanished).not.toHaveBeenCalled();

    setFound(false);
    expect(onVanished).toHaveBeenCalledTimes(1);

    setInDetail(false);
    setFound(true);
    setFound(false);
    expect(onVanished).toHaveBeenCalledTimes(1);

    dispose();
  });
});
