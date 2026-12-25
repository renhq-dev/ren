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
const SUBHEADING_RE = /^###[ \t]+(.+?)[ \t]*$/;
const LIST_ITEM_RE = /^([ \t]*[-*][ \t]+)(.*)$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function leadingIndent(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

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

function parseSectionBody(body: string): { intro: string | null; groups: ChangelogGroup[] } {
  const lines = body.split("\n");
  const introParagraphs: string[] = [];
  let currentParagraph: string[] = [];
  const groups: ChangelogGroup[] = [];
  let currentGroup: ChangelogGroup | null = null;
  let inListItem = false;
  let sawBlankInItem = false;
  let itemIndent = 2;

  const flushParagraph = () => {
    if (currentParagraph.length > 0) {
      introParagraphs.push(currentParagraph.join(" "));
      currentParagraph = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushParagraph();
      if (inListItem) sawBlankInItem = true;
      continue;
    }

    const sub = SUBHEADING_RE.exec(trimmed);
    if (sub?.[1] !== undefined) {
      flushParagraph();
      inListItem = false;
      sawBlankInItem = false;
      currentGroup = { heading: sub[1].trim(), items: [] };
      groups.push(currentGroup);
      continue;
    }

    if (!currentGroup) {
      currentParagraph.push(trimmed);
      continue;
    }

    const indent = leadingIndent(rawLine);
    const item = LIST_ITEM_RE.exec(rawLine);
    if (
      item &&
      item[1] !== undefined &&
      item[2] !== undefined &&
      (!inListItem || indent < itemIndent)
    ) {
      currentGroup.items.push(item[2].trim());
      inListItem = true;
      sawBlankInItem = false;
      itemIndent = Math.max(2, leadingIndent(item[1].replace(/\S/g, " ")));
      continue;
    }

    if (inListItem && currentGroup.items.length > 0) {
      const last = currentGroup.items.length - 1;
      if (sawBlankInItem) {
        if (indent >= itemIndent) {
          currentGroup.items[last] = `${currentGroup.items[last]}\n\n${trimmed}`;
          sawBlankInItem = false;
        } else {
          inListItem = false;
          sawBlankInItem = false;
        }
      } else {
        currentGroup.items[last] = `${currentGroup.items[last]} ${trimmed}`;
      }
    }
  }

  flushParagraph();
  const nonEmptyGroups = groups.filter((group) => group.items.length > 0);
  const intro = introParagraphs.length > 0 ? introParagraphs.join("\n\n") : null;
  return { intro, groups: nonEmptyGroups };
}

export function parseCurrentReleaseNotes(
  markdown: string,
  currentVersion: string,
): CurrentReleaseNotes | null {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const sections: CurrentReleaseNotes[] = [];
  SECTION_HEADING_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = SECTION_HEADING_RE.exec(normalized)) !== null) {
    const version = normalizeVersion(match[1]);
    if (!version) continue;
    const date = match[2]?.trim() || null;
    const start = match.index + match[0].length;
    const rest = normalized.slice(start);
    const nextEnd = rest.search(SECTION_END_RE);
    const body = (nextEnd === -1 ? rest : rest.slice(0, nextEnd)).trim();
    if (!body) continue;
    const { intro, groups } = parseSectionBody(body);
    if (!intro && groups.length === 0) continue;
    sections.push({ version, date, intro, groups });
  }

  const [firstSection] = sections;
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

function findClosingTicks(input: string, from: number, count: number): number {
  let i = from;
  while (i < input.length) {
    if (input[i] === "`") {
      let run = 0;
      while (i + run < input.length && input[i + run] === "`") run++;
      if (run === count) return i;
      i += run;
    } else {
      i++;
    }
  }
  return -1;
}

function findClosingStrong(input: string, from: number): number {
  let i = from;
  while (i < input.length) {
    if (input[i] === "`") {
      let run = 0;
      while (i + run < input.length && input[i + run] === "`") run++;
      const close = findClosingTicks(input, i + run, run);
      i = close === -1 ? i + run : close + run;
      continue;
    }
    if (input[i] === "*" && input[i + 1] === "*") {
      return i;
    }
    i++;
  }
  return -1;
}

function findLinkEnd(input: string, from: number): { labelEnd: number; urlEnd: number } | null {
  let i = from;
  let brackets = 1;
  while (i < input.length && brackets > 0) {
    if (input[i] === "`") {
      let run = 0;
      while (i + run < input.length && input[i + run] === "`") run++;
      const close = findClosingTicks(input, i + run, run);
      i = close === -1 ? i + run : close + run;
      continue;
    }
    if (input[i] === "[") brackets++;
    else if (input[i] === "]") brackets--;
    i++;
  }
  if (brackets !== 0 || input[i] !== "(") return null;
  const labelEnd = i - 1;
  let j = i + 1;
  let parens = 1;
  while (j < input.length && parens > 0) {
    if (input[j] === "(") parens++;
    else if (input[j] === ")") parens--;
    j++;
  }
  if (parens !== 0) return null;
  return { labelEnd, urlEnd: j - 1 };
}

function pushText(nodes: ChangelogInlineNode[], text: string): void {
  if (!text) return;
  const last = nodes[nodes.length - 1];
  if (last?.kind === "text") {
    last.text += text;
  } else {
    nodes.push({ kind: "text", text });
  }
}

