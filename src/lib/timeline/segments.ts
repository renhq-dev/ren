import { Lexer, type Token, type Tokens } from "marked";
import { fileBaseName, parseFileHref, resolveVideoSrc } from "../links";

export type MarkdownCodeSegment =
  | { kind: "markdown"; key: string; text: string }
  | { kind: "code"; key: string; lang: string; code: string };

export type RenderedSegment =
  | { kind: "markdown"; key: string; blocks: readonly string[] }
  | Extract<MarkdownCodeSegment, { kind: "code" }>;

export interface VideoSegment {
  kind: "video";
  key: string;
  caption: string;
  src: string;
}

export type MessageSegment =
  | MarkdownCodeSegment
  | { kind: "visual"; key: string; title: string; path: string }
  | { kind: "image"; key: string; alt: string; src: string }
  | VideoSegment;

const BACKTICK_FENCE_OPEN_RE = /^ {0,3}(`{3,})[ \t]*([^`\r\n]*)$/;
const TILDE_FENCE_OPEN_RE = /^ {0,3}(~{3,})[ \t]*([^\r\n]*)$/;
const LIST_FENCE_RE = /^(?=[ \t]|[-+*\d])[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)*(?:`{3,}|~{3,})/;
const VISUAL_LINE_RE = /^\[([^\]]+)\]\(file:\/\/(\/[^)\s]+\.html)\s+"visual"\)\s*$/;

function decodeFilePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/;
const LINK_LINE_RE = /^\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/;
const BARE_URL_LINE_RE = /^<?(https?:\/\/[^\s<>]+)>?$/;

function matchVideoLine(line: string): { caption: string; href: string; src: string } | null {
  const image = IMAGE_LINE_RE.exec(line) ?? LINK_LINE_RE.exec(line);
  const href = image ? image[2] : BARE_URL_LINE_RE.exec(line)?.[1];
  if (!href) return null;
  const src = resolveVideoSrc(href);
  if (!src) return null;
  const caption = image?.[1]?.trim() ?? "";
  const file = parseFileHref(href);
  const name = file ? fileBaseName(file.path) : "";
  return { caption: caption && caption !== href && caption !== name ? caption : "", href, src };
}

export function matchFenceOpen(line: string): { char: string; len: number; lang: string } | null {
  const m = BACKTICK_FENCE_OPEN_RE.exec(line) ?? TILDE_FENCE_OPEN_RE.exec(line);
  const marker = m?.[1];
  const char = marker?.[0];
  if (!m || !marker || !char) return null;
  const info = (m[2] ?? "").trim();
  const lang = info.split(/\s+/)[0] || "";
  return { char, len: marker.length, lang };
}

export function isFenceClose(line: string, char: string, minLen: number): boolean {
  const run = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
  return !!run && run[0] === char && run.length >= minLen;
}

export function isPartialFenceClose(line: string, char: string, len: number): boolean {
  const run = /^ {0,3}(`+|~+)$/.exec(line)?.[1];
  return !!run && run[0] === char && run.length <= len;
}

export const CODE_TAB = "\uFDD0";

const ITEM_MARKER_RE = /^(\s*)([-+*]|\d{1,9}[.)])([ \t]*)/;

function columnsOf(text: string): number {
  let column = 0;
  for (const char of text) column += char === "\t" ? 4 - (column % 4) : 1;
  return column;
}

function indentOf(line: string): string {
  return line.slice(0, line.search(/\S|$/));
}

function dedent(line: string, width: number): string {
  let at = 0;
  let column = 0;
  while (at < line.length) {
    const ch = line[at];
    if (ch !== " " && ch !== "\t") break;
    const next = column + (ch === "\t" ? 4 - (column % 4) : 1);
    if (next > width) break;
    column = next;
    at++;
  }
  return line.slice(at);
}

function dedentCode(code: readonly string[], fenceColumn: number): string[] {
  const first = indentOf(code.find((line) => line.trim()) ?? "");
  const width = Math.min(fenceColumn, columnsOf(first));
  return code.map((line) => dedent(line, width));
}

interface ListItemContext {
  column: number;
  steps: { at: number; next: number }[];
  context: string[];
}

function findListItem(lines: readonly string[]): ListItemContext | null {
  const steps: ListItemContext["steps"] = [];
  const context: string[] = [];
  let column = 0;
  let last: Token | undefined;
  try {
    last = new Lexer().blockTokens(lines.join("\n"), []).at(-1);
  } catch (err) {
    if (err instanceof RangeError) return null;
    throw err;
  }
  while (last?.type === "list") {
    const item: Tokens.ListItem | undefined = (last as Tokens.List).items.at(-1);
    const marker = ITEM_MARKER_RE.exec(item?.raw ?? "");
    const indent = marker?.[1];
    const token = marker?.[2];
    const space = marker?.[3];
    if (!item || indent === undefined || token === undefined || space === undefined) return null;
    const at = column + indent.length;
    const gap = space.replaceAll("\t", "   ").length;
    const markerAlone = /^\s*\S+[ \t]*(?:\n|$)/.test(item.raw);
    column = at + token.length + (markerAlone || gap > 4 ? 1 : gap);
    if (last.ordered) steps.push({ at, next: Number.parseInt(token, 10) + 1 });
    context.push(`${(" ".repeat(at) + token).padEnd(column)}x`, "");
    last = item.tokens.at(-1);
  }
  if (column === 0 || last?.type !== "code" || last.codeBlockStyle === "indented") return null;
  return { column, steps, context };
}

