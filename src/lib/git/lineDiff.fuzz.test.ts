import { expect, it } from "vitest";
import { runSeeded } from "../../test/prng";
import { diffLines, parseUnifiedDiff } from "./lineDiff";

function checkDiff(prev: string, next: string) {
  const linesOf = (s: string) => (s ? s.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : []);
  const before = linesOf(prev);
  const after: string[] = [];
  const diff = diffLines(prev, next);
  let cursor = 0;
  let removed = 0;
  for (const line of diff.lines) {
    if (line.kind === "gap") {
      after.push(...before.slice(cursor, cursor + line.count));
      cursor += line.count;
    } else if (line.kind !== "note") {
      if (line.segments && line.segments.map((s) => s.text).join("") !== line.text)
        throw new Error("Inline segments lost text");
      if (line.kind !== "add") {
        if (before[cursor++] !== line.text) throw new Error(`Wrong source line ${cursor}`);
      }
      if (line.kind === "remove") removed++;
      else after.push(line.text);
    }
  }
  expect(removed).toBe(diff.removed);
  expect(cursor).toBe(diff.added || diff.removed ? before.length : 0);
  expect(after.length - cursor + removed).toBe(diff.added);
  expect(cursor || diff.added ? after : before).toEqual(linesOf(next));
}

it("replays folded and inline changes against the original logical lines", () =>
  runSeeded("line diff", 0xac19, (rng) => {
    expect.hasAssertions();
    const text = () =>
      Array.from(
        { length: rng.int(25) },
        () =>
          rng.pick(["", "x", "🦊", "a\ud800", "字", "\0", "same text 1", "same text 2"]) +
          rng.pick(["\r", "\r\n", "\n", ""]),
      ).join("");
    for (let i = 0; i < 200; i++) {
      const prefix = text();
      const suffix = text();
      checkDiff(prefix + text() + suffix, prefix + text() + suffix);
    }
    const block = "🦊\n".repeat(5000);
    checkDiff(block, block);
    checkDiff(block, block + "x");
    checkDiff(block, "y\n".repeat(5000));
  }));

it("keeps hunk cursors finite and monotonic through noisy and truncated patches", () =>
  runSeeded("unified diff", 0x7a2d, (rng) => {
    for (let i = 0; i < 240; i++) {
      const chunk = () => String.fromCharCode(rng.int(65536)).repeat(rng.int(15));
      const patch = Array.from(
        { length: 20 },
        () =>
          rng.pick([
            "@@ -2,3 +5,1 @@",
            "@@ -1,",
            "@@ -0,0 +1 @@",
            "Binary files a and b differ",
            "@@ -" + "9".repeat(rng.int(400)) + " +1 @@",
            "+",
            "-",
            " ",
            "\\ No newline at end of file",
            "",
          ]) + chunk(),
      ).join(rng.pick(["\n", "\r\n"]));
      let old = 1;
      let next = 1;
      for (const line of parseUnifiedDiff(patch.slice(0, rng.int(patch.length + 1))).lines) {
        if (line.kind === "note") {
          old = next = 1;
          continue;
        }
        const span = line.kind === "gap" ? line.count : 1;
        expect(
          span > 0 && Number.isSafeInteger(old + span) && Number.isSafeInteger(next + span),
        ).toBe(true);
        if (line.kind !== "add") old += span;
        if (line.kind !== "remove") next += span;
      }
    }
  }));

it("does not turn an overflowing hunk start into an infinite gap", () => {
  const header = `@@ -${"9".repeat(310)} +1 @@`;
  expect(parseUnifiedDiff(header).lines).toEqual([{ kind: "note", text: header }]);
});
