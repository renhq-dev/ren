import { Lexer, type Token, type Tokens } from "marked";
import { dateFormat } from "../dateFormat.ts";
import { browserStorage, readStoredItem, writeStoredItem } from "./browserStorage.ts";
import { isNewerVersion, readReleaseVersion } from "./releaseCheck.ts";

export const CHANGELOG_URL = "https://renhq.dev/changelog";
export const WHATS_NEW_SEEN_VERSION_KEY = "ren.whatsNewSeenVersion.v1";

export type ChangelogInlineNode =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; children: ChangelogInlineNode[] }
  | { kind: "link"; href: string; children: ChangelogInlineNode[] };

export interface ChangelogSection {
  label: string;
  date: string | null;
  body: string;
  compareUrl: string | null;
}

interface ChangelogGroup {
  heading: string;
  items: string[];
}

export interface CurrentReleaseNotes {
  version: string;
  date: string | null;
  intro: string | null;
  groups: ChangelogGroup[];
}

const SECTION_HEADING_RE = /^## \[([^\]]+)\](?:[ \t]+-[ \t]+([^\n]+?))?[ \t]*$/gm;
const SECTION_END_RE = /\n(?:## \[|\[[^\]]+\]:[ \t]+\S)/;
const LINK_DEF_RE = /^\[([^\]]+)\]:[ \t]*(\S+)[ \t]*$/gm;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MARKED_OPTS = { gfm: true, breaks: false } as const;

function normalizeVersion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return readReleaseVersion(raw.trim().replace(/^v/i, ""));
}

export function changelogUrlForVersion(version: string | null | undefined): string {
  const clean = normalizeVersion(version);
  return clean ? `${CHANGELOG_URL}#v${clean}` : CHANGELOG_URL;
}

export function formatReleaseDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const match = ISO_DATE_RE.exec(iso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return dateFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function parseChangelogSections(markdown: string): ChangelogSection[] {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const links = new Map<string, string>();
  LINK_DEF_RE.lastIndex = 0;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = LINK_DEF_RE.exec(normalized)) !== null) {
    const label = (linkMatch.at(1) ?? "").trim();
    const url = (linkMatch.at(2) ?? "").trim();
    if (label && url && !links.has(label)) links.set(label, url);
  }

  const sections: ChangelogSection[] = [];
  SECTION_HEADING_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SECTION_HEADING_RE.exec(normalized)) !== null) {
    const label = (match.at(1) ?? "").trim();
    const date = match.at(2)?.trim() || null;
    const start = match.index + match[0].length;
    const rest = normalized.slice(start);
    const nextEnd = rest.search(SECTION_END_RE);
    const body = (nextEnd === -1 ? rest : rest.slice(0, nextEnd)).trim();
    sections.push({
      label,
      date,
      body,
      compareUrl: links.get(label) ?? null,
    });
  }
  return sections;
}

function collapseLines(text: string): string {
  return text.replace(/[ \t]*\n[ \t]*/g, " ").trim();
}

function tokenText(token: Token): string | null {
  return "text" in token && typeof token.text === "string" ? token.text : null;
}

function isHeadingToken(token: Token): token is Tokens.Heading {
  return (
    token.type === "heading" &&
    "depth" in token &&
    typeof token.depth === "number" &&
    "text" in token &&
    typeof token.text === "string"
  );
}

function isListToken(token: Token): token is Tokens.List {
  return token.type === "list" && "items" in token && Array.isArray(token.items);
}

function isStrongToken(token: Token): token is Tokens.Strong {
  return token.type === "strong" && "tokens" in token && Array.isArray(token.tokens);
}

function isLinkToken(token: Token): token is Tokens.Link {
  return (
    token.type === "link" &&
    "href" in token &&
    typeof token.href === "string" &&
    "tokens" in token &&
    Array.isArray(token.tokens)
  );
}

function extractListItemText(item: Tokens.ListItem): string {
  const paragraphs: string[] = [];
  for (const token of item.tokens) {
    if (token.type === "space") continue;
    if (token.type === "paragraph" || token.type === "text") {
      const text = collapseLines(tokenText(token) ?? token.raw);
      if (text) paragraphs.push(text);
    } else {
      const text = collapseLines(token.raw);
      if (text) paragraphs.push(text);
    }
  }
  return paragraphs.join("\n\n");
}

function parseSectionBody(body: string): { intro: string | null; groups: ChangelogGroup[] } {
  const tokens = Lexer.lex(body, MARKED_OPTS);
  const introParagraphs: string[] = [];
  const groups: ChangelogGroup[] = [];
  let currentGroup: ChangelogGroup | null = null;

  for (const token of tokens) {
    if (isHeadingToken(token)) {
      if (token.depth === 3) {
        currentGroup = { heading: token.text.trim(), items: [] };
        groups.push(currentGroup);
      }
      continue;
    }
    if (!currentGroup) {
      if (token.type === "space") continue;
      const text = collapseLines(
        token.type === "paragraph" ? (tokenText(token) ?? token.raw) : token.raw,
      );
      if (text) introParagraphs.push(text);
      continue;
    }
    if (isListToken(token)) {
      for (const item of token.items) {
        const text = extractListItemText(item);
        if (text) currentGroup.items.push(text);
      }
    }
  }

  const nonEmptyGroups = groups.filter((group) => group.items.length > 0);
  const intro = introParagraphs.length > 0 ? introParagraphs.join("\n\n") : null;
  return { intro, groups: nonEmptyGroups };
}

