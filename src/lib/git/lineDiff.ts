import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

interface DiffSegment {
  text: string;
  changed: boolean;
}

export type DiffLine =
  | { kind: "context" | "add" | "remove" | "note"; text: string; segments?: DiffSegment[] }
  | { kind: "gap"; count: number };

export interface LineDiff {
  added: number;
  removed: number;
  lines: DiffLine[];
}

type ChangedLine = Exclude<DiffLine, { kind: "gap" }>;

const CONTEXT_LINES = 3;
const MAX_EDITS = 3000;
const MAX_INLINE_LENGTH = 800;
const MAX_INLINE_RUN = 64;
const MAX_INLINE_PAIRS = 500;
const MAX_TOKEN_EDITS = 64;
const MIN_OVERLAP = 0.4;
export const HUNK_HEADER = /^@@ -(\d{1,15})(?:,(\d{1,15}))? \+(\d{1,15})(?:,(\d{1,15}))? @@/;

export function splitLines(text: string): string[] {
  return text ? text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
}

function toLines(kind: ChangedLine["kind"], texts: readonly string[]): ChangedLine[] {
  return texts.map((text) => ({ kind, text }));
}

function alignLines(
  before: readonly string[],
  after: readonly string[],
  maxEdits = MAX_EDITS,
): ChangedLine[] {
  const replaced = [...toLines("remove", before), ...toLines("add", after)];
  if (before.length === 0 || after.length === 0) return replaced;
  if (Math.abs(before.length - after.length) > maxEdits) return replaced;
  const limit = Math.min(before.length + after.length, maxEdits);
  const origin = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  const rounds: Int32Array[] = [];
  const stepsDown = (frontier: Int32Array, center: number, k: number, edits: number) =>
    k === -edits ||
    (k !== edits && (frontier[center + k - 1] ?? 0) < (frontier[center + k + 1] ?? 0));

  const isAligned = () => {
    for (let edits = 0; edits <= limit; edits++) {
      rounds.push(furthest.slice(origin - edits - 1, origin + edits + 2));
      for (let k = -edits; k <= edits; k += 2) {
        let x = stepsDown(furthest, origin, k, edits)
          ? (furthest[origin + k + 1] ?? 0)
          : (furthest[origin + k - 1] ?? 0) + 1;
        while (x < before.length && x - k < after.length && before[x] === after[x - k]) x++;
        furthest[origin + k] = x;
        if (x >= before.length && x - k >= after.length) return true;
      }
    }
    return false;
  };
  if (!isAligned()) return replaced;

  const lines: ChangedLine[] = [];
  let x = before.length;
  let y = after.length;
  for (let edits = rounds.length - 1; edits >= 0; edits--) {
    const round = rounds[edits];
    if (!round) continue;
    const down = stepsDown(round, edits + 1, x - y, edits);
    const startX = (round[edits + 1 + x - y + (down ? 1 : -1)] ?? 0) + (down ? 0 : 1);
    while (x > startX) {
      lines.push({ kind: "context", text: before[--x] ?? "" });
      y--;
    }
    if (edits > 0) {
      lines.push(
        down
          ? { kind: "add", text: after[--y] ?? "" }
          : { kind: "remove", text: before[--x] ?? "" },
      );
    }
  }
  return groupChanges(lines.reverse());
}

function groupChanges(lines: readonly ChangedLine[]): ChangedLine[] {
  const grouped: ChangedLine[] = [];
  let added: ChangedLine[] = [];
  for (const line of lines) {
    if (line.kind === "add") {
      added.push(line);
      continue;
    }
    if (line.kind === "context") {
      grouped.push(...added);
      added = [];
    }
    grouped.push(line);
  }
  return [...grouped, ...added];
}

function foldContext(lines: readonly ChangedLine[]): DiffLine[] {
  const folded: DiffLine[] = [];
  let start = 0;
  while (start < lines.length) {
    const current = lines[start];
    if (current?.kind !== "context") {
      if (current) folded.push(current);
      start++;
      continue;
    }
    let end = start;
    while (end < lines.length && lines[end]?.kind === "context") end++;
    const head = start === 0 ? 0 : CONTEXT_LINES;
    const tail = end === lines.length ? 0 : CONTEXT_LINES;
    const hidden = end - start - head - tail;
    if (hidden > 1) {
      folded.push(
        ...lines.slice(start, start + head),
        { kind: "gap", count: hidden },
        ...lines.slice(end - tail, end),
      );
    } else {
      folded.push(...lines.slice(start, end));
    }
    start = end;
  }
  return folded;
}

function segmentsFor(tokens: ChangedLine[], side: "remove" | "add"): DiffSegment[] {
  const segments: DiffSegment[] = [];
  for (const token of tokens) {
    if (token.kind !== "context" && token.kind !== side) continue;
    const changed = token.kind === side;
    const last = segments.at(-1);
    if (last?.changed === changed) last.text += token.text;
    else segments.push({ text: token.text, changed });
  }
  return segments;
}

