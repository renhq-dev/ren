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
  for (let i = from; i < text.length;) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    const run = runLength(text, i, "`");
    if (run === len) return i;
    i += run;
  }
  return -1;
}

function findBracketClose(text: string, from: number, open: string, close: string): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (ch === "`" && open === "[") {
      const run = runLength(text, i, "`");
      const close = findCodeClose(text, i + run, run);
      if (close === -1) return -1;
      i = close + run - 1;
    } else if (ch === "\\") i++;
    else if (ch === open) depth++;
    else if (ch === close && depth-- === 0) return i;
  }
  return -1;
}

function isPartialLink(text: string, at: number): boolean {
  const labelStart = at + (text[at] === "!" ? 2 : 1);
  const labelEnd = findBracketClose(text, labelStart, "[", "]");
  if (labelEnd === -1 || labelEnd === text.length - 1) return true;
  return text[labelEnd + 1] === "(" && findBracketClose(text, labelEnd + 2, "(", ")") === -1;
}

function buildBracketCloseMap(text: string): Map<number, number> {
  const lastBacktickRun = new Map<number, number>();
  for (let i = 0; i < text.length;) {
    if (text[i] === "`") {
      const run = runLength(text, i, "`");
      lastBacktickRun.set(run, i);
      i += run;
    } else {
      i++;
    }
  }
  const map = new Map<number, number>();
  const stack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "`") {
      const run = runLength(text, i, "`");
      if ((lastBacktickRun.get(run) ?? -1) > i) {
        const close = findCodeClose(text, i + run, run);
        if (close !== -1) {
          i = close + run - 1;
          continue;
        }
      }
      stack.length = 0;
      i += run - 1;
    } else if (ch === "\\") {
      i++;
    } else if (ch === "[") {
      stack.push(i);
    } else if (ch === "]") {
      const openIdx = stack.pop();
      if (openIdx !== undefined) {
        map.set(openIdx, i);
        if (stack.length === 0 && text[i + 1] === "(") {
          const close = findBracketClose(text, i + 2, "(", ")");
          if (close === -1) return map;
          i = close;
        }
      }
    }
  }
  return map;
}

function isFileLabelRange(text: string, start: number, end: number, closed: boolean): boolean {
  let from = start;
  while (from < end && /\s/.test(text[from] ?? "")) from++;
  let to = end;
  if (closed) {
    while (to > from && /\s/.test(text[to - 1] ?? "")) to--;
  }
  const len = to - from;
  if (len <= 0) return !closed;
  const head = text.slice(from, Math.min(to, from + 10)).toLowerCase();
  return FILE_LABEL_PREFIXES.some(
    (prefix) =>
      head.startsWith(prefix) || (!closed && len <= prefix.length && prefix.startsWith(head)),
  );
}

