import { describe, expect, it } from "vitest";
import { diffLines, parseUnifiedDiff } from "./lineDiff";

const numbered = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);

describe("diffLines", () => {
  it("keeps three lines around a change and folds the rest", () => {
    const before = [...numbered(1, 10), "old", ...numbered(11, 20)].join("\n");
    const { added, removed, lines } = diffLines(before, before.replace("old", "new\nextra"));
    expect([added, removed]).toEqual([2, 1]);
    expect(lines).toEqual([
      { kind: "gap", count: 7 },
      ...numbered(8, 10).map((text) => ({ kind: "context", text })),
      { kind: "remove", text: "old" },
      { kind: "add", text: "new" },
      { kind: "add", text: "extra" },
      ...numbered(11, 13).map((text) => ({ kind: "context", text })),
      { kind: "gap", count: 7 },
    ]);
  });

  it("finds unchanged lines between two edits", () => {
    expect(diffLines("a\nb\nc\nd", "A\nb\nc\nD")).toMatchObject({ added: 2, removed: 2 });
  });

  it("keeps two distant changes small in a long file", () => {
    const before = numbered(1, 5000);
    const after = ["first", ...before.slice(1, -1), "last"];
    const { added, removed, lines } = diffLines(before.join("\n"), after.join("\n"));
    expect([added, removed, lines.length]).toEqual([2, 2, 11]);
  });

  it("counts blank lines", () => {
    expect(diffLines("\n", "a\n")).toMatchObject({ added: 1, removed: 1 });
    expect(diffLines("", "\n")).toMatchObject({ added: 1, removed: 0 });
  });

  it("says so when only line endings differ", () => {
    expect(diffLines("a", "a\n").lines).toEqual([
      { kind: "note", text: "Only line endings changed" },
    ]);
    expect(diffLines("a", "a").lines).toEqual([]);
  });

  it("counts only additions for new text and ignores line ending style", () => {
    expect(diffLines("", "a\nb\n")).toMatchObject({ added: 2, removed: 0 });
    expect(diffLines("a\r\nb", "a\nb")).toMatchObject({ added: 0, removed: 0 });
  });
});

describe("parseUnifiedDiff", () => {
  it("reads content that looks like a header as a changed line", () => {
    const diff = "--- a/q.sql\n+++ b/q.sql\n@@ -5,2 +5,2 @@\n keep\n--- old note\n+++ new note\n";
    expect(parseUnifiedDiff(diff)).toEqual({
      added: 1,
      removed: 1,
      lines: [
        { kind: "note", text: "--- a/q.sql" },
        { kind: "note", text: "+++ b/q.sql" },
        { kind: "gap", count: 4 },
        { kind: "context", text: "keep" },
        { kind: "remove", text: "-- old note" },
        { kind: "add", text: "++ new note" },
      ],
    });
  });

  it("keeps trailing spaces and missing final newlines visible", () => {
    const diff = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-abc\n+abc   \n\\ No newline at end of file\n";
    expect(parseUnifiedDiff(diff).lines.slice(2)).toEqual([
      { kind: "remove", text: "abc" },
      { kind: "add", text: "abc   " },
      { kind: "note", text: "No newline at end of file" },
    ]);
  });

  it("counts the lines before an insertion", () => {
    const { lines } = parseUnifiedDiff(
      "--- a/x\n+++ b/x\n@@ -5,0 +6 @@\n+new\n@@ -8 +9 @@\n-x\n+y\n",
    );
    expect(lines.filter((line) => line.kind === "gap")).toEqual([
      { kind: "gap", count: 5 },
      { kind: "gap", count: 2 },
    ]);
  });

  it("keeps every header where it was, so changes stay under their own file", () => {
    const rename = ["diff --git a/old.ts b/new.ts", "rename from old.ts", "rename to new.ts"];
    const edit = ["diff --git a/b.css b/b.css", "--- a/b.css", "+++ b/b.css"];
    const diff = [...rename, ...edit, "@@ -1 +1 @@", "-x", "+y", ""].join("\n");
    expect(parseUnifiedDiff(diff).lines).toEqual([
      ...[...rename, ...edit].map((text) => ({ kind: "note", text })),
      { kind: "remove", text: "x" },
      { kind: "add", text: "y" },
    ]);
  });

  it("shows a message sent in place of a patch", () => {
    expect(parseUnifiedDiff("no edits were applied")).toEqual({
      added: 0,
      removed: 0,
      lines: [{ kind: "note", text: "no edits were applied" }],
    });
  });
});
