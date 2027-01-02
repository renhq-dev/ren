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
import { sameValue } from "../sameValue";
import { isRecord } from "@ren/protocol/ren/records";

const HARNESS_META_KEY = "ren.providerMeta.v1";
const HARNESS_ORDER = ["antigravity", "claude", "codex"];

function storeEntry({
  harnessId,
  parentHarnessId,
  defaultPermissionId,
  permissions,
  models,
  ...entry
}: HarnessCatalogEntry) {
  return {
    ...entry,
    provider: harnessId,
    parentProvider: parentHarnessId,
    defaultModeId: defaultPermissionId,
    modes: permissions,
    models: models.map(({ reasoningOptions, defaultReasoningId, ...model }) => ({
      ...model,
      thinkingOptions: reasoningOptions,
      defaultThinkingOptionId: defaultReasoningId,
    })),
  };
}

function readEntries(list: unknown): HarnessCatalogEntry[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (entry): entry is ReturnType<typeof storeEntry> =>
        isRecord(entry) &&
        typeof entry.provider === "string" &&
        Array.isArray(entry.models) &&
        entry.models.every(isRecord) &&
        Array.isArray(entry.modes),
    )
    .map(({ provider, parentProvider, defaultModeId, modes, models, ...entry }) => ({
      ...entry,
      harnessId: provider,
      ...(parentProvider !== undefined && { parentHarnessId: parentProvider }),
      ...(defaultModeId !== undefined && { defaultPermissionId: defaultModeId }),
      permissions: modes,
      models: models.map(({ thinkingOptions, defaultThinkingOptionId, ...model }) => ({
        ...model,
        reasoningOptions: thinkingOptions,
        ...(defaultThinkingOptionId !== undefined && {
          defaultReasoningId: defaultThinkingOptionId,
        }),
      })),
    }));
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
    reasoningOptions: (model.thinkingOptions ?? []).map(({ id, label }) => ({
      id,
      label: formatReasoningLabel(label) || formatReasoningLabel(id),
    })),
    defaultReasoningId: model.defaultThinkingOptionId ?? null,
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
  client: Pick<RenDaemonClient, "harnesses">,
  harnessId: string,
  known: ReadonlyMap<string, HarnessCatalogEntry>,
): Promise<HarnessCatalogEntry> {
  const [modelsRes, permissionsRes] = await Promise.all([
    client.harnesses.listModels(harnessId).catch(() => null),
    client.harnesses.listModes(harnessId).catch(() => null),
  ]);
  const cached = known.get(harnessId);
  const parentHarnessId = cached?.parentHarnessId ?? resolveParentHarness(harnessId);
  return {
    harnessId,
    label: cached?.label ?? formatHarnessLabel(harnessId),
    ...(parentHarnessId
      ? {
          parentHarnessId,
          accountLabel:
            cached?.accountLabel ?? formatAccountLabel(harnessId, null, parentHarnessId),
        }
      : {}),
    defaultPermissionId: cached?.defaultPermissionId ?? null,
    models: modelsRes?.models?.map(toModelOption) ?? cached?.models ?? [],
    permissions: permissionsRes?.modes?.map(toPermissionOption) ?? cached?.permissions ?? [],
  };
}

function harnessSortRank(harnessId: string): number {
  const idx = HARNESS_ORDER.indexOf(harnessId.toLowerCase());
  return idx === -1 ? HARNESS_ORDER.length : idx;
}

type HarnessSortKey = Pick<HarnessCatalogEntry, "harnessId" | "label">;

export function compareHarnesses(a: HarnessSortKey, b: HarnessSortKey): number {
  const rank = harnessSortRank(a.harnessId) - harnessSortRank(b.harnessId);
  return (
    rank ||
    a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
    a.harnessId.localeCompare(b.harnessId)
  );
}

export type HarnessSnapshotInput = Pick<
  Awaited<ReturnType<RenDaemonClient["harnesses"]["snapshot"]>>,
  "entries"
