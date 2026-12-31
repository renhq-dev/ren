import { isFenceClose, isPartialFenceClose, matchFenceOpen } from "./segments";

export const PENDING_LINK_HREF = "#ren-pending-link";

const MARKER_ONLY_RE = /^ {0,3}(?:[-+*_=~`>#\s]+|[>\s]*\d{1,9}[.)]?\s*)$/;
const PARTIAL_TASK_RE = /^[>\s]*(?:[-+*]|\d{1,9}[.)])[ \t]+\[[ xX]?\]?[ \t]*$/;
const BLOCK_PREFIX_RE =
  /^(?: {0,3}>[ \t]?)*[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?(?:#{1,6}[ \t]+)?/;
const EMPTY_BODY_RE = /^[\s*_~#]*$/;
const PARTIAL_DEFINITION_RE =
  /^ {0,3}\[[^[\]]+\]:\s*(?:<[^<>]*|(?:<[^<>]*>|[^\s<]\S*)(?:\s+(?:"[^"]*(?:"\s*)?|'[^']*(?:'\s*)?|\([^()]*(?:\)\s*)?)?)?)?$/;
const PARTIAL_TAG_RE =
  /^<(?:\/|\/?[a-z][\w:-]*(?:\s+[\w:@.-]+=(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))*(?:\s+(?:[\w:@.-]+(?:=(?:"[^"]*|'[^']*)?|\/)?)?|\s*\/)?)?$/i;
const ESCAPE_RE = /\\(?:\S|$)/g;
const FILE_LABEL_PREFIXES = ["/", "file://", "sandbox:/"];
const PIPE_ROW_RE = /^ {0,3}\|/;
const EMPTY_ROW_RE = /^ {0,3}\|\s*$/;
const DELIMITER_CELL_RE = /^\s*:?-+:?\s*$/;
const DELIMITER_PREFIX_RE = /^ {0,3}\|[\s:|-]*$/;
const BARE_URL_LINE_RE = /^<?(?:https?:\/\/|www\.)\S*$/i;
const URL_START_RE = /^(?:https?:\/\/|www\.)/i;
const URL_TRAILING_RE = /[?!.,:*_~]/;
const PUNCT_RE = /[\p{P}\p{S}]/u;
const URL_PREFIXES = ["https://", "http://", "www."];
const CONTAINER_PREFIX_RE = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t])))*[ \t]*/;

const isSpace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);
const isPunct = (ch: string | undefined) => ch !== undefined && PUNCT_RE.test(ch);

function runLength(text: string, at: number, ch: string): number {
  let end = at;
  while (text[end] === ch) end++;
  return end - at;
}

function findCodeClose(text: string, from: number, len: number): number {
  const runs = /`+/g;
  runs.lastIndex = from;
  for (const match of text.matchAll(runs)) {
    if (match[0].length === len) return match.index;
  }
  return -1;
}

function findDestinationEnd(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "(") depth++;
    else if (text[i] === ")" && depth-- === 0) return i;
  }
  return -1;
}

function buildBracketCloseMap(text: string): Map<number, number> {
  const lastBacktickRun = new Map<number, number>();
  for (const match of text.matchAll(/`+/g)) lastBacktickRun.set(match[0].length, match.index);

  const map = new Map<number, number>();
  const stack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") i++;
    else if (ch === "`") {
      const run = runLength(text, i, "`");
      if ((lastBacktickRun.get(run) ?? -1) > i) {
        i = findCodeClose(text, i + run, run) + run - 1;
      } else {
        stack.length = 0;
        i += run - 1;
      }
    } else if (ch === "[") stack.push(i);
    else if (ch === "]") {
      const open = stack.pop();
      if (open === undefined) continue;
      map.set(open, i);
      if (stack.length || text[i + 1] !== "(") continue;
      i = findDestinationEnd(text, i + 2);
      if (i === -1) break;
    }
  }
  return map;
}

function isFileLabel(text: string, start: number, end: number, closed: boolean): boolean {
  let from = start;
  while (from < end && /\s/.test(text.charAt(from))) from++;
  const head = text.slice(from, Math.min(end, from + 10)).toLowerCase();
  return FILE_LABEL_PREFIXES.some(
    (prefix) => head.startsWith(prefix) || (!closed && prefix.startsWith(head)),
  );
}