function isNextStep(line: string, item: ListItemContext, partial: boolean): boolean {
  const column = columnsOf(indentOf(line));
  const text = line.trim();
  const number = /^(\d{1,9})[.)](?:\s|$)/.exec(text)?.[1];
  return item.steps.some(
    ({ at, next }) =>
      column <= at + 1 && (Number(number) === next || (partial && String(next).startsWith(text))),
  );
}

function readListFence(
  lines: readonly string[],
  start: number,
  item: ListItemContext,
  streaming: boolean,
) {
  const opening = lines[start];
  if (opening === undefined) return null;
  const fenceAt = opening.search(/`{3}|~{3}/);
  const fence = matchFenceOpen(opening.slice(fenceAt));
  if (!fence) return null;
  let outside = -1;
  let end = start + 1;
  let closed = false;
  for (; end < lines.length; end++) {
    const currentLine = lines[end] ?? "";
    const text = currentLine.trimStart();
    if (!text) continue;
    const column = columnsOf(indentOf(currentLine));
    closed = column <= item.column + 3 && isFenceClose(text, fence.char, fence.len);
    if (closed || isNextStep(currentLine, item, streaming && end === lines.length - 1)) break;
    if (outside === -1 && column < item.column) outside = end;
    const inner = matchFenceOpen(text);
    if (outside !== -1 && inner?.char === fence.char && inner.len >= fence.len) {
      end = outside;
      break;
    }
  }
  if (end === lines.length && !streaming && outside !== -1) end = outside;
  const ended = end < lines.length;
  let codeEnd = end;
  if (ended && !closed) {
    while (codeEnd > 0 && !(lines[codeEnd - 1] ?? "").trim()) codeEnd--;
  }

  const before = opening.slice(0, fenceAt);
  const fenceColumn = columnsOf(before);
  const pad = " ".repeat(before.trim() ? fenceColumn : item.column);
  const code = dedentCode(lines.slice(start + 1, codeEnd), fenceColumn);
  if (streaming && !ended && isPartialFenceClose(code.at(-1) ?? "", fence.char, fence.len))
    code[code.length - 1] = "";
  const runs = code.join("\n").match(fence.char === "`" ? /`{3,}/g : /~{3,}/g) ?? [];
  let markLen = fence.len;
  for (const run of runs) {
    if (run.length + 1 > markLen) markLen = run.length + 1;
  }
  const marks = fence.char.repeat(markLen);
  return {
    end: closed ? end + 1 : codeEnd,
    lines: [
      (before.trim() ? before : pad) + marks + opening.slice(fenceAt + fence.len),
      ...code.map((line) => line && pad + line.replaceAll("\t", CODE_TAB)),
      ...(ended ? [pad + marks] : []),
    ],
    context: [...item.context, pad + marks, pad + marks],
  };
}

function canStillChangeKind(line: string): boolean {
  const trimmed = line.trim();
  return (
    BACKTICK_FENCE_OPEN_RE.test(line) ||
    TILDE_FENCE_OPEN_RE.test(line) ||
    IMAGE_LINE_RE.test(trimmed) ||
    matchVideoLine(trimmed) !== null
  );
}

function parseSegments(
  text: string,
  splitMedia: boolean,
  shownWhileStreaming?: readonly MessageSegment[],
): MessageSegment[] {
  const lines = text.split("\n");
  const segments: MessageSegment[] = [];
  let mdBuffer: string[] = [];
  let segIndex = 0;
  let endsUnsettled = false;
  let context: string[] = [];
  let hasListContext = false;

  const flushMarkdown = () => {
    const joined = mdBuffer.join("\n").trim();
    mdBuffer = [];
    context = [];
    hasListContext = false;
    if (joined) {
      segments.push({ kind: "markdown", key: `md:${segIndex++}`, text: joined });
    }
  };

  const pushMarkdown = (line: string) => {
    if (/^#{1,6}\s/.test(line) || (/^\S/.test(line) && !context.at(-1)?.trim())) {
      context = [];
      hasListContext = false;
    }
    if (ITEM_MARKER_RE.test(line)) hasListContext = true;
    context.push(line);
    mdBuffer.push(line);
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    endsUnsettled = i === lines.length - 1 && canStillChangeKind(line);

    if (LIST_FENCE_RE.test(line) && (hasListContext || ITEM_MARKER_RE.test(line))) {
      const item = findListItem([...context, line]);
      const listFence = item && readListFence(lines, i, item, Boolean(shownWhileStreaming));
      if (listFence) {
        for (const fenceLine of listFence.lines) mdBuffer.push(fenceLine);
        context = listFence.context;
        hasListContext = true;
        endsUnsettled = false;
        i = listFence.end;
        continue;
      }
    }

    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const codeLine = lines[j] ?? "";
        if (isFenceClose(codeLine, fence.char, fence.len)) {
          break;
        }
        codeLines.push(codeLine);
        j++;
      }
      if (
        shownWhileStreaming &&
        j === lines.length &&
        isPartialFenceClose(codeLines.at(-1) ?? "", fence.char, fence.len)
      ) {
        codeLines.pop();
      }

      flushMarkdown();
      segments.push({
        kind: "code",
        key: `code:${segIndex++}`,
        lang: fence.lang,
        code: dedentCode(codeLines, columnsOf(indentOf(line))).join("\n"),
      });
      i = j < lines.length ? j + 1 : lines.length;
      continue;
    }

    if (splitMedia) {
      const trimmedLine = line.trim();
      const visualMatch = VISUAL_LINE_RE.exec(trimmedLine);
      if (visualMatch?.[1] !== undefined && visualMatch[2] !== undefined) {
        flushMarkdown();
        segments.push({
          kind: "visual",
          key: `visual:${segIndex++}:${visualMatch[2]}`,
          title: visualMatch[1],
          path: decodeFilePath(visualMatch[2]),
        });
        i++;
        continue;
      }

      const videoMatch = matchVideoLine(trimmedLine);
      if (videoMatch) {
        flushMarkdown();
        segments.push({
          kind: "video",
          key: `video:${segIndex++}:${videoMatch.href}`,
          caption: videoMatch.caption,
          src: videoMatch.src,
        });
        i++;
        continue;
      }

      const imageMatch = IMAGE_LINE_RE.exec(trimmedLine);
      if (imageMatch?.[1] !== undefined && imageMatch[2] !== undefined) {
        flushMarkdown();
        segments.push({
          kind: "image",
          key: `img:${segIndex++}:${imageMatch[2]}`,
          alt: imageMatch[1],
          src: imageMatch[2],
        });
        i++;
        continue;
      }
    }

    pushMarkdown(line);
    i++;
  }

  flushMarkdown();
  if (shownWhileStreaming && endsUnsettled) {
    const last = segments[segments.length - 1];
    if (last && !shownWhileStreaming.some((seg) => seg.key === last.key)) segments.pop();
  }
  return segments;
}