> & { cwd?: string | null | undefined };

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
    [...initial.missing, ...initial.catalog].map((entry) => [entry.harnessId, entry]),
  );
  let generation = 0;
  let commits = 0;
  let latest: Promise<HarnessCatalogLoad | null> | undefined;
  let inFlight: {
    harnesses: RenDaemonClient["harnesses"];
    gen: number;
    waiters: Set<() => boolean>;
    promise: Promise<HarnessCatalogLoad | null>;
  } | null = null;
  let latestRawSnapshot: HarnessSnapshotInput | null = null;

  const persist = () => persistence?.save(entries, known);

  const commit = (next: HarnessCatalogEntry[] | null) => {
    commits += 1;
    if (!next) return;
    entries = next;
    persist();
  };

  const resolveSnapshot = (snap: HarnessSnapshotInput): HarnessCatalogLoad => {
    const available = snap.entries.filter(
      (entry) => entry.enabled && (entry.status === "ready" || entry.status === "loading"),
    );
    const resolved = available.map((entry): HarnessCatalogEntry => {
      const cached = known.get(entry.provider);
      const parents = new Map(entry.extends ? [[entry.provider, entry.extends]] : []);
      const next: HarnessCatalogEntry = {
        harnessId: entry.provider,
        label: formatHarnessLabel(entry.provider, entry.label, parents),
        ...(entry.extends
          ? {
              parentHarnessId: entry.extends,
              accountLabel: formatAccountLabel(entry.provider, entry.label, entry.extends),
            }
          : {}),
        defaultPermissionId: entry.defaultModeId ?? cached?.defaultPermissionId ?? null,
        models: entry.models?.length ? entry.models.map(toModelOption) : (cached?.models ?? []),
        permissions: entry.modes?.length
          ? entry.modes.map(toPermissionOption)
          : (cached?.permissions ?? []),
      };
      return cached && sameValue(cached, next) ? cached : next;
    });
    for (const entry of resolved) known.set(entry.harnessId, entry);

    const nonEmpty = resolved.filter((entry) => entry.models.length > 0).sort(compareHarnesses);

    const loading = available
      .filter((entry) => entry.status === "loading")
      .map((entry) => entry.provider);
    if (nonEmpty.length > 0 || loading.length === 0) {
      if (!snap.cwd) latestRawSnapshot = snap;
      commit(nonEmpty);
      return { entries: nonEmpty, settled: true, loading };
    }
    commit(null);
    return { entries, settled: false, loading: [] };
  };

  const readInto = async (
    client: Pick<RenDaemonClient, "harnesses">,
    isCurrent: () => boolean,
    gen: number,
  ): Promise<HarnessCatalogLoad | null> => {
    const live = () => gen === generation && isCurrent();
    try {
      const snap = await client.harnesses.snapshot();
      if (!live()) return null;
      return resolveSnapshot(snap);
    } catch {
      return live() ? { entries, settled: false, loading: [] } : null;
    }
  };

  return {
    getCached: () => entries,
    getKnown: (harnessId: string) => known.get(harnessId) ?? null,
    getRawSnapshot: () => latestRawSnapshot,
    fetchEntry: async (
      client: Pick<RenDaemonClient, "harnesses">,
      harnessId: string,
    ): Promise<HarnessCatalogEntry> => {
      const commitsAt = commits;
      const entry = await readHarnessEntry(client, harnessId, known);
      if (commitsAt !== commits) return known.get(harnessId) ?? entry;
      known.set(harnessId, entry);
      persist();
      return entry;
    },
    applySnapshot: (snap: HarnessSnapshotInput): HarnessCatalogLoad => {
      generation += 1;
      inFlight = null;
      const result = resolveSnapshot(snap);
      latest = Promise.resolve(result);
      return result;
    },
    load: (
      client: Pick<RenDaemonClient, "harnesses">,
      isCurrent: () => boolean = () => true,
      options?: { force?: boolean },
    ): Promise<HarnessCatalogLoad | null> => {
      if (
        !options?.force &&
        inFlight &&
        inFlight.harnesses === client.harnesses &&
        inFlight.gen === generation
      ) {
        inFlight.waiters.add(isCurrent);
        return inFlight.promise.then((result) => (isCurrent() ? result : null));
      }
      const waiters = new Set<() => boolean>([isCurrent]);
      const sharedIsCurrent = persistence ? () => [...waiters].some((fn) => fn()) : () => true;
      const gen = ++generation;
      const read = readInto(client, sharedIsCurrent, gen).then((result) => {
        if (inFlight?.promise === read) inFlight = null;
        if (result || !sharedIsCurrent() || gen === generation) return result;
        return latest ?? null;
      });
      inFlight = { harnesses: client.harnesses, gen, waiters, promise: read };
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
      catalog: catalog.map(storeEntry),
      missing: [...known.values()].filter((entry) => !catalog.includes(entry)).map(storeEntry),
    });
  },
};

export const primaryHarnessCatalog = createCatalogCache(primaryStorage);
hydrateAlternateAccounts(primaryHarnessCatalog.getCached());
const hostCatalogs = new WeakMap<RenDaemonClient["harnesses"], CatalogCache>();

export function hostHarnessCatalog(client: Pick<RenDaemonClient, "harnesses">): CatalogCache {
  const existing = hostCatalogs.get(client.harnesses);
  if (existing) return existing;
  const cache = createCatalogCache();
  hostCatalogs.set(client.harnesses, cache);
  return cache;
}
