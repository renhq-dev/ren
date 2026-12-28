import {
  formatAccountLabel,
  formatHarnessLabel,
  formatReasoningLabel,
  resolveParentHarness,
  type HarnessCatalogEntry,
  type ModelOption,
  type PermissionOption,
} from "./models";
import type { AgentMode } from "@ren/protocol/agent-types";
import type { RenDaemonClient } from "../daemon/daemon";
import { readStoredJson, writeStoredJson } from "../platform/browserStorage";
import { hydrateAlternateAccounts } from "./accountRegistry";
import { isRecord } from "@ren/protocol/ren/records";

const HARNESS_META_KEY = "ren.providerMeta.v1";
const HARNESS_ORDER = ["antigravity", "claude", "codex"];

function readEntries(list: unknown): HarnessCatalogEntry[] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (c): c is HarnessCatalogEntry =>
      isRecord(c) &&
      typeof c.provider === "string" &&
      Array.isArray(c.models) &&
      Array.isArray(c.modes),
  );
}

function toModelOption(model: {
  id: string;
  label: string;
  description?: string | undefined;
  isDefault?: boolean | undefined;
  legacy?: boolean | undefined;
  thinkingOptions?: readonly { id: string; label: string }[] | undefined;
  defaultThinkingOptionId?: string | undefined;
}): ModelOption {
  return {
    id: model.id,
    label: model.label || model.id,
    description: model.description ?? null,
    isDefault: Boolean(model.isDefault),
    legacy: Boolean(model.legacy),
    thinkingOptions: (model.thinkingOptions ?? []).map(({ id, label }) => ({
      id,
      label: formatReasoningLabel(label) || formatReasoningLabel(id),
    })),
    defaultThinkingOptionId: model.defaultThinkingOptionId ?? null,
  };
}

function toPermissionOption(mode: AgentMode & { permissionTier?: string }): PermissionOption {
  return {
    id: mode.id,
    label: mode.label || mode.id,
    description: mode.description ?? null,
    icon: mode.icon ?? null,
    permissionTier: mode.permissionTier ?? null,
  };
}

async function readHarnessEntry(
  client: Pick<RenDaemonClient, "providers">,
  harnessId: string,
  known: ReadonlyMap<string, HarnessCatalogEntry>,
): Promise<HarnessCatalogEntry> {
  const [modelsRes, permissionsRes] = await Promise.all([
    client.providers.listModels(harnessId).catch(() => null),
    client.providers.listModes(harnessId).catch(() => null),
  ]);
  const cached = known.get(harnessId);
  const parentHarnessId = cached?.parentProvider ?? resolveParentHarness(harnessId);
  return {
    provider: harnessId,
    label: cached?.label ?? formatHarnessLabel(harnessId),
    ...(parentHarnessId
      ? {
          parentProvider: parentHarnessId,
          accountLabel:
            cached?.accountLabel ?? formatAccountLabel(harnessId, null, parentHarnessId),
        }
      : {}),
    defaultModeId: cached?.defaultModeId ?? null,
    models: modelsRes?.models?.map(toModelOption) ?? cached?.models ?? [],
    modes: permissionsRes?.modes?.map(toPermissionOption) ?? cached?.modes ?? [],
  };
}

function harnessSortRank(harnessId: string): number {
  const idx = HARNESS_ORDER.indexOf(harnessId.toLowerCase());
  return idx === -1 ? HARNESS_ORDER.length : idx;
}

type HarnessSortKey = Pick<HarnessCatalogEntry, "provider" | "label">;

export function compareHarnesses(a: HarnessSortKey, b: HarnessSortKey): number {
  const rank = harnessSortRank(a.provider) - harnessSortRank(b.provider);
  return (
    rank ||
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
    a.provider.localeCompare(b.provider)
  );
}

interface HarnessCatalogLoad {
  entries: HarnessCatalogEntry[];
  settled: boolean;
  loading: readonly string[];
}

interface CatalogPersistence {
  load: () => { catalog: HarnessCatalogEntry[]; missing: HarnessCatalogEntry[] };
  save: (catalog: HarnessCatalogEntry[], known: ReadonlyMap<string, HarnessCatalogEntry>) => void;
}

