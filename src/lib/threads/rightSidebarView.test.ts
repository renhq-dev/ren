import { flush, createRoot, createSignal } from "solid-js";
import { expect, it } from "vitest";
import { i18n } from "../i18n/runtime";
import type { WorktreeSetupState } from "../locations/worktreeSetup";
import {
  createRightSidebarSetupMode,
  describeRightSidebarBranch,
  describeRightSidebarChanges,
  conciseTooltip,
} from "./rightSidebarView";

it("moves the file count into the tooltip when line counts occupy the row", () => {
  const files = { kind: "files", files: 3, additions: 0, deletions: 0 } as const;
  const empty = describeRightSidebarChanges(files, null, i18n());
  expect(empty.counts).toBeNull();
  expect(empty.meta).toContain("3");
  expect(empty.detail).toBeUndefined();
  const changed = describeRightSidebarChanges({ ...files, deletions: 4 }, "origin/main", i18n());
  expect(changed.counts).toEqual({ additions: 0, deletions: 4 });
  expect(changed.meta).toBeUndefined();
  expect(changed.detail).toBe(empty.meta);
  const pair = describeRightSidebarChanges(
    { kind: "summary", text: "first", secondary: "second", additions: 0, deletions: 0 },
    null,
    i18n(),
  );
  expect(pair.meta).toBe("first");
  expect(pair.detail).toContain("second");
});

it("only warns about a blocked update on a dirty main checkout without a comparison base", () => {
  const main = { kind: "main", isDirty: true, aheadCount: 2, behindCount: 3 } as const;
  const dirty = describeRightSidebarBranch(main, null, i18n());
  expect(dirty.ahead).toContain("2");
  expect(dirty.behind?.blocked).toBe(true);
  expect(dirty.behind?.label).toContain(dirty.behind?.detail);
  expect(describeRightSidebarBranch(main, "origin/main", i18n()).behind?.blocked).toBe(false);
  expect(describeRightSidebarBranch({ ...main, behindCount: 0 }, null, i18n()).behind).toBeNull();
});

it("only offers short single-line commands as tooltips", () => {
  expect(conciseTooltip("x".repeat(180))).toHaveLength(180);
  expect(conciseTooltip("x".repeat(181))).toBeUndefined();
  expect(conciseTooltip("install\nbuild")).toBeUndefined();
  expect(conciseTooltip("install\rbuild")).toBeUndefined();
});

it("allows setup to shrink but never re-expand while frozen until the thread changes", () => {
  const { dispose, mode, setState, setKey, setFrozen } = createRoot((dispose) => {
    const [state, setState] = createSignal<Pick<WorktreeSetupState, "status"> | null>({
      status: "blocked",
    });
    const [frozen, setFrozen] = createSignal(true);
    const [key, setKey] = createSignal("a");
    const mode = createRightSidebarSetupMode(state, () => false, frozen, key);
    return { dispose, mode, setState, setKey, setFrozen };
  });
  expect(mode()).toBe("card");
  setState({ status: "running" });
  flush();
  setState({ status: "failed" });
  flush();
  expect(mode()).toBe("row");
  setState(null);
  flush();
  setState({ status: "failed" });
  flush();
  expect(mode()).toBe("none");
  setKey("b");
  flush();
  expect(mode()).toBe("card");
  setState(null);
  flush();
  setState({ status: "blocked" });
  flush();
  setFrozen(false);
  flush();
  expect(mode()).toBe("card");
  dispose();
});