const tokenize = (text: string) => text.match(/[\p{ID_Continue}$]+|\s+|./gu) ?? [];

export function markInlineChanges(lines: readonly DiffLine[]): void {
  let remaining = MAX_INLINE_PAIRS;
  for (let i = 0; i < lines.length && remaining > 0;) {
    if (lines[i]?.kind !== "remove") {
      i++;
      continue;
    }
    const start = i;
    while (lines[i]?.kind === "remove") i++;
    const middle = i;
    while (lines[i]?.kind === "add") i++;
    if (Math.max(middle - start, i - middle) > MAX_INLINE_RUN) continue;

    const pairs = Math.min(middle - start, i - middle, remaining);
    remaining -= pairs;
    for (let j = 0; j < pairs; j++) {
      const before = lines[start + j];
      const after = lines[middle + j];
      if (before?.kind !== "remove" || after?.kind !== "add") continue;
      const length = Math.max(before.text.length, after.text.length);
      if (length > MAX_INLINE_LENGTH || before.text === after.text) continue;
      const tokens = alignLines(tokenize(before.text), tokenize(after.text), MAX_TOKEN_EDITS);
      let common = 0;
      for (const token of tokens) {
        if (token.kind === "context") common += token.text.length;
      }
      if (common < MIN_OVERLAP * length) continue;
      before.segments = segmentsFor(tokens, "remove");
      after.segments = segmentsFor(tokens, "add");
    }
  }
}

function countChanges(lines: DiffLine[]): LineDiff {
  markInlineChanges(lines);
  return {
    added: lines.filter((line) => line.kind === "add").length,
    removed: lines.filter((line) => line.kind === "remove").length,
    lines,
  };
}

export function countDiffLines(
  oldText: string,
  newText: string,
): { added: number; removed: number } {
  if (oldText === newText) return { added: 0, removed: 0 };
  const before = splitLines(oldText);
  const after = splitLines(newText);
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shortest - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const m = before.length - head - tail;
  const n = after.length - head - tail;
  if (m === 0 || n === 0) return { added: n, removed: m };
  if (Math.abs(m - n) > MAX_EDITS) return { added: n, removed: m };

  const limit = Math.min(m + n, MAX_EDITS);
  const origin = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  for (let edits = 0; edits <= limit; edits++) {
    for (let k = -edits; k <= edits; k += 2) {
      const down =
        k === -edits ||
        (k !== edits && (furthest[origin + k - 1] ?? 0) < (furthest[origin + k + 1] ?? 0));
      let x = down ? (furthest[origin + k + 1] ?? 0) : (furthest[origin + k - 1] ?? 0) + 1;
      while (x < m && x - k < n && before[head + x] === after[head + x - k]) x++;
      furthest[origin + k] = x;
      if (x >= m && x - k >= n) {
        return { added: (edits + (n - m)) / 2, removed: (edits - (n - m)) / 2 };
      }
    }
  }
  return { added: n, removed: m };
}

export function diffLines(
  oldText: string,
  newText: string,
  translator: Translator = i18n(),
): LineDiff {
  if (oldText === newText) return { added: 0, removed: 0, lines: [] };
  const before = splitLines(oldText);
  const after = splitLines(newText);
  if (before.length === after.length && before.every((line, i) => line === after[i])) {
    const lines: DiffLine[] = [
      { kind: "note", text: translator.t("git.diff.onlyLineEndingsChanged") },
    ];
    return { added: 0, removed: 0, lines };
  }
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shortest - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return countChanges(
    foldContext([
      ...toLines("context", before.slice(0, head)),
      ...alignLines(
        before.slice(head, before.length - tail),
        after.slice(head, after.length - tail),
      ),
      ...toLines("context", before.slice(before.length - tail)),
    ]),
  );
}

export function parseUnifiedDiff(diff: string): LineDiff {
  const lines: DiffLine[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  let nextOldLine = 1;
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      oldLeft = Number(hunk.at(2) ?? 1);
      const start = Number(hunk[1]) + (oldLeft === 0 ? 1 : 0);
      newLeft = Number(hunk.at(4) ?? 1);
      if (start > nextOldLine) lines.push({ kind: "gap", count: start - nextOldLine });
      nextOldLine = start + oldLeft;
    } else if (line.startsWith("\\ ")) {
      lines.push({ kind: "note", text: line.slice(2) });
    } else if (oldLeft > 0 || newLeft > 0) {
      const sign = line[0];
      if (sign !== "+") oldLeft--;
      if (sign !== "-") newLeft--;
      const kind = sign === "+" ? "add" : sign === "-" ? "remove" : "context";
      lines.push({ kind, text: line.slice(1) });
    } else {
      lines.push({ kind: "note", text: line });
      nextOldLine = 1;
    }
  }
  return countChanges(lines);
}
