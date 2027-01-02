import MarkdownIt from "markdown-it";
import type { ProjectedTimelineRow } from "../../timeline-projection.js";

const markdown = new MarkdownIt({ html: false });

export const TIMELINE_SEARCH_PAGE_SIZE = 200;

export interface TimelineSearchLocation {
  seq: number;
  /** The message's row in timeline pages and stream events. It never moves. */
  seqStart: number;
  role: "user" | "assistant";
  count: number;
}

// Discovery is deliberately approximate. Only the client can verify displayed text, so
// `count` estimates rendered occurrences and the client replaces it with the rendered
// count once the message is on screen. Blocks are counted separately, and the Markdown
// source is never searched whole, because a match the client cannot highlight — across
// a block boundary, or on syntax the reader never sees — still inflates the total until
// navigation reaches that message and drops it.
function searchableBlocks(text: string): string[] {
  return markdown
    .parse(text, {})
    .map((token) => {
      if (token.type === "inline") {
        return (token.children ?? [])
          .map((child) => {
            if (child.type === "text" || child.type === "code_inline") return child.content;
            if (child.type === "softbreak" || child.type === "hardbreak") return "\n";
            return "";
          })
          .join("");
      }
      if (token.type === "fence" || token.type === "code_block") return token.content;
      return "";
    })
    .filter(Boolean);
}

interface AsciiPrefilter {
  codes: Uint8Array;
  uniqueChars: Array<{ lower: string; upper: string | null; extra: string | null }>;
}

const ENGLISH_LETTER_RANK = "zqxjkvbpygfwmucdrhsnioate";
const asciiPrefilters = new WeakMap<RegExp, AsciiPrefilter>();

function charRarity(code: number): number {
  if (code < 97 || code > 122) return -1;
  return ENGLISH_LETTER_RANK.indexOf(String.fromCharCode(code));
}

function buildAsciiPrefilter(query: string): AsciiPrefilter | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const codes: number[] = [];
  const uniqueCodeSet = new Set<number>();
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code > 0x7e) return null;
    if (code <= 0x20) continue;
    const lowered = code >= 65 && code <= 90 ? code + 32 : code;
    codes.push(lowered);
    uniqueCodeSet.add(lowered);
  }
  if (codes.length === 0) return null;
  const uniqueChars = [...uniqueCodeSet]
    .sort((a, b) => charRarity(a) - charRarity(b))
    .map((code) => {
      const lower = String.fromCharCode(code);
      const upper = code >= 97 && code <= 122 ? String.fromCharCode(code - 32) : null;
      const extra = code === 115 ? "\u017f" : code === 107 ? "\u212a" : null;
      return { lower, upper, extra };
    });
  return { codes: Uint8Array.from(codes), uniqueChars };
}

function hasHtmlEntityPrefix(raw: string): boolean {
  let pos = raw.indexOf("&");
  while (pos !== -1) {
    const next = raw.charCodeAt(pos + 1);
    if (next === 35 || ((next | 32) >= 97 && (next | 32) <= 122)) return true;
    pos = raw.indexOf("&", pos + 1);
  }
  return false;
}

function hasEncodedAutolink(raw: string): boolean {
  let pos = raw.indexOf("<");
  while (pos !== -1) {
    const end = raw.indexOf(">", pos + 1);
    if (end === -1) return false;
    let hasColon = false;
    let hasPercent = false;
    let hasInvalid = false;
    for (let i = pos + 1; i < end; i += 1) {
      const c = raw.charCodeAt(i);
      if (c <= 0x20 || c === 60) {
        hasInvalid = true;
        break;
      }
      if (c === 58) hasColon = true;
      else if (c === 37) hasPercent = true;
    }
    if (!hasInvalid && hasColon && hasPercent) return true;
    pos = raw.indexOf("<", pos + 1);
  }
  return false;
}

function hasSynthesizedMarkdownText(raw: string): boolean {
  return hasHtmlEntityPrefix(raw) || hasEncodedAutolink(raw);
}

function couldMatchMarkdown(raw: string, prefilter: AsciiPrefilter): boolean {
  for (let i = 0; i < prefilter.uniqueChars.length; i += 1) {
    const check = prefilter.uniqueChars[i]!;
    if (
      raw.indexOf(check.lower) === -1 &&
      (check.upper === null || raw.indexOf(check.upper) === -1) &&
      (check.extra === null || raw.indexOf(check.extra) === -1)
    ) {
      return hasSynthesizedMarkdownText(raw);
    }
  }
  if (hasSynthesizedMarkdownText(raw)) return true;
  const codes = prefilter.codes;
  const qLen = codes.length;
  const len = raw.length;
  let q = 0;
  let target = codes[0]!;
  let isLetter = target >= 97 && target <= 122;
  for (let i = 0; i < len; i += 1) {
    const c = raw.charCodeAt(i);
    if (c === 0x017f || c === 0x212a) return true;
    if (isLetter ? (c | 32) === target : c === target) {
      q += 1;
      if (q === qLen) return true;
      target = codes[q]!;
      isLetter = target >= 97 && target <= 122;
    }
  }
  return false;
}

export function createTimelineSearchPattern(query: string): RegExp {
  const source = query
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  const pattern = new RegExp(source, "giu");
  const prefilter = buildAsciiPrefilter(query);
  if (prefilter) asciiPrefilters.set(pattern, prefilter);
  return pattern;
}

function countMatches(text: string, pattern: RegExp): number {
  let count = 0;
  pattern.lastIndex = 0;
  while (pattern.exec(text) !== null) count += 1;
  return count;
}

export function matchTimelineSearchRow(
  entry: ProjectedTimelineRow,
  pattern: RegExp,
): TimelineSearchLocation | null {
  const item = entry.item;
  if (item.type !== "user_message" && item.type !== "assistant_message") return null;
  const raw = item.text.includes("\r") ? item.text.replace(/\r/g, "") : item.text;
  if (item.type === "assistant_message") {
    const prefilter = asciiPrefilters.get(pattern);
    if (prefilter && !couldMatchMarkdown(raw, prefilter)) return null;
  }
  const blocks = item.type === "assistant_message" ? searchableBlocks(raw) : [raw];
  const count = blocks.reduce((sum, block) => sum + countMatches(block, pattern), 0);
  if (!count) return null;
  return {
    seq: entry.seqEnd,
    seqStart: entry.seqStart,
    role: item.type === "user_message" ? "user" : "assistant",
    count,
  };
}
