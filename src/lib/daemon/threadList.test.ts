import { flush, createMemo, createRoot, untrack } from "solid-js";
import { expect, it, vi } from "vitest";
import { makeThread, makeLocation } from "../../test/builders";
import { createThreadList } from "./threadList";

it("keeps unchanged snapshots and deltas from invalidating consumers while still acknowledging listings", () => {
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
  flush();
  const project = vi.fn(() => [list.threads(), list.locations()]);
  const { snapshot, dispose } = createRoot((dispose) => {
    const snapshot = createMemo(project);
    return { snapshot, dispose };
  });
  list.applyThreads([{ ...first }, { ...second }]);
  list.applyThreadUpdate({ kind: "remove", agentId: "missing" });
  list.applyLocations(list.locations().map((location) => ({ ...location })));
  flush();
  expect(applied).toHaveBeenCalledTimes(3);
  expect(project).toHaveBeenCalledOnce();
  list.applyThreads([second, { ...first, title: "renamed" }]);
  flush();
  expect(project).toHaveBeenCalledTimes(2);
  expect(untrack(snapshot)[0]).toBe(list.threads());
  expect(list.threads()[0]).toBe(second);
  expect(list.threads()[1]?.title).toBe("renamed");
  dispose();
});

it("applies consecutive thread and location deltas to their pending snapshots", () => {
  const list = createThreadList({ connection: () => null, admitThread: (thread) => thread });
  list.applyThreads([makeThread("old")]);
  list.applyLocations([makeLocation("first")]);
  list.applyThreadUpdate({ kind: "upsert", agent: makeThread("new") });
  list.applyThreadUpdate({ kind: "remove", agentId: "old" });
  list.applyLocationUpdate({ kind: "upsert", workspace: makeLocation("second") });
  flush();
  expect(list.threads().map((thread) => thread.id)).toEqual(["new"]);
  expect(list.locations().map((location) => location.id)).toEqual(["second", "first"]);
});
