import type { AcpCatalogEntry } from "@ren/protocol/acp-catalog";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { isRecord, asRecord } from "@ren/protocol/ren/records";

type AcpHarnessConfig = {
  extends: "acp";
  label: string;
  description: string;
  command: string[];
  env: Record<string, string>;
  params?: Record<string, unknown>;
};

const ACP_EXTENDS = "acp";

const cleanId = (id: string) => id.trim().toLowerCase();

const readEntry = (harnessConfigs: Record<string, unknown> | null | undefined, id: string) => {
  if (!isRecord(harnessConfigs)) return null;
  const clean = cleanId(id);
  const match = Object.entries(harnessConfigs).find(([key]) => cleanId(key) === clean)?.[1];
  return asRecord(match);
};

const extendsAcp = (entry: Record<string, unknown> | null) =>
  typeof entry?.extends === "string" && cleanId(entry.extends) === ACP_EXTENDS;

export function parseAcpHarnessIds(
  harnessConfigs: Record<string, unknown> | null | undefined,
): string[] {
  if (!isRecord(harnessConfigs)) return [];
  return Object.keys(harnessConfigs)
    .filter((id) => id.trim() && extendsAcp(readEntry(harnessConfigs, id)))
    .map(cleanId)
    .sort();
}

export function collectHarnessIds(
  harnesses: readonly { harnessId: string }[],
  harnessConfigs: Record<string, unknown> | null | undefined,
): ReadonlySet<string> {
  return new Set([
    ...harnesses.map((harness) => cleanId(harness.harnessId)),
    ...Object.keys(harnessConfigs && typeof harnessConfigs === "object" ? harnessConfigs : {}).map(
      cleanId,
    ),
  ]);
}

export function buildAcpAddPatch(
  entry: AcpCatalogEntry,
  existingIds: ReadonlySet<string>,
): { providers: Record<string, AcpHarnessConfig> } | null {
  if (existingIds.has(cleanId(entry.id))) return null;
  return {
    providers: {
      [entry.id]: {
        extends: ACP_EXTENDS,
        label: entry.title,
        description: entry.description,
        command: [...entry.command],
        env: { ...entry.env },
        ...(entry.params ? { params: { ...entry.params } } : {}),
      },
    },
  };
}

export function buildAcpRemovePatch(
  id: string,
  harnessConfigs: Record<string, unknown> | null | undefined,
): { removeProviders: [string] } | null {
  const clean = cleanId(id);
  const key = Object.keys(harnessConfigs ?? {}).find((candidate) => cleanId(candidate) === clean);
  if (!key || !extendsAcp(readEntry(harnessConfigs, key))) return null;
  return { removeProviders: [key] };
}

const normalize = (text: string) => text.toLocaleLowerCase().normalize("NFKD");
const TITLE_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });

interface SearchableHarness {
  id: string;
  title: string;
  description: string;
}

interface IndexedHarness {
  idRaw: string;
  titleRaw: string;
  descRaw: string;
  cleanId: string;
  id: string;
  title: string;
  titleWords: readonly string[];
  haystack: string;
}

const indexedHarnessCache = new WeakMap<SearchableHarness, IndexedHarness>();
const indexedHostHarnessCache = new WeakMap<HostAddHarness, IndexedHarness>();
const hostCleanIdCache = new WeakMap<HostAddHarness, { raw: string; clean: string }>();

function buildIndexedHarness(idRaw: string, titleRaw: string, descRaw: string): IndexedHarness {
  const title = normalize(titleRaw);
  const id = normalize(idRaw);
  return {
    idRaw,
    titleRaw,
    descRaw,
    cleanId: cleanId(idRaw),
    id,
    title,
    titleWords: title.split(/[\s-]+/),
    haystack: `${title} ${id} ${normalize(descRaw)}`,
  };
}

function getHostCleanId(harness: HostAddHarness): string {
  const cached = hostCleanIdCache.get(harness);
  if (cached && cached.raw === harness.harnessId) return cached.clean;
  const clean = cleanId(harness.harnessId);
  hostCleanIdCache.set(harness, { raw: harness.harnessId, clean });
  return clean;
}

function getIndexedHarness(entry: SearchableHarness): IndexedHarness {
  const cached = indexedHarnessCache.get(entry);
  if (
    cached &&
    cached.idRaw === entry.id &&
    cached.titleRaw === entry.title &&
    cached.descRaw === entry.description
  ) {
    return cached;
  }
  const indexed = buildIndexedHarness(entry.id, entry.title, entry.description);
  indexedHarnessCache.set(entry, indexed);
  return indexed;
}

