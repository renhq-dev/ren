import { createMemo, createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { createFrozenSection, createOpenSnapshot, createStableOrder } from "./stableOrder";

interface Row {
  id: string;
  label: string;
  status: string;
}

const row = (id: string, label: string, status = "idle"): Row => ({ id, label, status });

describe("createFrozenSection", () => {
  it("marks only retained removals, refreshes their projection and clears it on return or reset", () => {
    const [live, setLive] = createSignal([row("a", "Alpha"), row("b", "Beta")]);
    const [open, setOpen] = createSignal(true);
    const [session, setSession] = createSignal(1);
    const [final, setFinal] = createSignal("finished");
    const { section, dispose } = createRoot((dispose) => ({
      section: createFrozenSection(
        live,
        (item) => item.id,
        open,
        session,
        (item) => ({ ...item, status: final() }),
      ),
      dispose,
    }));

    setLive([row("c", "New"), row("a", "Updated")]);
    flush();
    expect(section.items()).toEqual([row("a", "Updated"), row("b", "Beta", "finished")]);
    expect(section.settledKeys()).toEqual(new Set(["b"]));
    setFinal("failed");
    flush();
    expect(section.items()[1]?.status).toBe("failed");
    setLive([row("b", "Returned")]);
    flush();
    expect(section.isSettled("b")).toBe(false);
    expect(section.items()[1]).toEqual(row("b", "Returned"));
    setSession(2);
    flush();
    expect(section.items()).toEqual([row("b", "Returned")]);
    expect(section.settledKeys().size).toBe(0);
    setLive([]);
    flush();
    expect(section.isSettled("b")).toBe(true);
    setOpen(false);
    flush();
    expect(section.items()).toEqual([]);
    expect(section.isSettled("b")).toBe(false);
    dispose();
  });
});

describe("createStableOrder", () => {
  it("pins key order while open, refreshes metadata in place, defers new items, and refreshes on reopen", () => {
    const [open, setOpen] = createSignal(false);
    const [items, setItems] = createSignal<readonly Row[]>([
      row("a", "Alpha"),
      row("b", "Beta"),
      row("c", "Gamma"),
    ]);
    const { stable, dispose } = createRoot((dispose) => ({
      stable: createStableOrder({
        items,
        key: (item) => item.id,
        when: open,
      }),
      dispose,
    }));

    expect(stable().map((r) => r.id)).toEqual(["a", "b", "c"]);

    setItems([row("b", "Beta"), row("a", "Alpha"), row("c", "Gamma")]);
    flush();
    expect(stable().map((r) => r.id)).toEqual(["b", "a", "c"]);

    setOpen(true);
    flush();
    expect(stable().map((r) => r.id)).toEqual(["b", "a", "c"]);

    setItems([
      row("d", "Delta"),
      row("c", "Gamma updated", "working"),
      row("a", "Alpha updated", "needs_input"),
      row("b", "Beta"),
    ]);
    flush();
    expect(stable()).toEqual([
      row("b", "Beta"),
      row("a", "Alpha updated", "needs_input"),
      row("c", "Gamma updated", "working"),
    ]);

    setOpen(false);
    flush();
    expect(stable().map((r) => r.id)).toEqual(["d", "c", "a", "b"]);

    setOpen(true);
    flush();
    expect(stable().map((r) => r.id)).toEqual(["d", "c", "a", "b"]);

    dispose();
  });

  it("supports onAdd: append and keeps appended keys pinned on later reorders", () => {
    const [open, setOpen] = createSignal(true);
    const [items, setItems] = createSignal<readonly Row[]>([row("a", "Alpha"), row("b", "Beta")]);
    const { stable, dispose } = createRoot((dispose) => ({
      stable: createStableOrder({
        items,
        key: (item) => item.id,
        when: open,
        onAdd: "append",
      }),
      dispose,
    }));

    expect(stable().map((r) => r.id)).toEqual(["a", "b"]);

    setItems([row("c", "Gamma"), row("b", "Beta"), row("a", "Alpha")]);
    flush();
    expect(stable().map((r) => r.id)).toEqual(["a", "b", "c"]);

    setItems([row("d", "Delta"), row("c", "Gamma 2"), row("a", "Alpha"), row("b", "Beta")]);
    flush();
    expect(stable().map((r) => [r.id, r.label])).toEqual([
      ["a", "Alpha"],
      ["b", "Beta"],
      ["c", "Gamma 2"],
      ["d", "Delta"],
    ]);

    setOpen(false);
    flush();
    expect(stable().map((r) => r.id)).toEqual(["d", "c", "a", "b"]);

    dispose();
  });

  it("handles onRemove drop vs keep and restores fresh values if a kept item returns", () => {
    const [items, setItems] = createSignal<readonly Row[]>([
      row("a", "Alpha", "online"),
      row("b", "Beta", "online"),
      row("c", "Gamma", "online"),
    ]);
    const { dropped, kept, dispose } = createRoot((dispose) => ({
      dropped: createStableOrder({
        items,
        key: (item) => item.id,
        when: () => true,
        onRemove: "drop",
      }),
      kept: createStableOrder({
        items,
        key: (item) => item.id,
        when: () => true,
        onRemove: "keep",
      }),
      dispose,
    }));

    setItems([
      row("a", "Alpha", "online"),
      row("b", "Beta v2", "busy"),
      row("c", "Gamma", "online"),
    ]);
    flush();
    expect(kept()[1]?.label).toBe("Beta v2");

    setItems([row("c", "Gamma", "online"), row("a", "Alpha", "online")]);
    flush();
    expect(dropped().map((r) => r.id)).toEqual(["a", "c"]);
    expect(kept().map((r) => [r.id, r.label])).toEqual([
      ["a", "Alpha"],
      ["b", "Beta v2"],
      ["c", "Gamma"],
    ]);

    setItems([
      row("b", "Beta v3", "online"),
      row("c", "Gamma", "online"),
      row("a", "Alpha", "online"),
    ]);
    flush();
    expect(dropped().map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(kept().map((r) => [r.id, r.label])).toEqual([
      ["a", "Alpha"],
      ["b", "Beta v3"],
      ["c", "Gamma"],
    ]);

    dispose();
  });

  it("re-captures immediately when resetKey changes while active", () => {
    const [host, setHost] = createSignal("primary");
    const [items, setItems] = createSignal<readonly Row[]>([row("a", "Alpha"), row("b", "Beta")]);
    const { stable, dispose } = createRoot((dispose) => ({
      stable: createStableOrder({
        items,
        key: (item) => item.id,
        when: () => true,
        resetKey: host,
      }),
      dispose,
    }));

    setItems([row("c", "Gamma"), row("b", "Beta"), row("a", "Alpha")]);
    flush();
    expect(stable().map((r) => r.id)).toEqual(["a", "b"]);

    setHost("remote");
    flush();
    expect(stable().map((r) => r.id)).toEqual(["c", "b", "a"]);

    dispose();
  });
});

describe("createOpenSnapshot", () => {
  it("captures the new model list when switching harness tabs while open", () => {
    const [tab, setTab] = createSignal("first");
    const { snapshot, dispose } = createRoot((dispose) => {
      const selected = createMemo(tab);
      const models = createMemo(() => [selected() + "-model"]);
      const ids = createMemo(() => models().slice());
      const snapshot = createOpenSnapshot(ids, () => true, selected);
      return { snapshot, dispose };
    });
    expect(snapshot()).toEqual(["first-model"]);
    setTab("second");
    flush();
    expect(snapshot()).toEqual(["second-model"]);
    dispose();
  });

  it("tracks live source while closed, freezes while open, and re-captures on resetKey or reopen", () => {
    const [open, setOpen] = createSignal(false);
    const [host, setHost] = createSignal("primary");
    const [source, setSource] = createSignal({ version: 1, items: ["a", "b"] });

    let reads = 0;
    const { snapshot, dispose } = createRoot((dispose) => ({
      snapshot: createOpenSnapshot(
        () => {
          reads++;
          return source();
        },
        open,
        host,
      ),
      dispose,
    }));

    expect(snapshot()).toEqual({ version: 1, items: ["a", "b"] });
    setSource({ version: 2, items: ["b", "a"] });
    flush();
    expect(snapshot()).toEqual({ version: 2, items: ["b", "a"] });

    setOpen(true);
    flush();
    expect(snapshot()).toEqual({ version: 2, items: ["b", "a"] });
    const readsOnOpen = reads;

    setSource({ version: 3, items: ["c", "b", "a"] });
    flush();
    expect(snapshot()).toEqual({ version: 2, items: ["b", "a"] });
    expect(reads).toBe(readsOnOpen);

    setHost("srv_gpu");
    flush();
    expect(snapshot()).toEqual({ version: 3, items: ["c", "b", "a"] });

    setSource({ version: 4, items: ["d", "c"] });
    flush();
    expect(snapshot()).toEqual({ version: 3, items: ["c", "b", "a"] });

    setOpen(false);
    flush();
    expect(snapshot()).toEqual({ version: 4, items: ["d", "c"] });

    setOpen(true);
    flush();
    expect(snapshot()).toEqual({ version: 4, items: ["d", "c"] });

    dispose();
  });
});
