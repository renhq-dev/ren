import { flush, createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import {
  createReturnTarget,
  parentReturnTarget,
  resolveReturnTarget,
  resolveStageBackTarget,
  type ReturnTarget,
  type ReturnTargetSource,
} from "./returnTarget";
import { must } from "../../test/assert";

const titles: Record<string, string> = {
  root: "Plan the release",
  child: "Review the diff",
  grandchild: "Check the tests",
  other: "Fix the build",
  origin: "Captain",
};

const nodes = new Map([
  ["root", { parentId: null, thread: { id: "root" } }],
  ["child", { parentId: "root", thread: { id: "child" } }],
  ["grandchild", { parentId: "child", thread: { id: "grandchild" } }],
  ["other", { parentId: null, thread: { id: "other" } }],
]);

const parentOf = (id: string | null) =>
  parentReturnTarget(nodes, id, (node) => must(titles[node.thread.id]));

function scene(start: string | null = "root") {
  return createRoot((dispose) => {
    const [stage, setStage] = createSignal<string | null>(start);
    const [live, setLive] = createSignal<ReadonlySet<string>>(new Set(Object.keys(titles)));
    const store = createReturnTarget({
      stageThreadId: stage,
      parent: () => parentOf(stage()),
      describe: (id) => (live().has(id) ? { id, title: must(titles[id]) } : null),
    });
    const open = (to: string) => {
      store.record(stage(), to);
      setStage(to);
      flush();
    };
    return { store, stage, setStage, setLive, open, dispose };
  });
}

const target = (id: string, source: ReturnTargetSource): ReturnTarget => ({
  id,
  title: must(titles[id]),
  source,
});

describe("parentReturnTarget", () => {
  it("returns the direct parent of a subagent with source parent and nothing for a top-level thread", () => {
    expect(parentOf("child")).toEqual(target("root", "parent"));
    expect(parentOf("root")).toBeNull();
    expect(parentOf(null)).toBeNull();
    expect(parentOf("missing")).toBeNull();
  });

  it("has no parent once the parent leaves the sidebar", () => {
    const orphaned = new Map([["child", { parentId: "root", thread: { id: "child" } }]]);
    expect(parentReturnTarget(orphaned, "child", () => "unused")).toBeNull();
  });
});

describe("resolveReturnTarget", () => {
  const describeLive = (id: string) => (id in titles ? { id, title: must(titles[id]) } : null);

  it("ignores an origin recorded for another thread", () => {
    expect(
      resolveReturnTarget({
        stageThreadId: "child",
        origin: { threadId: "other", originId: "origin" },
        parent: null,
        describe: describeLive,
      }),
    ).toBeNull();
  });

  it("has no target without a stage thread", () => {
    expect(
      resolveReturnTarget({
        stageThreadId: null,
        origin: null,
        parent: target("root", "parent"),
        describe: describeLive,
      }),
    ).toBeNull();
  });
});

describe("resolveStageBackTarget", () => {
  it("suppresses desktop stage back targets and keeps mobile origin and undocked parent returns", () => {
    const parent = target("root", "parent");
    const origin = target("origin", "origin");

    expect(
      resolveStageBackTarget({
        returnTarget: parent,
        isSubagent: true,
        rightSidebarSlot: false,
        isMobile: false,
      }),
    ).toBeNull();
    expect(
      resolveStageBackTarget({
        returnTarget: origin,
        isSubagent: false,
        rightSidebarSlot: false,
        isMobile: false,
      }),
    ).toBeNull();
    expect(
      resolveStageBackTarget({
        returnTarget: parent,
        isSubagent: true,
        rightSidebarSlot: true,
        isMobile: true,
      }),
    ).toBeNull();
    expect(
      resolveStageBackTarget({
        returnTarget: parent,
        isSubagent: true,
        rightSidebarSlot: false,
        isMobile: true,
      }),
    ).toEqual(parent);
    expect(
      resolveStageBackTarget({
        returnTarget: origin,
        isSubagent: true,
        rightSidebarSlot: true,
        isMobile: true,
      }),
    ).toEqual(origin);
    expect(
      resolveStageBackTarget({
        returnTarget: origin,
        isSubagent: false,
        rightSidebarSlot: true,
        isMobile: true,
      }),
    ).toEqual(origin);
    expect(
      resolveStageBackTarget({
        returnTarget: null,
        isSubagent: true,
        rightSidebarSlot: false,
        isMobile: true,
      }),
    ).toBeNull();
  });
});

describe("createReturnTarget", () => {
  it("returns a subagent to its parent however it was selected", () => {
    const s = scene("child");
    expect(s.store.target()).toEqual(target("root", "parent"));
    s.setStage("grandchild");
    flush();
    expect(s.store.target()).toEqual(target("child", "parent"));
    s.dispose();
  });

  it("returns a thread opened from Peek or a link to the stage thread it was opened from", () => {
    const s = scene("origin");
    s.open("other");
    expect(s.store.target()).toEqual(target("origin", "origin"));
    s.dispose();
  });

  it("returns a subagent opened from a link to its origin, with the parent as the fallback", () => {
    const s = scene("other");
    s.open("child");
    expect(s.store.target()).toEqual(target("other", "origin"));
    s.setLive(new Set(["root", "child"]));
    flush();
    expect(s.store.target()).toEqual(target("root", "parent"));
    s.dispose();
  });

  it("updates source when an origin pointing at the parent falls back to parent", () => {
    const s = scene("root");
    s.open("child");
    expect(s.store.target()).toEqual(target("root", "origin"));
    s.setLive(new Set(["child"]));
    flush();
    expect(s.store.target()).toEqual(target("root", "parent"));
    s.dispose();
  });

  it("hides when the origin is archived and there is no parent", () => {
    const s = scene("origin");
    s.open("other");
    s.setLive(new Set(["other"]));
    flush();
    expect(s.store.target()).toBeNull();
    s.dispose();
  });

  it("clears the origin on any other navigation, so returning later shows no stale target", () => {
    const s = scene("origin");
    s.open("other");
    s.setStage("root");
    flush();
    expect(s.store.target()).toBeNull();
    s.setStage("other");
    flush();
    expect(s.store.target()).toBeNull();
    s.dispose();
  });

  it("clears the origin when a draft opens", () => {
    const s = scene("origin");
    s.open("other");
    s.setStage(null);
    flush();
    expect(s.store.target()).toBeNull();
    s.setStage("other");
    flush();
    expect(s.store.target()).toBeNull();
    s.dispose();
  });

  it("consumes the origin once Back returns to it", () => {
    const s = scene("origin");
    s.open("other");
    const back = s.store.target()!;
    s.setStage(back.id);
    flush();
    expect(s.stage()).toBe("origin");
    expect(s.store.target()).toBeNull();
    s.setStage("other");
    flush();
    expect(s.store.target()).toBeNull();
    s.dispose();
  });

  it("records nothing from a draft or when opening the stage thread itself", () => {
    const s = scene(null);
    s.open("other");
    expect(s.store.target()).toBeNull();
    s.dispose();

    const same = scene("origin");
    same.open("other");
    flush();
    same.open("other");
    flush();
    expect(same.store.target()).toEqual(target("origin", "origin"));
    same.dispose();
  });

  it("keeps each session's origin to itself", () => {
    const a = scene("origin");
    const b = scene("origin");
    a.open("other");
    flush();
    expect(a.store.target()).toEqual(target("origin", "origin"));
    expect(b.store.target()).toBeNull();
    a.dispose();
    b.dispose();
  });
});