function getIndexedHostHarness(harness: HostAddHarness, description: string): IndexedHarness {
  const cached = indexedHostHarnessCache.get(harness);
  if (
    cached &&
    cached.idRaw === harness.harnessId &&
    cached.titleRaw === harness.label &&
    cached.descRaw === description
  ) {
    return cached;
  }
  const indexed = buildIndexedHarness(harness.harnessId, harness.label, description);
  indexedHostHarnessCache.set(harness, indexed);
  return indexed;
}

const rankMatch = (indexed: IndexedHarness, first: string) => {
  if (indexed.title.startsWith(first)) return 0;
  if (indexed.titleWords.some((word) => word.startsWith(first))) return 1;
  if (indexed.id.startsWith(first)) return 2;
  return 3;
};

const byTitle = (a: SearchableHarness, b: SearchableHarness) =>
  TITLE_COLLATOR.compare(a.title, b.title) || a.id.localeCompare(b.id);

export function filterHarnesses<T extends SearchableHarness>(
  entries: readonly T[],
  query: string,
): readonly T[] {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return entries.toSorted(byTitle);
  const first = terms[0] ?? "";
  const ranked: { entry: T; rank: number }[] = [];
  for (const entry of entries) {
    const indexed = getIndexedHarness(entry);
    if (terms.every((term) => indexed.haystack.includes(term))) {
      ranked.push({ entry, rank: rankMatch(indexed, first) });
    }
  }
  ranked.sort((a, b) => a.rank - b.rank || byTitle(a.entry, b.entry));
  return ranked.map((item) => item.entry);
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

export interface HostAddHarness {
  harnessId: string;
  label: string;
  description?: string | undefined;
  placement: "not_installed" | "unavailable";
  installUrl: string | null;
  iconSvg?: string | undefined;
}

export type AddHarnessRow =
  | {
      kind: "catalog";
      id: string;
      title: string;
      description: string;
      iconSvg?: string;
      entry: AcpCatalogEntry;
    }
  | {
      kind: "host";
      id: string;
      title: string;
      description: string;
      iconSvg?: string;
      placement: HostAddHarness["placement"];
      installUrl: string | null;
    };

const MAJOR_HARNESSES = ["claude", "codex", "antigravity", "opencode", "gemini", "mistral-vibe"];

const majorRank = (row: AddHarnessRow) => {
  const index = MAJOR_HARNESSES.indexOf(getIndexedHarness(row).cleanId);
  return index === -1 ? MAJOR_HARNESSES.length : index;
};

export function prepareAddHarnessRows(
  catalog: readonly AcpCatalogEntry[],
  hostIds: ReadonlySet<string>,
  hosted: readonly HostAddHarness[],
): readonly AddHarnessRow[] {
  const byId = new Map<string, AcpCatalogEntry>();
  for (const entry of catalog) {
    byId.set(getIndexedHarness(entry).cleanId, entry);
  }
  const rows: AddHarnessRow[] = [];
  for (const entry of catalog) {
    const indexed = getIndexedHarness(entry);
    if (hostIds.has(indexed.cleanId)) continue;
    const row: AddHarnessRow = {
      kind: "catalog",
      id: entry.id,
      title: entry.title,
      description: entry.description,
      ...(entry.iconSvg !== undefined ? { iconSvg: entry.iconSvg } : {}),
      entry,
    };
    indexedHarnessCache.set(row, indexed);
    rows.push(row);
  }
  for (const harness of hosted) {
    const entry = byId.get(getHostCleanId(harness));
    const description = harness.description ?? entry?.description ?? "";
    const row: AddHarnessRow = {
      kind: "host",
      id: harness.harnessId,
      title: harness.label,
      description,
      ...(harness.iconSvg !== undefined ? { iconSvg: harness.iconSvg } : {}),
      placement: harness.placement,
      installUrl: harness.placement === "not_installed" ? safeHttpUrl(harness.installUrl) : null,
    };
    indexedHarnessCache.set(row, getIndexedHostHarness(harness, description));
    rows.push(row);
  }
  return rows;
}

export function filterAddHarnessRows(
  rows: readonly AddHarnessRow[],
  query: string,
): readonly AddHarnessRow[] {
  const matches = filterHarnesses(rows, query);
  return query.trim() ? matches : matches.toSorted((a, b) => majorRank(a) - majorRank(b));
}

export function buildAddHarnessRows(
  catalog: readonly AcpCatalogEntry[],
  hostIds: ReadonlySet<string>,
  hosted: readonly HostAddHarness[],
  query: string,
): readonly AddHarnessRow[] {
  return filterAddHarnessRows(prepareAddHarnessRows(catalog, hostIds, hosted), query);
}

export function describeAcpRemoval(label: string, translator: Translator = i18n()): string {
  return translator.t("locations.harnesses.acp.removalNotice", { label });
}

export function installLinkHost(href: string): string {
  try {
    return new URL(href).host.replace(/^www\./, "");
  } catch {
    return href;
  }
}