export function parseCurrentReleaseNotes(
  markdown: string,
  currentVersion: string,
): CurrentReleaseNotes | null {
  const sections: CurrentReleaseNotes[] = [];
  for (const raw of parseChangelogSections(markdown)) {
    const version = normalizeVersion(raw.label);
    if (!version || !raw.body) continue;
    const { intro, groups } = parseSectionBody(raw.body);
    if (!intro && groups.length === 0) continue;
    sections.push({ version, date: raw.date, intro, groups });
  }

  const firstSection = sections.at(0);
  if (!firstSection) return null;
  const target = normalizeVersion(currentVersion);
  if (!target) return firstSection;
  const exact = sections.find((section) => section.version === target);
  if (exact) return exact;
  const latest = sections.reduce((best, section) =>
    isNewerVersion(section.version, best.version) ? section : best,
  );
  return isNewerVersion(target, latest.version) ? latest : null;
}

function safeExternalHref(raw: string): string | null {
  const trimmed = raw
    .trim()
    .replace(/^<(.+)>$/, "$1")
    .trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function codespanText(raw: string): string {
  let ticks = 0;
  while (ticks < raw.length && raw[ticks] === "`") ticks++;
  let content = raw.slice(ticks, raw.length - ticks);
  if (
    content.length >= 2 &&
    content.startsWith(" ") &&
    content.endsWith(" ") &&
    content.trim().length > 0
  ) {
    content = content.slice(1, -1);
  }
  return content;
}

function pushText(nodes: ChangelogInlineNode[], text: string): void {
  if (!text) return;
  const last = nodes.at(-1);
  if (last?.kind === "text") {
    last.text += text;
  } else {
    nodes.push({ kind: "text", text });
  }
}

function convertInlineTokens(tokens: readonly Token[], allowLinks: boolean): ChangelogInlineNode[] {
  const nodes: ChangelogInlineNode[] = [];
  for (const token of tokens) {
    if (token.type === "codespan") {
      nodes.push({ kind: "code", text: codespanText(token.raw) });
      continue;
    }
    if (isStrongToken(token)) {
      nodes.push({
        kind: "strong",
        children: convertInlineTokens(token.tokens, allowLinks),
      });
      continue;
    }
    if (isLinkToken(token)) {
      const href = allowLinks ? safeExternalHref(token.href) : null;
      const children = convertInlineTokens(token.tokens, false);
      if (href) {
        nodes.push({ kind: "link", href, children });
      } else {
        for (const child of children) {
          if (child.kind === "text") pushText(nodes, child.text);
          else nodes.push(child);
        }
      }
      continue;
    }
    if (token.type === "escape") {
      pushText(nodes, tokenText(token) ?? token.raw);
      continue;
    }
    if ("tokens" in token && Array.isArray(token.tokens) && token.tokens.length > 0) {
      for (const child of convertInlineTokens(token.tokens, allowLinks)) {
        if (child.kind === "text") pushText(nodes, child.text);
        else nodes.push(child);
      }
      continue;
    }
    pushText(nodes, token.raw);
  }
  return nodes;
}

export function tokenizeInlineMarkdown(input: string, allowLinks = true): ChangelogInlineNode[] {
  return convertInlineTokens(Lexer.lexInline(input, MARKED_OPTS), allowLinks);
}

export function countReleaseNoteItems(notes: CurrentReleaseNotes): number {
  return notes.groups.reduce((total, group) => total + group.items.length, 0);
}

export function resolvePostUpdateRelease(
  currentVersion: string,
  notes: CurrentReleaseNotes | null,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null = browserStorage(),
): CurrentReleaseNotes | null {
  const cleanCurrent = normalizeVersion(currentVersion);
  if (!cleanCurrent) return null;
  const seen = normalizeVersion(readStoredItem(WHATS_NEW_SEEN_VERSION_KEY, storage));
  if (!seen) {
    writeStoredItem(WHATS_NEW_SEEN_VERSION_KEY, cleanCurrent, storage);
    return null;
  }
  if (!isNewerVersion(cleanCurrent, seen)) return null;
  if (!notes || notes.version !== cleanCurrent) return null;
  return notes;
}

export function markWhatsNewSeen(
  version: string,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null = browserStorage(),
): void {
  const clean = normalizeVersion(version);
  if (!clean) return;
  const existing = normalizeVersion(readStoredItem(WHATS_NEW_SEEN_VERSION_KEY, storage));
  if (existing && !isNewerVersion(clean, existing)) return;
  writeStoredItem(WHATS_NEW_SEEN_VERSION_KEY, clean, storage);
}