export function tokenizeInlineMarkdown(input: string, allowLinks = true): ChangelogInlineNode[] {
  const nodes: ChangelogInlineNode[] = [];
  let i = 0;

  while (i < input.length) {
    if (input[i] === "`") {
      let run = 0;
      while (i + run < input.length && input[i + run] === "`") run++;
      const close = findClosingTicks(input, i + run, run);
      if (close !== -1) {
        let content = input.slice(i + run, close);
        if (
          content.length >= 2 &&
          content.startsWith(" ") &&
          content.endsWith(" ") &&
          content.trim().length > 0
        ) {
          content = content.slice(1, -1);
        }
        nodes.push({ kind: "code", text: content });
        i = close + run;
        continue;
      }
      pushText(nodes, input.slice(i, i + run));
      i += run;
      continue;
    }

    if (input[i] === "*" && input[i + 1] === "*") {
      const close = findClosingStrong(input, i + 2);
      if (close > i + 2) {
        nodes.push({
          kind: "strong",
          children: tokenizeInlineMarkdown(input.slice(i + 2, close), allowLinks),
        });
        i = close + 2;
        continue;
      }
      pushText(nodes, "**");
      i += 2;
      continue;
    }

    if (input[i] === "[") {
      const link = findLinkEnd(input, i + 1);
      if (link) {
        const label = input.slice(i + 1, link.labelEnd);
        const rawHref = input.slice(link.labelEnd + 2, link.urlEnd);
        const href = allowLinks ? safeExternalHref(rawHref) : null;
        const children = tokenizeInlineMarkdown(label, false);
        if (href) {
          nodes.push({ kind: "link", href, children });
        } else {
          for (const child of children) {
            if (child.kind === "text") pushText(nodes, child.text);
            else nodes.push(child);
          }
        }
        i = link.urlEnd + 1;
        continue;
      }
    }

    pushText(nodes, input.charAt(i));
    i++;
  }

  return nodes;
}

export interface ReleaseNoteEntry {
  title: ChangelogInlineNode[] | null;
  paragraphs: ChangelogInlineNode[][];
}

export function countReleaseNoteItems(notes: CurrentReleaseNotes): number {
  return notes.groups.reduce((total, group) => total + group.items.length, 0);
}

function stripTrailingColon(nodes: readonly ChangelogInlineNode[]): {
  nodes: ChangelogInlineNode[];
  stripped: boolean;
} {
  const copy = nodes.map((node) => ({ ...node }));
  for (let i = copy.length - 1; i >= 0; i--) {
    const node = copy[i];
    if (!node || node.kind !== "text") return { nodes: copy, stripped: false };
    if (/:\s*$/.test(node.text)) {
      const trimmed = node.text.replace(/:\s*$/, "").trimEnd();
      if (trimmed) {
        copy[i] = { kind: "text", text: trimmed };
      } else {
        copy.splice(i, 1);
      }
      return { nodes: copy, stripped: true };
    }
    if (node.text.trim().length > 0) return { nodes: copy, stripped: false };
    copy.splice(i, 1);
  }
  return { nodes: copy, stripped: false };
}

function trimLeadingNodes(
  nodes: readonly ChangelogInlineNode[],
  stripColon: boolean,
): { nodes: ChangelogInlineNode[]; strippedColon: boolean } {
  const copy = nodes.map((node) => ({ ...node }));
  let strippedColon = false;
  while (copy.length > 0) {
    const first = copy[0];
    if (!first || first.kind !== "text") break;
    let text = first.text;
    if (stripColon && !strippedColon) {
      const match = /^\s*:\s*/.exec(text);
      if (match) {
        text = text.slice(match[0].length);
        strippedColon = true;
      } else if (text.trim().length > 0) {
        break;
      } else {
        copy.shift();
        continue;
      }
    } else {
      text = text.trimStart();
    }
    if (text) {
      copy[0] = { kind: "text", text };
      break;
    }
    copy.shift();
  }
  return { nodes: copy, strippedColon };
}

function capitalizeLeadingProse(nodes: ChangelogInlineNode[]): ChangelogInlineNode[] {
  const first = nodes[0];
  if (!first || first.kind !== "text") return nodes;
  if (!/^[a-z]+(?:$|\s|[,.;:!?])/.test(first.text)) return nodes;
  return [
    { kind: "text", text: first.text.charAt(0).toUpperCase() + first.text.slice(1) },
    ...nodes.slice(1),
  ];
}

export function parseReleaseNoteEntry(item: string): ReleaseNoteEntry {
  const rawParagraphs = item.split(/\n\n+/).filter(Boolean);
  const [firstParagraph, ...restParagraphs] = rawParagraphs;
  if (!firstParagraph) return { title: null, paragraphs: [] };
  const firstNodes = tokenizeInlineMarkdown(firstParagraph);
  const extraParagraphs = restParagraphs.map((paragraph) => tokenizeInlineMarkdown(paragraph));
  const lead = firstNodes[0];
  if (lead?.kind === "strong") {
    const strippedTitle = stripTrailingColon(lead.children);
    const rest = trimLeadingNodes(firstNodes.slice(1), !strippedTitle.stripped);
    const hasColon = strippedTitle.stripped || rest.strippedColon;
    if (hasColon && strippedTitle.nodes.length > 0) {
      const body = rest.nodes.length > 0 ? capitalizeLeadingProse(rest.nodes) : [];
      const paragraphs = body.length > 0 ? [body, ...extraParagraphs] : extraParagraphs;
      if (paragraphs.length > 0) {
        return { title: strippedTitle.nodes, paragraphs };
      }
    }
  }
  return { title: null, paragraphs: [firstNodes, ...extraParagraphs] };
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
