import { describe, expect, it } from "vitest";
import { parseDiff } from "./diff-highlighter.js";

const SIMPLE_DIFF = `diff --git a/example.ts b/example.ts
index 1234567..abcdefg 100644
--- a/example.ts
+++ b/example.ts
@@ -1,5 +1,5 @@
 const foo = 1;
-const bar = 2;
+const bar = 3;
 const baz = foo + bar;

 export { foo, bar, baz };
`;

const MULTI_HUNK_DIFF = `diff --git a/example.ts b/example.ts
index 1234567..abcdefg 100644
--- a/example.ts
+++ b/example.ts
@@ -1,3 +1,3 @@
 const foo = 1;
-const bar = 2;
+const bar = 3;
 const baz = foo + bar;
@@ -10,3 +10,4 @@
 function greet(name: string) {
   return "Hello, " + name;
 }
+export { greet };
`;

const NEW_FILE_DIFF = `diff --git a/newfile.ts b/newfile.ts
new file mode 100644
index 0000000..1234567
--- /dev/null
+++ b/newfile.ts
@@ -0,0 +1,3 @@
+const x = 1;
+const y = 2;
+export { x, y };
`;

const DELETED_FILE_DIFF = `diff --git a/oldfile.ts b/oldfile.ts
deleted file mode 100644
index 1234567..0000000
--- a/oldfile.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-const legacy = true;
-export { legacy };
`;

