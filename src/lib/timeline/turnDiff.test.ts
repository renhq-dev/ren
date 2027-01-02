import { describe, expect, it } from "vitest";
import { countDiffLines, diffLines } from "../git/lineDiff";
import { makeToolItem } from "../../test/builders";
import { toTimelineItem } from "./timeline";
import { groupTimelineBlocks } from "./turns";
import { turnDiffs } from "./stepsSummary";
import {
  buildTurnDiffRows,
  buildTurnFileEdits,
  extractToolFileEdits,
  summarizeToolFileEdits,
} from "./turnDiff";

describe("turnDiff extraction", () => {
  it("extracts per-file hunks from a multi-file unified diff without inventing empty edits", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,2 @@",
      "-const a = 1;",
      "+const a = 2;",
      " export { a };",
      "diff --git a/src/old.ts b/src/b.ts",
      "rename from src/old.ts",
      "rename to src/b.ts",
      "--- a/src/old.ts",
      "+++ b/src/b.ts",
      "@@ -5,1 +5,2 @@",
      " export const b = 1;",
      "+export const c = 2;",
    ].join("\n");
    const item = makeToolItem("p1", {
      name: "Edit",
      detail: { type: "edit", filePath: "src/a.ts", unifiedDiff: patch },
    });
    const blocks = groupTimelineBlocks([
      item,
      toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
    ]);
    const diff = turnDiffs(blocks, "/repo").replies.get("reply")!;
    expect(diff.files.map((f) => [f.path, f.added, f.removed, f.oldPath])).toEqual([
      ["src/a.ts", 1, 1, undefined],
      ["src/b.ts", 1, 0, "src/old.ts"],
    ]);

    const aEdits = buildTurnFileEdits(diff.files[0]!, "/repo");
    expect(aEdits).toHaveLength(1);
    const aRows = buildTurnDiffRows(aEdits);
    expect(aRows.some((r) => r.kind === "section")).toBe(false);
    expect(aRows.some((r) => r.kind === "add" && r.text === "const a = 2;")).toBe(true);
    expect(aRows.some((r) => r.kind === "add" && r.text === "export const c = 2;")).toBe(false);

    const bEdits = buildTurnFileEdits(diff.files[1]!, "/repo");
    expect(bEdits).toHaveLength(1);
    const bRows = buildTurnDiffRows(bEdits);
    expect(bRows[0]).toEqual({ kind: "note", text: "Renamed from src/old.ts" });
    expect(bRows.some((r) => r.kind === "gap" && r.count === 4)).toBe(true);
    expect(bRows.some((r) => r.kind === "add" && r.text === "export const c = 2;")).toBe(true);
  });

  it("parses Codex and OpenCode unnumbered @@ hunks and header-only add-file patches", () => {
    const barePatch = [
      "diff --git a//repo/src/index.ts b//repo/src/index.ts",
      "--- a//repo/src/index.ts",
      "+++ b//repo/src/index.ts",
      "@@",
      " keep",
      "-old line",
      "+new line",
      "",
      "diff --git a/src/added.ts b/src/added.ts",
      "--- /dev/null",
      "+++ b/src/added.ts",
      "+export const fresh = true;",
      "+export const second = 2;",
    ].join("\n");
    const item = makeToolItem("codex-1", {
      name: "apply_patch",
      detail: { type: "edit", filePath: "src/index.ts", unifiedDiff: barePatch },
    });
    const blocks = groupTimelineBlocks([
      item,
      toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
    ]);
    const diff = turnDiffs(blocks, "/repo").replies.get("reply")!;
    expect(diff.added).toBe(3);
    expect(diff.removed).toBe(1);
    expect(diff.files.map((f) => [f.path, f.added, f.removed])).toEqual([
      ["src/index.ts", 1, 1],
      ["src/added.ts", 2, 0],
    ]);

    const indexEdits = buildTurnFileEdits(diff.files[0]!, "/repo");
    expect(indexEdits).toHaveLength(1);
    expect(indexEdits[0]!.lines.map((l) => [l.kind, l.kind === "gap" ? 0 : l.text])).toEqual([
      ["context", "keep"],
      ["remove", "old line"],
      ["add", "new line"],
    ]);

    const addedEdits = buildTurnFileEdits(diff.files[1]!, "/repo");
    expect(addedEdits).toHaveLength(1);
    expect(addedEdits[0]!.lines.map((l) => [l.kind, l.kind === "gap" ? 0 : l.text])).toEqual([
      ["add", "export const fresh = true;"],
      ["add", "export const second = 2;"],
    ]);
  });

  it("stacks multiple edits and writes to the same file with step headers", () => {
    const blocks = groupTimelineBlocks([
      makeToolItem("w1", {
        name: "Write",
        detail: { type: "write", filePath: "/repo/src/new.ts", content: "line 1\nline 2\n" },
      }),
      makeToolItem("e1", {
        name: "Edit",
        detail: {
          type: "edit",
          filePath: "/repo/src/new.ts",
          oldString: "line 2",
          newString: "line 2 updated",
        },
      }),
      toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
    ]);
    const diff = turnDiffs(blocks, "/repo").replies.get("reply")!;
    expect(diff.added).toBe(3);
    expect(diff.removed).toBe(1);
    expect(diff.files).toHaveLength(1);
    const file = diff.files[0]!;
    expect(file.path).toBe("src/new.ts");
    expect(file.absolutePath).toBe("/repo/src/new.ts");

    const rows = buildTurnDiffRows(buildTurnFileEdits(file, "/repo"));
    expect(rows.filter((r) => r.kind === "section")).toEqual([
      { kind: "section", label: "Write 1 of 2", added: 2, removed: 0 },
      { kind: "section", label: "Edit 2 of 2", added: 1, removed: 1 },
    ]);
  });

  it("labels full-file writes and recognizes both daemon truncation markers and omitted-file notices", () => {
    const writeItem = makeToolItem("w1", {
      name: "Write",
      detail: { type: "write", filePath: "/outside/note.txt", content: "hello\nworld" },
    });
    const truncItem = makeToolItem("e1", {
      name: "Edit",
      detail: {
        type: "edit",
        filePath: "/repo/src/big.ts",
        unifiedDiff: [
          "diff --git a/src/big.ts b/src/big.ts",
          "--- a/src/big.ts",
          "+++ b/src/big.ts",
          "@@ -1,4 +1,5 @@",
          "-old",
          "+new",
          "...[truncated]",
          "",
          "...[3 more files omitted]",
        ].join("\n"),
      },
    });
    const blocks = groupTimelineBlocks([
      writeItem,
      truncItem,
      toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
    ]);
    const diff = turnDiffs(blocks, "/repo").replies.get("reply")!;
    expect(diff.omittedFiles).toBe(3);
    const [note, big] = diff.files;
    expect(note!.path).toBe("/outside/note.txt");
    expect(note!.absolutePath).toBe("/outside/note.txt");
    expect(buildTurnDiffRows(buildTurnFileEdits(note!, "/repo"))[0]).toEqual({
      kind: "section",
      label: "Full file write",
      added: 2,
      removed: 0,
    });

    expect(big!.truncated).toBe(true);
    const bigRows = buildTurnDiffRows(buildTurnFileEdits(big!, "/repo"));
    expect(bigRows.at(-1)).toEqual({
      kind: "note",
      text: "Remaining diff was truncated in timeline history.",
    });
    expect(
      bigRows.some(
        (r) =>
          r.kind !== "gap" &&
          r.kind !== "section" &&
          (r.text.includes("[truncated") || r.text.includes("more files omitted")),
      ),
    ).toBe(false);
  });

  it("handles huge writes without call-stack overflow and keeps summary extraction line-free", () => {
    const hugeContent = "x\n".repeat(130_000);
    const writeItem = makeToolItem("w-huge", {
      name: "Write",
      detail: { type: "write", filePath: "/repo/big.txt", content: hugeContent },
    });
    const summary = summarizeToolFileEdits(writeItem);
    expect(summary).toEqual({
      files: [{ path: "/repo/big.txt", added: 130_000, removed: 0 }],
      omittedFiles: 0,
    });

    const edits = extractToolFileEdits(writeItem);
    const rows = buildTurnDiffRows(edits);
    expect(rows).toHaveLength(130_001);
    expect(rows[0]).toEqual({
      kind: "section",
      label: "Full file write",
      added: 130_000,
      removed: 0,
    });
  });

  it("counts old/new text diffs without building rows and matches diffLines counts", () => {
    const cases: [string, string][] = [
      ["a\nb\nc\n", "a\nb\nc\n"],
      ["a\r\nb\r\n", "a\nb\n"],
      ["a\nb\nc\n", "a\nb2\nc\nd\n"],
      ["", "one\ntwo\n"],
      ["one\ntwo\n", ""],
      [
        Array.from({ length: 1600 }, (_, i) => `old-${i}`).join("\n"),
        Array.from({ length: 1600 }, (_, i) => `new-${i}`).join("\n"),
      ],
    ];
    for (const [before, after] of cases) {
      const counted = countDiffLines(before, after);
      const full = diffLines(before, after);
      expect(counted).toEqual({ added: full.added, removed: full.removed });
    }
  });

  it("handles empty edit payloads without crashing", () => {
    const item = makeToolItem("e0", {
      name: "Edit",
      detail: { type: "edit", filePath: "/repo/empty.ts" },
    });
    const edits = extractToolFileEdits(item);
    expect(edits).toEqual([
      { path: "/repo/empty.ts", kind: "edit", added: 0, removed: 0, lines: [] },
    ]);
    expect(buildTurnDiffRows(edits)).toEqual([]);
  });
});
