import { createMemo, createRoot, untrack } from "solid-js";
import { expect, it, vi } from "vitest";
import { makeThread, makeLocation } from "../../test/builders";
import { createThreadList } from "./threadList";

it("keeps unchanged snapshots and deltas from invalidating consumers while still acknowledging listings", () => {
  createRoot((dispose) => {
    const applied = vi.fn();
    const list = createThreadList({
      connection: () => null,
      admitThread: (thread) => thread,
      onThreadsApplied: applied,
    });
    const first = makeThread("first");
    const second = makeThread("second");
    list.applyThreads([first, second]);
    list.applyLocations([makeLocation("work")]);
    const project = vi.fn(() => [list.threads(), list.locations()]);
    const snapshot = createMemo(project);
    list.applyThreads([{ ...first }, { ...second }]);
    list.applyThreadUpdate({ kind: "remove", agentId: "missing" });
    list.applyLocations(list.locations().map((location) => ({ ...location })));
    expect(applied).toHaveBeenCalledTimes(3);
    expect(project).toHaveBeenCalledOnce();
    list.applyThreads([second, { ...first, title: "renamed" }]);
    expect(project).toHaveBeenCalledTimes(2);
    expect(untrack(snapshot)[0]).toBe(list.threads());
    expect(list.threads()[0]).toBe(second);
    expect(list.threads()[1]?.title).toBe("renamed");
    dispose();
  });
});