describe("parseDiff", () => {
  it.each(["-- comment", "++ marker"])(
    "preserves hunk content resembling patch headers: %s",
    (content) => {
      const files = parseDiff(`diff --git a/example.txt b/example.txt
index 1234567..abcdefg 100644
--- a/example.txt
+++ b/example.txt
@@ -1 +1 @@
-${content} before
+${content} after
`);

      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({
        path: "example.txt",
        isNew: false,
        isDeleted: false,
        additions: 1,
        deletions: 1,
      });
      expect(files[0].hunks[0].lines).toEqual([
        { type: "header", content: "@@ -1 +1 @@" },
        { type: "remove", content: `${content} before` },
        { type: "add", content: `${content} after` },
      ]);
    },
  );

  it("decodes quoted Git patch paths before matching files", () => {
    const files = parseDiff(
      [
        'diff --git "a/report \\"draft\\".txt" "b/report \\"draft\\".txt"',
        "index 1234567..abcdefg 100644",
        '--- "a/report \\"draft\\".txt"',
        '+++ "b/report \\"draft\\".txt"',
        "@@ -1 +1 @@",
        "-before",
        "+after",
        "",
      ].join("\n"),
    );

    expect(files).toEqual([
      {
        path: 'report "draft".txt',
        isNew: false,
        isDeleted: false,
        additions: 1,
        deletions: 1,
        hunks: [
          {
            oldStart: 1,
            oldCount: 1,
            newStart: 1,
            newCount: 1,
            lines: [
              { type: "header", content: "@@ -1 +1 @@" },
              { type: "remove", content: "before" },
              { type: "add", content: "after" },
            ],
          },
        ],
      },
    ]);
  });

  it.each([
    ["tab\\tname.txt", "tab\tname.txt"],
    ["line\\nname.txt", "line\nname.txt"],
    ["back\\\\slash.txt", "back\\slash.txt"],
    ["bell\\aname.txt", "bell\u0007name.txt"],
    ["vertical\\vname.txt", "vertical\u000bname.txt"],
    ["\\346\\265\\213\\350\\257\\225.txt", "测试.txt"],
    ['测试 \\"draft\\".txt', '测试 "draft".txt'],
  ])("decodes C-quoted path %s without changing its diff lines", (encoded, path) => {
    const files = parseDiff(
      [
        'diff --git "a/' + encoded + '" "b/' + encoded + '"',
        "index 1234567..abcdefg 100644",
        '--- "a/' + encoded + '"',
        '+++ "b/' + encoded + '"',
        "@@ -1 +1 @@",
        "-before",
        "+after",
        "",
      ].join("\n"),
    );

    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path, additions: 1, deletions: 1 });
    expect(files[0].hunks[0].lines).toEqual([
      { type: "header", content: "@@ -1 +1 @@" },
      { type: "remove", content: "before" },
      { type: "add", content: "after" },
    ]);
  });

  it.each([
    ['"a/old \\"draft\\".txt" b/new with spaces.txt', "new with spaces.txt"],
    ['a/old with spaces.txt "b/new \\"draft\\".txt"', 'new "draft".txt'],
    ['"report \\"draft\\".txt" "report \\"draft\\".txt"', 'report "draft".txt'],
  ])("reads quoted paths from header-only patches: %s", (header, path) => {
    expect(parseDiff("diff --git " + header + "\nsimilarity index 100%\n")).toEqual([
      { path, isNew: false, isDeleted: false, additions: 0, deletions: 0, hunks: [] },
    ]);
  });

  it("parses a simple diff with one hunk", () => {
    const files = parseDiff(SIMPLE_DIFF);

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("example.ts");
    expect(files[0].isNew).toBe(false);
    expect(files[0].isDeleted).toBe(false);
    expect(files[0].additions).toBe(1);
    expect(files[0].deletions).toBe(1);
    expect(files[0].hunks).toHaveLength(1);

    const hunk = files[0].hunks[0];
    expect(hunk.oldStart).toBe(1);
    expect(hunk.oldCount).toBe(5);
    expect(hunk.newStart).toBe(1);
    expect(hunk.newCount).toBe(5);

    // Header + content lines
    expect(hunk.lines[0].type).toBe("header");
    expect(hunk.lines[1].type).toBe("context");
    expect(hunk.lines[1].content).toBe("const foo = 1;");
    expect(hunk.lines[2].type).toBe("remove");
    expect(hunk.lines[2].content).toBe("const bar = 2;");
    expect(hunk.lines[3].type).toBe("add");
    expect(hunk.lines[3].content).toBe("const bar = 3;");
  });

  it("parses no-prefix git diff headers", () => {
    const files = parseDiff(
      SIMPLE_DIFF.replace("a/example.ts b/example.ts", "example.ts example.ts")
        .replace("--- a/example.ts", "--- example.ts")
        .replace("+++ b/example.ts", "+++ example.ts"),
    );

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("example.ts");
    expect(files[0].additions).toBe(1);
    expect(files[0].deletions).toBe(1);
    expect(files[0].hunks).toHaveLength(1);
  });

  it("parses paths with spaces", () => {
    const files = parseDiff(SIMPLE_DIFF.replaceAll("example.ts", "file with space.ts"));

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("file with space.ts");
    expect(files[0].hunks).toHaveLength(1);
  });

  it("parses no-prefix paths with spaces", () => {
    const files = parseDiff(
      SIMPLE_DIFF.replaceAll("example.ts", "file with space.ts")
        .replace(
          "a/file with space.ts b/file with space.ts",
          "file with space.ts file with space.ts",
        )
        .replace("--- a/file with space.ts", "--- file with space.ts")
        .replace("+++ b/file with space.ts", "+++ file with space.ts"),
    );

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("file with space.ts");
    expect(files[0].hunks).toHaveLength(1);
  });

  it("preserves no-prefix paths that start with a or b", () => {
    const files = parseDiff(
      `${SIMPLE_DIFF.replace(
        "diff --git a/example.ts b/example.ts",
        "diff --git a/example.ts a/example.ts",
      ).replace("--- a/example.ts\n+++ b/example.ts", "--- a/example.ts\n+++ a/example.ts")}
${SIMPLE_DIFF.replaceAll("example.ts", "other.ts")
  .replace("diff --git a/other.ts b/other.ts", "diff --git b/other.ts b/other.ts")
  .replace("--- a/other.ts\n+++ b/other.ts", "--- b/other.ts\n+++ b/other.ts")}`,
    );

    expect(files.map((file) => file.path)).toEqual(["a/example.ts", "b/other.ts"]);
  });

  it("parses a diff with multiple hunks", () => {
    const files = parseDiff(MULTI_HUNK_DIFF);

    expect(files).toHaveLength(1);
    expect(files[0].hunks).toHaveLength(2);

    expect(files[0].hunks[0].oldStart).toBe(1);
    expect(files[0].hunks[0].newStart).toBe(1);

    expect(files[0].hunks[1].oldStart).toBe(10);
    expect(files[0].hunks[1].newStart).toBe(10);
  });

  it("parses a new file diff", () => {
    const files = parseDiff(NEW_FILE_DIFF);

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("newfile.ts");
    expect(files[0].isNew).toBe(true);
    expect(files[0].isDeleted).toBe(false);
    expect(files[0].additions).toBe(3);
    expect(files[0].deletions).toBe(0);
  });

  it("parses a deleted file diff", () => {
    const files = parseDiff(DELETED_FILE_DIFF);

    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("oldfile.ts");
    expect(files[0].isNew).toBe(false);
    expect(files[0].isDeleted).toBe(true);
    expect(files[0].additions).toBe(0);
    expect(files[0].deletions).toBe(2);
  });

  it("returns empty array for empty input", () => {
    expect(parseDiff("")).toEqual([]);
    expect(parseDiff("   ")).toEqual([]);
  });
});
