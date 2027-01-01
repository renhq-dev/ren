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

interface SearchableHarness {
  id: string;
  title: string;
  description: string;
}

const rankMatch = (entry: SearchableHarness, first: string) => {
  const title = normalize(entry.title);
  if (title.startsWith(first)) return 0;
  if (title.split(/[\s-]+/).some((word) => word.startsWith(first))) return 1;
  if (normalize(entry.id).startsWith(first)) return 2;
  return 3;
};

const byTitle = (a: SearchableHarness, b: SearchableHarness) =>
  a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id);

export function filterHarnesses<T extends SearchableHarness>(
  entries: readonly T[],
  query: string,
): readonly T[] {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return entries.toSorted(byTitle);
  const first = terms[0];
  return entries
    .filter((entry) => {
      const haystack = normalize(`${entry.title} ${entry.id} ${entry.description}`);
      return terms.every((term) => haystack.includes(term));
    })
    .sort((a, b) => rankMatch(a, first ?? "") - rankMatch(b, first ?? "") || byTitle(a, b));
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
  const index = MAJOR_HARNESSES.indexOf(cleanId(row.id));
  return index === -1 ? MAJOR_HARNESSES.length : index;
};

export function buildAddHarnessRows(
  catalog: readonly AcpCatalogEntry[],
  hostIds: ReadonlySet<string>,
  hosted: readonly HostAddHarness[],
  query: string,
): readonly AddHarnessRow[] {
  const byId = new Map(catalog.map((entry) => [cleanId(entry.id), entry]));
  const rows: AddHarnessRow[] = [
    ...catalog
      .filter((entry) => !hostIds.has(cleanId(entry.id)))
      .map((entry) => ({
        kind: "catalog" as const,
        id: entry.id,
        title: entry.title,
        description: entry.description,
        ...(entry.iconSvg !== undefined ? { iconSvg: entry.iconSvg } : {}),
        entry,
      })),
    ...hosted.map((harness) => {
      const entry = byId.get(cleanId(harness.harnessId));
      return {
        kind: "host" as const,
        id: harness.harnessId,
        title: harness.label,
        description: harness.description ?? entry?.description ?? "",
        ...(harness.iconSvg !== undefined ? { iconSvg: harness.iconSvg } : {}),
        placement: harness.placement,
        installUrl: harness.placement === "not_installed" ? safeHttpUrl(harness.installUrl) : null,
      };
    }),
  ];
  const matches = filterHarnesses(rows, query);
  return query.trim() ? matches : matches.toSorted((a, b) => majorRank(a) - majorRank(b));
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
