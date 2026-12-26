import { Lexer, type Token, type Tokens } from "marked";
import { dateFormat } from "../dateFormat.ts";
import { browserStorage, readStoredItem, writeStoredItem } from "./browserStorage.ts";
import { isNewerVersion, readReleaseVersion } from "./releaseCheck.ts";

export const CHANGELOG_URL = "https://renhq.dev/changelog";
export const WHATS_NEW_SEEN_VERSION_KEY = "ren.whatsNewSeenVersion.v1";

export type ChangelogInlineNode =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "strong"; readonly children: readonly ChangelogInlineNode[] }
  | {
      readonly kind: "link";
      readonly href: string;
      readonly children: readonly ChangelogInlineNode[];
    };

export interface ChangelogSection {
  readonly label: string;
  readonly date: string | null;
  readonly body: string;
  readonly compareUrl: string | null;
}

export interface ReleaseMetadata {
  readonly version: string;
  readonly date: string | null;
  readonly itemCount: number;
  readonly sourceDigest: string;
}

export interface ReleaseNoteEntry {
  readonly id: string;
  readonly title: readonly ChangelogInlineNode[] | null;
  readonly paragraphs: readonly (readonly ChangelogInlineNode[])[];
}

interface ReleaseNoteGroup {
  readonly id: string;
  readonly heading: string;
  readonly items: readonly ReleaseNoteEntry[];
}

export interface LocalizedReleaseNotes {
  readonly version: string;
  readonly locale: string;
  readonly date: string | null;
  readonly sourceDigest: string;
  readonly intro: readonly (readonly ChangelogInlineNode[])[];
  readonly groups: readonly ReleaseNoteGroup[];
}

interface RawChangelogGroup {
  readonly heading: string;
  readonly items: readonly (readonly string[])[];
}

const SECTION_HEADING_RE = /^## \[([^\]\n]+)\](?:[ \t]+-[ \t]+([^\n]+?))?[ \t]*$/gm;
const SECTION_END_RE = /\n(?:## \[|\[[^\]\n]+\]:[ \t]+\S)/;
const LINK_DEF_RE = /^\[([^\]\n]+)\]:[ \t]*(\S+)[ \t]*$/gm;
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

export function parseReleaseDate(iso: string | null | undefined): Date | null {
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
  return date;
}

export const RELEASE_DATE_FORMAT_OPTIONS: Readonly<Intl.DateTimeFormatOptions> = Object.freeze({
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

export function formatReleaseDate(iso: string | null | undefined, locale = "en"): string | null {
  const date = parseReleaseDate(iso);
  if (!date) return null;
  return dateFormat(locale, RELEASE_DATE_FORMAT_OPTIONS).format(date);
}

export function parseChangelogSections(markdown: string): ChangelogSection[] {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const links = new Map<string, string>();
  LINK_DEF_RE.lastIndex = 0;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = LINK_DEF_RE.exec(normalized)) !== null) {
    const label = (linkMatch.at(1) ?? "").trim();
    const url = safeExternalHref(linkMatch.at(2) ?? "");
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

function extractListItemParagraphs(item: Tokens.ListItem): string[] {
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
  return paragraphs;
}

export function parseReleaseSectionBody(body: string): {
  readonly intro: readonly string[];
  readonly groups: readonly RawChangelogGroup[];
} {
  let tokens: readonly Token[];
  try {
    tokens = Lexer.lex(body, MARKED_OPTS);
  } catch {
    const fallback = collapseLines(body);
    return { intro: fallback ? [fallback] : [], groups: [] };
  }
  const introParagraphs: string[] = [];
  const groups: Array<{ heading: string; items: string[][] }> = [];
  let currentGroup: { heading: string; items: string[][] } | null = null;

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
        const paragraphs = extractListItemParagraphs(item);
        if (paragraphs.length > 0) currentGroup.items.push(paragraphs);
      }
    }
  }

  return {
    intro: introParagraphs,
    groups: groups.filter((group) => group.items.length > 0),
  };
}

export function safeExternalHref(raw: string): string | null {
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
    nodes[nodes.length - 1] = { kind: "text", text: last.text + text };
  } else {
    nodes.push({ kind: "text", text });
  }
}

const MAX_INLINE_DEPTH = 64;

function convertInlineTokens(
  tokens: readonly Token[],
  allowLinks: boolean,
  depth = 0,
): ChangelogInlineNode[] {
  const nodes: ChangelogInlineNode[] = [];
  for (const token of tokens) {
    if (token.type === "codespan") {
      nodes.push({ kind: "code", text: codespanText(token.raw) });
      continue;
    }
    if (depth >= MAX_INLINE_DEPTH) {
      pushText(nodes, token.raw);
      continue;
    }
    if (isStrongToken(token)) {
      nodes.push({
        kind: "strong",
        children: convertInlineTokens(token.tokens, allowLinks, depth + 1),
      });
      continue;
    }
    if (isLinkToken(token)) {
      const href = allowLinks ? safeExternalHref(token.href) : null;
      const children = convertInlineTokens(token.tokens, false, depth + 1);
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
      for (const child of convertInlineTokens(token.tokens, allowLinks, depth + 1)) {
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
  try {
    return convertInlineTokens(Lexer.lexInline(input, MARKED_OPTS), allowLinks);
  } catch {
    return input ? [{ kind: "text", text: input }] : [];
  }
}

export function inlineNodesToPlainText(nodes: readonly ChangelogInlineNode[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.kind === "text" || node.kind === "code") {
      out += node.text;
    } else {
      out += inlineNodesToPlainText(node.children);
    }
  }
  return out;
}

export function needsTitleSeparatorSpace(
  title: readonly ChangelogInlineNode[],
  firstParagraph: readonly ChangelogInlineNode[] | undefined,
): boolean {
  if (!firstParagraph || firstParagraph.length === 0) return false;
  const titleText = inlineNodesToPlainText(title);
  const bodyText = inlineNodesToPlainText(firstParagraph);
  if (!titleText || !bodyText) return false;
  if (/[\s：]$/.test(titleText)) return false;
  if (/^\s/.test(bodyText)) return false;
  return true;
}

export function resolvePostUpdateRelease(
  currentVersion: string,
  meta: ReleaseMetadata | null,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null = browserStorage(),
): ReleaseMetadata | null {
  const cleanCurrent = normalizeVersion(currentVersion);
  if (!cleanCurrent) return null;
  const seen = normalizeVersion(readStoredItem(WHATS_NEW_SEEN_VERSION_KEY, storage));
  if (!seen) {
    writeStoredItem(WHATS_NEW_SEEN_VERSION_KEY, cleanCurrent, storage);
    return null;
  }
  if (!isNewerVersion(cleanCurrent, seen)) return null;
  if (!meta || meta.version !== cleanCurrent) return null;
  return meta;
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
