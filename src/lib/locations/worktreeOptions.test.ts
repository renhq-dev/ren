import { describe, expect, it } from "vitest";
import {
  buildWorktreeSource,
  describeWorktreeChoice,
  isCustomWorktree,
  parseWorktreeForm,
  withDefaultBase,
  worktreeFormFrom,
  type NewWorktreeOptions,
} from "./worktreeOptions";

describe("worktreeOptions", () => {
  const form = (overrides: Partial<ReturnType<typeof worktreeFormFrom>>) => ({
    ...worktreeFormFrom(null),
    ...overrides,
  });

  it("applies default base only when unset, builds sources, validates git names and PR numbers, and describes choices", () => {
    expect(withDefaultBase(null, "develop")).toEqual({ mode: "branch-off", baseBranch: "develop" });
    const explicit: NewWorktreeOptions = { mode: "branch-off", baseBranch: "main" };
    expect(withDefaultBase(explicit, "develop")).toBe(explicit);
    expect(buildWorktreeSource("p1", { mode: "checkout-pr", prNumber: 42 })).toMatchObject({
      action: "checkout",
      checkoutSource: { kind: "change_request", number: 42 },
    });
    expect(parseWorktreeForm(form({ mode: "checkout-pr", prNumber: "#123" })).options).toEqual({
      mode: "checkout-pr",
      prNumber: 123,
    });
    for (const prNumber of ["", "0", "-3", "1.5", "abc"]) {
      expect(parseWorktreeForm(form({ mode: "checkout-pr", prNumber })).error).not.toBeNull();
    }
    for (const bad of ["a b", "-x", "x..y", "x.lock", "x/", "HEAD"]) {
      expect(parseWorktreeForm(form({ branchName: bad })).error, bad).not.toBeNull();
    }
    for (const good of ["Feature_X", "user/fix-1.2", "v1.0"]) {
      expect(parseWorktreeForm(form({ branchName: good })).error, good).toBeNull();
    }
    expect(describeWorktreeChoice({ mode: "checkout-pr", prNumber: 412 })).toBe("PR #412");
    expect([
      isCustomWorktree(null, "main"),
      isCustomWorktree({ mode: "branch-off", baseBranch: "main" }, "main"),
      isCustomWorktree({ mode: "branch-off", baseBranch: "dev" }, "main"),
    ]).toEqual([false, false, true]);
  });
});
