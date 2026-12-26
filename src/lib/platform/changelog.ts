import { dateFormat } from "../dateFormat.ts";
import { browserStorage, readStoredItem, writeStoredItem } from "./browserStorage.ts";
import { isNewerVersion, readReleaseVersion } from "./releaseCheck.ts";

export const CHANGELOG_URL = "https://renhq.dev/changelog";
export const WHATS_NEW_SEEN_VERSION_KEY = "ren.whatsNewSeenVersion.v1";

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

export interface LocalizedReleaseNotes {
  readonly version: string;
  readonly locale: string;
  readonly date: string | null;
  readonly sourceDigest: string;
  readonly markdown: string;
}

const SECTION_HEADING_RE = /^## \[([^\]\n]+)\](?:[ \t]+-[ \t]+([^\n]+?))?[ \t]*$/gm;
const SECTION_END_RE = /\n(?:## \[|\[[^\]\n]+\]:[ \t]+\S)/;
const LINK_DEF_RE = /^\[([^\]\n]+)\]:[ \t]*(\S+)[ \t]*$/gm;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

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
