import { createRoot, createSignal } from "solid-js";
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
    createRoot((dispose) => {
      const [live, setLive] = createSignal([row("a", "Alpha"), row("b", "Beta")]);
      const [open, setOpen] = createSignal(true);
      const [session, setSession] = createSignal(1);
      const [final, setFinal] = createSignal("finished");
      const section = createFrozenSection(
        live,
        (item) => item.id,
        open,
        session,
        (item) => ({ ...item, status: final() }),
      );

      setLive([row("c", "New"), row("a", "Updated")]);
      expect(section.items()).toEqual([row("a", "Updated"), row("b", "Beta", "finished")]);
      expect(section.settledKeys()).toEqual(new Set(["b"]));
      setFinal("failed");
      expect(section.items()[1]?.status).toBe("failed");
      setLive([row("b", "Returned")]);
      expect(section.isSettled("b")).toBe(false);
      expect(section.items()[1]).toEqual(row("b", "Returned"));
      setSession(2);
      expect(section.items()).toEqual([row("b", "Returned")]);
      expect(section.settledKeys().size).toBe(0);
      setLive([]);
      expect(section.isSettled("b")).toBe(true);
      setOpen(false);
      expect(section.items()).toEqual([]);
      expect(section.isSettled("b")).toBe(false);
      dispose();
    });
  });
});

describe("createStableOrder", () => {
  it("pins key order while open, refreshes metadata in place, defers new items, and refreshes on reopen", () => {
    createRoot((dispose) => {
      const [open, setOpen] = createSignal(false);
      const [items, setItems] = createSignal<readonly Row[]>([
        row("a", "Alpha"),
        row("b", "Beta"),
        row("c", "Gamma"),
      ]);

      const stable = createStableOrder({
        items,
        key: (item) => item.id,
        when: open,
      });

      expect(stable().map((r) => r.id)).toEqual(["a", "b", "c"]);

      setItems([row("b", "Beta"), row("a", "Alpha"), row("c", "Gamma")]);
      expect(stable().map((r) => r.id)).toEqual(["b", "a", "c"]);

      setOpen(true);
      expect(stable().map((r) => r.id)).toEqual(["b", "a", "c"]);

      setItems([
        row("d", "Delta"),
        row("c", "Gamma updated", "working"),
        row("a", "Alpha updated", "needs_input"),
        row("b", "Beta"),
      ]);
      expect(stable()).toEqual([
        row("b", "Beta"),
        row("a", "Alpha updated", "needs_input"),
        row("c", "Gamma updated", "working"),
      ]);

      setOpen(false);
      expect(stable().map((r) => r.id)).toEqual(["d", "c", "a", "b"]);

      setOpen(true);
      expect(stable().map((r) => r.id)).toEqual(["d", "c", "a", "b"]);

      dispose();
    });
  });

  it("supports onAdd: append and keeps appended keys pinned on later reorders", () => {
    createRoot((dispose) => {
      const [open, setOpen] = createSignal(true);
      const [items, setItems] = createSignal<readonly Row[]>([row("a", "Alpha"), row("b", "Beta")]);

      const stable = createStableOrder({
        items,
        key: (item) => item.id,
        when: open,
        onAdd: "append",
      });

      expect(stable().map((r) => r.id)).toEqual(["a", "b"]);

      setItems([row("c", "Gamma"), row("b", "Beta"), row("a", "Alpha")]);
      expect(stable().map((r) => r.id)).toEqual(["a", "b", "c"]);

      setItems([row("d", "Delta"), row("c", "Gamma 2"), row("a", "Alpha"), row("b", "Beta")]);
      expect(stable().map((r) => [r.id, r.label])).toEqual([
        ["a", "Alpha"],
        ["b", "Beta"],
        ["c", "Gamma 2"],
        ["d", "Delta"],
      ]);

      setOpen(false);
      expect(stable().map((r) => r.id)).toEqual(["d", "c", "a", "b"]);

      dispose();
    });
  });

  it("handles onRemove drop vs keep and restores fresh values if a kept item returns", () => {
    createRoot((dispose) => {
      const [items, setItems] = createSignal<readonly Row[]>([
        row("a", "Alpha", "online"),
        row("b", "Beta", "online"),
        row("c", "Gamma", "online"),
      ]);

      const dropped = createStableOrder({
        items,
        key: (item) => item.id,
        when: () => true,
        onRemove: "drop",
      });
      const kept = createStableOrder({
        items,
        key: (item) => item.id,
        when: () => true,
        onRemove: "keep",
      });

      setItems([
        row("a", "Alpha", "online"),
        row("b", "Beta v2", "busy"),
        row("c", "Gamma", "online"),
      ]);
      expect(kept()[1]?.label).toBe("Beta v2");

      setItems([row("c", "Gamma", "online"), row("a", "Alpha", "online")]);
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
      expect(dropped().map((r) => r.id)).toEqual(["a", "b", "c"]);
      expect(kept().map((r) => [r.id, r.label])).toEqual([
        ["a", "Alpha"],
        ["b", "Beta v3"],
        ["c", "Gamma"],
      ]);

      dispose();
    });
  });

  it("re-captures immediately when resetKey changes while active", () => {
    createRoot((dispose) => {
      const [host, setHost] = createSignal("primary");
      const [items, setItems] = createSignal<readonly Row[]>([row("a", "Alpha"), row("b", "Beta")]);

      const stable = createStableOrder({
        items,
        key: (item) => item.id,
        when: () => true,
        resetKey: host,
      });

      setItems([row("c", "Gamma"), row("b", "Beta"), row("a", "Alpha")]);
      expect(stable().map((r) => r.id)).toEqual(["a", "b"]);

      setHost("remote");
      expect(stable().map((r) => r.id)).toEqual(["c", "b", "a"]);

      dispose();
    });
  });
});

describe("createOpenSnapshot", () => {
  it("tracks live source while closed, freezes while open, and re-captures on resetKey or reopen", () => {
    createRoot((dispose) => {
      const [open, setOpen] = createSignal(false);
      const [host, setHost] = createSignal("primary");
      const [source, setSource] = createSignal({ version: 1, items: ["a", "b"] });

      let reads = 0;
      const snapshot = createOpenSnapshot(
        () => {
          reads++;
          return source();
        },
        open,
        host,
      );

      expect(snapshot()).toEqual({ version: 1, items: ["a", "b"] });
      setSource({ version: 2, items: ["b", "a"] });
      expect(snapshot()).toEqual({ version: 2, items: ["b", "a"] });

      setOpen(true);
      expect(snapshot()).toEqual({ version: 2, items: ["b", "a"] });
      const readsOnOpen = reads;

      setSource({ version: 3, items: ["c", "b", "a"] });
      expect(snapshot()).toEqual({ version: 2, items: ["b", "a"] });
      expect(reads).toBe(readsOnOpen);

      setHost("srv_gpu");
      expect(snapshot()).toEqual({ version: 3, items: ["c", "b", "a"] });

      setSource({ version: 4, items: ["d", "c"] });
      expect(snapshot()).toEqual({ version: 3, items: ["c", "b", "a"] });

      setOpen(false);
      expect(snapshot()).toEqual({ version: 4, items: ["d", "c"] });

      setOpen(true);
      expect(snapshot()).toEqual({ version: 4, items: ["d", "c"] });

      dispose();
    });
  });
});