function completeInline(line: string): string {
  let out = "";
  const open: string[] = [];
  const openCounts: Record<string, number> = { "*": 0, _: 0, "~": 0 };
  let bracketCloses: Map<number, number> | null = null;
  let trimmedEnd = -1;
  let openedAt = -1;
  let i = 0;
  const popOpenTo = (target: number) => {
    while (open.length > target) {
      const popped = open.pop();
      const key = popped?.[0];
      if (key && key in openCounts) openCounts[key] = (openCounts[key] ?? 1) - 1;
    }
  };
  const finish = (initial: string, code = ""): string => {
    if (code) return initial + code + open.reverse().join("");
    let text = initial;
    while (text.length === openedAt && open.length > 0) {
      const marker = open.pop();
      if (!marker) break;
      const key = marker[0];
      if (key && key in openCounts) openCounts[key] = (openCounts[key] ?? 1) - 1;
      text = text.slice(0, -marker.length);
      const top = open[open.length - 1];
      if (top !== undefined && text.endsWith(top)) openedAt = text.length;
    }
    return open.length > 0 ? text.trimEnd() + open.reverse().join("") : text;
  };
  while (i < line.length) {
    const ch = line[i];
    const prev = line[i - 1];
    if (ch === "\\") {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "`") {
      const run = runLength(line, i, "`");
      const close = findCodeClose(line, i + run, run);
      if (close !== -1) {
        out += line.slice(i, close + run);
        i = close + run;
        continue;
      }
      if (!line.slice(i + run).trim()) return finish(out);
      return finish(out + line.slice(i), "`".repeat(run));
    }
    if (ch === "!" && line.at(i + 1) === undefined && isSpace(prev)) {
      return finish(out);
    }
    if (ch === "[" || (ch === "!" && line[i + 1] === "[")) {
      const image = ch === "!";
      const openAt = image ? i + 1 : i;
      const labelStart = openAt + 1;
      bracketCloses ??= buildBracketCloseMap(line);
      const labelEnd = bracketCloses.get(openAt) ?? -1;
      if (labelEnd === -1) {
        if (trimmedEnd === -1) trimmedEnd = line.trimEnd().length;
        if (image || isFileLabelRange(line, labelStart, trimmedEnd, false)) return finish(out);
        i = labelStart;
        continue;
      }
      const after = line.at(labelEnd + 1);
      if (after === undefined) {
        if (image || isFileLabelRange(line, labelStart, labelEnd, true)) return finish(out);
        out += line.slice(labelStart, labelEnd);
        i = labelEnd + 1;
        continue;
      }
      if (after === "(") {
        const close = findBracketClose(line, labelEnd + 2, "(", ")");
        if (close !== -1) {
          out += line.slice(i, close + 1);
          i = close + 1;
          continue;
        }
        if (image || isFileLabelRange(line, labelStart, labelEnd, true)) return finish(out);
        return finish(`${out}[${line.slice(labelStart, labelEnd)}](${PENDING_LINK_HREF})`);
      }
      out += ch;
      i++;
      continue;
    }
    if (ch === "<" && PARTIAL_TAG_RE.test(line.slice(i))) return finish(out);
    if (isSpace(prev) || prev === "(" || prev === "<") {
      const url = URL_START_RE.exec(line.slice(i, i + 8));
      if (url) {
        let end = i + url[0].length;
        while (end < line.length && !/[\s<]/.test(line[end] ?? "")) end++;
        while (end > i + url[0].length && URL_TRAILING_RE.test(line[end - 1] ?? "")) end--;
        out += line.slice(i, end);
        i = end;
        continue;
      }
    }
    if (ch === "*" || ch === "_" || ch === "~") {
      const run = runLength(line, i, ch);
      const raw = line.slice(i, i + run);
      i += run;
      const next = line.at(i);
      if (ch === "~" && run !== 2) {
        if (run !== 1 || next !== undefined) {
          out += raw;
          continue;
        }
        const strike = (openCounts["~"] ?? 0) > 0 ? open.lastIndexOf("~~") : -1;
        if (strike === -1) break;
        out += "~~";
        popOpenTo(strike);
        continue;
      }
      const left = !isSpace(next) && (!isPunct(next) || isSpace(prev) || isPunct(prev));
      const right = !isSpace(prev) && (!isPunct(prev) || isSpace(next) || isPunct(next));
      const canOpen = ch === "_" ? left && (!right || isPunct(prev)) : left;
      const canClose = ch === "_" ? right && (!left || isPunct(next)) : right;
      const sameChar = (token: string) => token[0] === ch;
      let opener = canClose && (openCounts[ch] ?? 0) > 0 ? open.findLastIndex(sameChar) : -1;
      if (opener !== -1) {
        let remaining = run;
        while (remaining > 0 && opener !== -1) {
          remaining -= open[opener]?.length ?? 0;
          popOpenTo(opener);
          if (remaining > 0) {
            opener = (openCounts[ch] ?? 0) > 0 ? open.findLastIndex(sameChar) : -1;
          }
        }
        out += raw + (next === undefined && remaining < 0 ? ch.repeat(-remaining) : "");
        continue;
      }
      if (canOpen) {
        open.push(ch === "~" ? "~~" : ch.repeat(Math.min(run, 3)));
        openCounts[ch] = (openCounts[ch] ?? 0) + 1;
        out += raw;
        openedAt = out.length;
        continue;
      }
      if (next === undefined) break;
      out += raw;
      continue;
    }
    out += ch;
    i++;
  }
  return finish(out);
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
  return (trimmed.startsWith("[") || trimmed.startsWith("![")) && isPartialLink(trimmed, 0);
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
  if (isHeldLine(last)) return keepLines(lines.length - 1);

  const head = lines.slice(0, -1).join("\n") + (lines.length > 1 ? "\n" : "");
  if (PIPE_ROW_RE.test(last)) {
    const cell = last.lastIndexOf("|") + 1;
    return head + last.slice(0, cell) + completeInline(last.slice(cell));
  }
  const prefix = BLOCK_PREFIX_RE.exec(last)?.[0] ?? "";
  const body = completeInline(last.slice(prefix.length));
  return EMPTY_BODY_RE.test(body) ? head : head + prefix + body;
}
