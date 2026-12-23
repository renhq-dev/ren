import { describe, expect, test } from "vitest";
import { firstSubjectLine, resolveRangeArgs, validateCommitSubject } from "./check-commit-msg.mjs";

describe("check-commit-msg", () => {
  test("accepts standard conventional commit headers", () => {
    for (const subject of [
      "feat: add keyboard navigation",
      "fix(settings): prevent stale toggle clobbering",
      "refactor(daemon)!: drop legacy wire envelope",
      "chore(ci,deps): bump actions/checkout",
      "docs(src-tauri/ios): note minimum iOS 17",
      "perf: skip redundant sidebar re-renders",
      "test(threads): cover archive confirmation",
      "build(pack): bundle sdk without binaries",
      "ci: enforce conventional commits",
      "style: format with oxfmt",
      "revert: revert temporary debug flag",
    ]) {
      expect(validateCommitSubject(subject).ok, subject).toBe(true);
    }
  });

  test("accepts git-generated merge, revert, and autosquash headers", () => {
    for (const subject of [
      "Merge branch 'cleanup' into main",
      'Revert "feat: experimental flag"',
      "fixup! fix(settings): handle reconnect",
      "squash! feat: add formatter",
    ]) {
      expect(validateCommitSubject(subject).ok, subject).toBe(true);
    }
  });

  test("ignores leading blank lines and git comment lines", () => {
    const raw = "\n# comment line\n\nfix(cli): print connection errors\n\nBody text\n";
    expect(firstSubjectLine(raw)).toBe("fix(cli): print connection errors");
    expect(validateCommitSubject(raw).ok).toBe(true);
  });

  test("rejects non-conventional, empty, or malformed headers", () => {
    for (const subject of [
      "",
      "# only comments\n",
      "Update README",
      "fixed bug in sidebar",
      "FEAT: uppercase type",
      "feat(): empty scope",
      "feat(Scope): uppercase scope",
      "feat:missing space",
      "feat:   ",
      "wip: quick save",
    ]) {
      expect(validateCommitSubject(subject).ok, subject).toBe(false);
    }
  });

  test("falls back to checking the tip commit when the before SHA is missing after a force-push", () => {
    expect(resolveRangeArgs("deadbeef..HEAD", () => false)).toEqual([
      "log",
      "-1",
      "--no-merges",
      "--format=%H%x00%s%x1e",
      "HEAD",
    ]);
    expect(resolveRangeArgs("abc123..HEAD", () => true)).toEqual([
      "log",
      "--no-merges",
      "--format=%H%x00%s%x1e",
      "abc123..HEAD",
    ]);
  });
});