type Link =
  | { kind: "open" }
  | { kind: "partial"; labelEnd: number; pending: boolean }
  | { kind: "copy"; end: number };

function readLink(line: string, at: number, closes: Map<number, number>): Link {
  const labelEnd = closes.get(line.indexOf("[", at));
  if (labelEnd === undefined) return { kind: "open" };
  const after = line.at(labelEnd + 1);
  if (after === undefined) return { kind: "partial", labelEnd, pending: false };
  if (after !== "(") return { kind: "copy", end: at + 1 };
  const close = findDestinationEnd(line, labelEnd + 2);
  return close === -1
    ? { kind: "partial", labelEnd, pending: true }
    : { kind: "copy", end: close + 1 };
}

type Marker = "*" | "_" | "~";

function flanks(inner: string | undefined, outer: string | undefined): boolean {
  return !isSpace(inner) && (!isPunct(inner) || isSpace(outer) || isPunct(outer));
}

function completeInline(line: string): string {
  const open: { ch: Marker; marker: string }[] = [];
  const counts = { "*": 0, _: 0, "~": 0 };
  let bracketCloses: Map<number, number> | undefined;
  let trimmedEnd: number | undefined;
  let openedAt = -1;
  let out = "";

  function consumeMarker(ch: Marker, at: number, end: number): boolean {
    const run = end - at;
    const prev = line[at - 1];
    const next = line.at(end);
    const partialStrike = ch === "~" && run === 1 && !next;
    if (ch === "~" && run !== 2 && !partialStrike) return true;
    const left = flanks(next, prev);
    const right = flanks(prev, next);
    const canClose = partialStrike || (right && (ch !== "_" || !left || isPunct(next)));
    if (canClose && counts[ch]) {
      let remaining = run;
      while (remaining > 0 && counts[ch]) {
        const top = open.pop();
        if (!top) break;
        counts[top.ch]--;
        if (top.ch === ch) remaining -= top.marker.length;
      }
      if (!next && remaining < 0) out += ch.repeat(-remaining);
      return true;
    }
    if (!next) return false;
    if (left && (ch !== "_" || !right || isPunct(prev))) {
      open.push({ ch, marker: ch.repeat(Math.min(run, 3)) });
      counts[ch]++;
      openedAt = out.length + run;
    }
    return true;
  }

  for (let i = 0; i < line.length;) {
    const ch = line[i];
    const prev = line[i - 1];
    let end = i + 1;
    if (ch === "\\") end++;
    else if (ch === "`") {
      const run = runLength(line, i, "`");
      const close = findCodeClose(line, i + run, run);
      if (close === -1) {
        if (line.slice(i + run).trim()) out += line.slice(i) + "`".repeat(run);
        break;
      }
      end = close + run;
    } else if (ch === "!" && end === line.length && isSpace(prev)) break;
    else if (ch === "[" || (ch === "!" && line[end] === "[")) {
      bracketCloses ??= buildBracketCloseMap(line);
      const link = readLink(line, i, bracketCloses);
      if (link.kind === "open") {
        trimmedEnd ??= line.trimEnd().length;
        if (ch === "!" || isFileLabel(line, end, trimmedEnd, false)) break;
        i = end;
        continue;
      }
      if (link.kind === "partial") {
        if (ch === "!" || isFileLabel(line, end, link.labelEnd, true)) break;
        const label = line.slice(end, link.labelEnd);
        out += link.pending ? `[${label}](${PENDING_LINK_HREF})` : label;
        break;
      }
      end = link.end;
    } else if (ch === "<" && PARTIAL_TAG_RE.test(line.slice(i))) break;
    else if (ch === "*" || ch === "_" || ch === "~") {
      end = i + runLength(line, i, ch);
      if (!consumeMarker(ch, i, end)) break;
    } else if (isSpace(prev) || prev === "(" || prev === "<") {
      const url = URL_START_RE.exec(line.slice(i, i + 8));
      if (url) {
        const start = i + url[0].length;
        end = start;
        while (end < line.length && !/[\s<]/.test(line.charAt(end))) end++;
        while (end > start && URL_TRAILING_RE.test(line.charAt(end - 1))) end--;
      }
    }
    out += line.slice(i, end);
    i = end;
  }
  while (out.length === openedAt && open.length) {
    const top = open.pop();
    if (!top) break;
    out = out.slice(0, -top.marker.length);
    if (out.endsWith(open.at(-1)?.marker ?? "")) openedAt = out.length;
  }
  if (!open.length) return out;
  const suffix = open
    .reverse()
    .map(({ marker }) => marker)
    .join("");
  return out.trimEnd() + suffix;
}