export function parseMessageSegments(
  text: string,
  shownWhileStreaming?: readonly MessageSegment[],
): MessageSegment[] {
  return parseSegments(text, true, shownWhileStreaming);
}

export function parseMarkdownCodeSegments(text: string): MarkdownCodeSegment[] {
  return parseSegments(text, false).filter(
    (seg): seg is MarkdownCodeSegment => seg.kind === "markdown" || seg.kind === "code",
  );
}

export function renderMarkdownSegments(
  segments: readonly MarkdownCodeSegment[],
  render: (text: string) => readonly string[],
): RenderedSegment[] {
  const out: RenderedSegment[] = [];
  for (const segment of segments) {
    if (segment.kind === "code") {
      out.push(segment);
      continue;
    }
    const blocks = render(segment.text);
    if (blocks.length) out.push({ kind: "markdown", key: segment.key, blocks });
  }
  return out;
}

function sameSegment(a: MessageSegment, b: MessageSegment): boolean {
  if (a.kind !== b.kind || a.key !== b.key) return false;
  if (a.kind === "visual" && b.kind === "visual") {
    return a.path === b.path && a.title === b.title;
  }
  if (a.kind === "code" && b.kind === "code") {
    return a.lang === b.lang && a.code === b.code;
  }
  if (a.kind === "image" && b.kind === "image") {
    return a.alt === b.alt && a.src === b.src;
  }
  if (a.kind === "video" && b.kind === "video") {
    return a.caption === b.caption && a.src === b.src;
  }
  if (a.kind === "markdown" && b.kind === "markdown") {
    return a.text === b.text;
  }
  return false;
}

export function reconcileSegments(
  prev: MessageSegment[],
  next: MessageSegment[],
): MessageSegment[] {
  if (prev.length === 0) return next;
  const prevByKey = new Map<string, MessageSegment>();
  for (const seg of prev) prevByKey.set(seg.key, seg);

  let changed = prev.length !== next.length;
  const out = next.map((seg, i) => {
    const existing = prevByKey.get(seg.key);
    if (existing && sameSegment(existing, seg)) {
      if (prev[i] !== existing) changed = true;
      return existing;
    }
    changed = true;
    return seg;
  });

  return changed ? out : prev;
}