function createCatalogCache(persistence?: CatalogPersistence) {
  const initial = persistence?.load() ?? { catalog: [], missing: [] };
  let entries = initial.catalog;
  const known = new Map<string, HarnessCatalogEntry>(
    [...initial.missing, ...initial.catalog].map((entry) => [entry.provider, entry]),
  );
  let generation = 0;
  let commits = 0;
  let latest: Promise<HarnessCatalogLoad | null> | undefined;

  const persist = () => persistence?.save(entries, known);

  const commit = (next: HarnessCatalogEntry[] | null) => {
    commits += 1;
    if (!next) return;
    entries = next;
    persist();
  };

  const readInto = async (
    client: Pick<RenDaemonClient, "providers">,
    isCurrent: () => boolean,
    gen: number,
  ): Promise<HarnessCatalogLoad | null> => {
    const live = () => gen === generation && isCurrent();
    try {
      const snap = await client.providers.snapshot();
      if (!live()) return null;
      const available = snap.entries.filter(
        (entry) => entry.enabled && (entry.status === "ready" || entry.status === "loading"),
      );
      const resolved = available.map((entry): HarnessCatalogEntry => {
        const cached = known.get(entry.provider);
        const parents = new Map(entry.extends ? [[entry.provider, entry.extends]] : []);
        const next: HarnessCatalogEntry = {
          provider: entry.provider,
          label: formatHarnessLabel(entry.provider, entry.label, parents),
          ...(entry.extends
            ? {
                parentProvider: entry.extends,
                accountLabel: formatAccountLabel(entry.provider, entry.label, entry.extends),
              }
            : {}),
          defaultModeId: entry.defaultModeId ?? cached?.defaultModeId ?? null,
          models: entry.models?.length ? entry.models.map(toModelOption) : (cached?.models ?? []),
          modes: entry.modes?.length ? entry.modes.map(toPermissionOption) : (cached?.modes ?? []),
        };
        return cached && JSON.stringify(cached) === JSON.stringify(next) ? cached : next;
      });
      for (const entry of resolved) known.set(entry.provider, entry);

      const nonEmpty = resolved.filter((entry) => entry.models.length > 0).sort(compareHarnesses);

      const loading = available
        .filter((entry) => entry.status === "loading")
        .map((entry) => entry.provider);
      if (nonEmpty.length > 0 || loading.length === 0) {
        commit(nonEmpty);
        return { entries: nonEmpty, settled: true, loading };
      }
      commit(null);
    } catch {
      return live() ? { entries, settled: false, loading: [] } : null;
    }

    return { entries, settled: false, loading: [] };
  };

  return {
    getCached: () => entries,
    getKnown: (harnessId: string) => known.get(harnessId) ?? null,
    fetchEntry: async (
      client: Pick<RenDaemonClient, "providers">,
      harnessId: string,
    ): Promise<HarnessCatalogEntry> => {
      const commitsAt = commits;
      const entry = await readHarnessEntry(client, harnessId, known);
      if (commitsAt !== commits) return known.get(harnessId) ?? entry;
      known.set(harnessId, entry);
      persist();
      return entry;
    },
    load: (
      client: Pick<RenDaemonClient, "providers">,
      isCurrent: () => boolean = () => true,
    ): Promise<HarnessCatalogLoad | null> => {
      const sharedIsCurrent = persistence ? isCurrent : () => true;
      const gen = ++generation;
      const read = readInto(client, sharedIsCurrent, gen).then((result) => {
        if (result || !sharedIsCurrent() || gen === generation) return result;
        return latest ?? null;
      });
      latest = read;
      return read.then((result) => (isCurrent() ? result : null));
    },
  };
}

type CatalogCache = ReturnType<typeof createCatalogCache>;

const primaryStorage: CatalogPersistence = {
  load: () => {
    const parsed = readStoredJson(HARNESS_META_KEY);
    if (!isRecord(parsed)) return { catalog: [], missing: [] };
    return { catalog: readEntries(parsed.catalog), missing: readEntries(parsed.missing) };
  },
  save: (catalog, known) => {
    writeStoredJson(HARNESS_META_KEY, {
      catalog,
      missing: [...known.values()].filter((entry) => !catalog.includes(entry)),
    });
  },
};

export const primaryHarnessCatalog = createCatalogCache(primaryStorage);
hydrateAlternateAccounts(primaryHarnessCatalog.getCached());
const hostCatalogs = new WeakMap<RenDaemonClient["providers"], CatalogCache>();

export function hostHarnessCatalog(client: Pick<RenDaemonClient, "providers">): CatalogCache {
  const existing = hostCatalogs.get(client.providers);
  if (existing) return existing;
  const cache = createCatalogCache();
  hostCatalogs.set(client.providers, cache);
  return cache;
}