function splitCells(row: string): string[] {
  let cells = row.trim();
  if (cells.startsWith("|")) cells = cells.slice(1);
  if (cells.endsWith("|")) cells = cells.slice(0, -1);
  return cells.split("|");
}

function isDelimiterRow(row: string, columns: number): boolean {
  const cells = splitCells(row);
  return cells.length === columns && cells.every((cell) => DELIMITER_CELL_RE.test(cell));
}

function holdsTableStart(lines: readonly string[], active: boolean): number | null {
  const end = active ? lines.length : lines.length - 1;
  let start = end;
  while (start > 0 && PIPE_ROW_RE.test(lines[start - 1] ?? "")) start--;
  const rows = end - start;
  if (rows === 1) return start;
  if (rows === 2 && active) {
    const header = lines[start] ?? "";
    const delimiter = lines[start + 1] ?? "";
    const columns = splitCells(header).length;
    if (DELIMITER_PREFIX_RE.test(delimiter) && !isDelimiterRow(delimiter, columns)) return start;
  }
  return null;
}

function isHeldLine(line: string): boolean {
  const trimmed = line.trim();
  if (MARKER_ONLY_RE.test(line) || PARTIAL_TASK_RE.test(line) || EMPTY_ROW_RE.test(line))
    return true;
  if (PARTIAL_DEFINITION_RE.test(line.replace(ESCAPE_RE, "_"))) return true;
  if (BARE_URL_LINE_RE.test(trimmed)) return true;
  const bare = trimmed.replace(/^</, "");
  if (bare && URL_PREFIXES.some((prefix) => prefix.startsWith(bare.toLowerCase()))) return true;
  if (!trimmed.startsWith("[") && !trimmed.startsWith("![")) return false;
  return readLink(trimmed, 0, buildBracketCloseMap(trimmed)).kind !== "copy";
}

function fenceLine(line: string): string {
  return line.slice(CONTAINER_PREFIX_RE.exec(line)?.[0].length ?? 0);
}

function completeFence(lines: readonly string[]): string | null {
  let open: { char: string; len: number; line: number } | null = null;
  let closedLast = false;
  for (const [index, rawLine] of lines.entries()) {
    const line = fenceLine(rawLine);
    if (!open) {
      const fence = matchFenceOpen(line);
      if (fence) open = { char: fence.char, len: fence.len, line: index };
    } else if (isFenceClose(line, open.char, open.len)) {
      open = null;
      closedLast = index === lines.length - 1;
    }
  }
  if (!open) return closedLast ? lines.join("\n") : null;
  if (open.line === lines.length - 1) {
    return completeStreamingMarkdown(lines.slice(0, -1).join("\n") + (open.line > 0 ? "\n" : ""));
  }
  const partialClose = isPartialFenceClose(
    fenceLine(lines[lines.length - 1] ?? ""),
    open.char,
    open.len,
  );
  return (partialClose ? lines.slice(0, -1) : lines).join("\n");
}

export function completeStreamingMarkdown(text: string): string {
  if (!text) return text;
  const lines = text.split("\n");
  const fenced = completeFence(lines);
  if (fenced !== null) return fenced;

  const last = lines[lines.length - 1] ?? "";
  const keepLines = (count: number) => lines.slice(0, count).join("\n") + (count > 0 ? "\n" : "");

  const tableStart = holdsTableStart(lines, last !== "");
  if (tableStart !== null) return keepLines(tableStart);
  if (!last.trim()) return text;
  const head = text.slice(0, -last.length);
  if (isHeldLine(last)) return head;
  if (PIPE_ROW_RE.test(last)) {
    const cell = last.lastIndexOf("|") + 1;
    return head + last.slice(0, cell) + completeInline(last.slice(cell));
  }
  const prefix = BLOCK_PREFIX_RE.exec(last)?.[0] ?? "";
  const body = completeInline(last.slice(prefix.length));
  return EMPTY_BODY_RE.test(body) ? head : head + prefix + body;
}
