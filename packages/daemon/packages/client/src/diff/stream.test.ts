import { expect, test } from "vitest";
import { DiffStream } from "./stream.js";
import { DiffOpcode, type DiffBegin } from "@ren/protocol/binary-frames/index";
import type { DiffState } from "./index.js";
const entry = {
  path: "a.ts",
  oldPath: null,
  change: "modified" as const,
  content: "text" as const,
  additions: 1,
  deletions: 0,
  body: true,
};
const begin = (revision: number, baseRevision = 0): DiffBegin => ({
  opcode: DiffOpcode.Begin,
  slot: 0,
  revision,
  baseRevision,
  baseSha: "a",
  headSha: "b",
  mergeBaseSha: "",
  entries: [entry],
});
const end = (revision: number) =>
  ({
    opcode: DiffOpcode.End,
    slot: 0,
    revision,
    diffTooLarge: false,
    omitted: [],
    error: null,
  }) as const;
test("publishes the initial tree, commits on End and buffers refreshes with stable equal files", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state));
  stream.receive(begin(1));
  expect(states[0]).toMatchObject({ phase: "loading", entries: [{ path: "a.ts" }] });
  stream.receive({
    opcode: DiffOpcode.Bodies,
    slot: 0,
    revision: 1,
    files: [{ path: "a.ts", hunks: [] }],
  });
  expect(states).toHaveLength(1);
  stream.receive(end(1));
  const ready = states[1];
  if (ready.phase !== "ready") throw new Error("Expected ready");
  stream.receive(begin(2, 1));
  stream.receive({
    opcode: DiffOpcode.Bodies,
    slot: 0,
    revision: 2,
    files: [{ path: "a.ts", hunks: [] }],
  });
  expect(states).toHaveLength(2);
  stream.receive(end(2));
  const refreshed = states[2];
  if (refreshed.phase !== "ready") throw new Error("Expected ready");
  expect(refreshed.files[0]).toBe(ready.files[0]);
});
test("superseded and stale frames cannot leave the client loading; End is authoritative", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((s) => states.push(s));
  stream.receive(begin(1));
  stream.receive(begin(2));
  stream.receive(end(1));
  expect(() => stream.receive(end(2))).toThrow(/Missing/);
  stream.receive(begin(3));
  stream.receive({ ...end(3), error: { code: "REF_NOT_FOUND", message: "gone" } });
  expect(states.at(-1)).toMatchObject({ phase: "error", error: { code: "REF_NOT_FOUND" } });
  stream.receive({ ...begin(4), entries: [] });
  stream.receive(end(4));
  expect(states.at(-1)).toMatchObject({ phase: "ready", files: [] });
});
test("unchanged entries retain hunks, omissions override cache, removed paths disappear", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((s) => states.push(s));
  stream.receive(begin(1));
  stream.receive({ ...end(1), omitted: ["a.ts"], diffTooLarge: true });
  stream.receive({ ...begin(2, 1), entries: [{ ...entry, body: false }] });
  stream.receive(end(2));
  expect(states.at(-1)).toMatchObject({ phase: "ready", files: [{ status: "too_large" }] });
  stream.receive({ ...begin(3, 2), entries: [] });
  stream.receive(end(3));
  expect(states.at(-1)).toMatchObject({ phase: "ready", files: [] });
});
test("summary-only stream commits bodyless entries on initial and refreshed revisions", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((s) => states.push(s), { includeBodies: false });
  const summaryEntry = { ...entry, body: false, additions: 4, deletions: 2 };
  stream.receive({ ...begin(1, 0), entries: [summaryEntry] });
  stream.receive(end(1));
  const first = states.at(-1);
  if (!first || first.phase !== "ready") throw new Error("Expected ready");
  expect(first.files).toEqual([
    {
      path: "a.ts",
      isNew: false,
      isDeleted: false,
      additions: 4,
      deletions: 2,
      hunks: [],
      status: "ok",
    },
  ]);
  stream.receive({ ...begin(2, 0), entries: [summaryEntry] });
  stream.receive(end(2));
  const second = states.at(-1);
  if (!second || second.phase !== "ready") throw new Error("Expected ready");
  expect(second.files[0]).toBe(first.files[0]);
  stream.receive({ ...begin(3, 0), entries: [{ ...summaryEntry, additions: 5 }] });
  stream.receive(end(3));
  const third = states.at(-1);
  if (!third || third.phase !== "ready") throw new Error("Expected ready");
  expect(third.files[0]).not.toBe(second.files[0]);
  expect(third.files[0]?.additions).toBe(5);
});
test("reuses files with structurally equal hunks and replaces files when hunk headers or lines differ", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((s) => states.push(s));
  const deliver = (
    revision: number,
    baseRevision: number,
    hunks: Array<{
      oldStart: number;
      oldCount: number;
      newStart: number;
      newCount: number;
      lines: Array<{ type: "context" | "add" | "remove" | "header"; content: string }>;
    }>,
  ) => {
    stream.receive(begin(revision, baseRevision));
    stream.receive({
      opcode: DiffOpcode.Bodies,
      slot: 0,
      revision,
      files: [{ path: "a.ts", hunks }],
    });
    stream.receive(end(revision));
    const latest = states.at(-1);
    if (!latest || latest.phase !== "ready") throw new Error("Expected ready");
    return latest.files[0];
  };
  const baseHunks = [
    {
      oldStart: 1,
      oldCount: 2,
      newStart: 1,
      newCount: 2,
      lines: [
        { type: "context" as const, content: "const a = 1;" },
        { type: "add" as const, content: "const b = 2;" },
      ],
    },
  ];
  const r1 = deliver(1, 0, baseHunks);
  const r2 = deliver(2, 1, [
    {
      oldStart: 1,
      oldCount: 2,
      newStart: 1,
      newCount: 2,
      lines: [
        { type: "context", content: "const a = 1;" },
        { type: "add", content: "const b = 2;" },
      ],
    },
  ]);
  expect(r2).toBe(r1);
  const r3 = deliver(3, 2, [{ ...baseHunks[0], newStart: 2 }]);
  expect(r3).not.toBe(r2);
  const r4 = deliver(4, 3, [
    {
      ...baseHunks[0],
      newStart: 2,
      lines: [
        { type: "context", content: "const a = 1;" },
        { type: "remove", content: "const b = 2;" },
      ],
    },
  ]);
  expect(r4).not.toBe(r3);
  const r5 = deliver(5, 4, [
    {
      ...baseHunks[0],
      newStart: 2,
      lines: [
        { type: "context", content: "const a = 1;" },
        { type: "remove", content: "const b = 3;" },
      ],
    },
  ]);
  expect(r5).not.toBe(r4);
});
