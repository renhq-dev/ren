import type { StoreAccessors } from "../storeAccessors";
import type { AcpCatalogEntry } from "@ren/protocol/acp-catalog";
import { createSignal } from "solid-js";
import {
  buildAcpAddPatch,
  buildAcpRemovePatch,
  collectHarnessIds,
  parseAcpHarnessIds,
} from "./acpHarnesses";
import { setRegisteredAlternateAccounts } from "./accountRegistry";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";
import { asRecord } from "@ren/protocol/ren/records";
import {
  isDirectoryKey,
  parseDisabledBaseHarnesses,
  parseAlternateAccounts,
  parseParentConfigDirs,
  type AlternateAccount,
} from "./harnessAccounts";
import {
  describeFailedChecks,
  normalizeHarnesses,
  sameHarness,
  type Harness,
} from "./harnessesAdmin";
import { hostHomeDir } from "../daemon/client";
import type { RenDaemonClient } from "../daemon/daemon";
import { getHostConfigStore } from "../daemon/hostConfigStore";
import {
  createAccountAuthFlow,
  resolveAddAccountTarget,
  validateAddAccountDraft,
  type AccountProbeOptions,
} from "./harnessAccountFlow";
import { createHarnessDiscovery } from "./harnessDiscovery";
import type { HarnessSnapshotInput } from "./harnesses";
import { getLiveHarnessSnapshot } from "./hostCatalog";

export interface HarnessEnvironment {
  baseUrl: string;
  env: Record<string, string>;
}

interface HarnessesStoreOptions {
  syncGlobalRegistry?: boolean | undefined;
}

export function createHarnessesStore(
  client: RenDaemonClient,
  storeOptions: HarnessesStoreOptions = {},
) {
  const syncGlobalRegistry = storeOptions.syncGlobalRegistry !== false;
  const hostConfig = getHostConfigStore(client);
  const [harnesses, setHarnesses] = createSignal<readonly Harness[] | null>(null);
  const [switching, setSwitching] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const [removingAccounts, setRemovingAccounts] = createSignal<ReadonlySet<string>>(new Set());
  const [addingHarness, setAddingHarness] = createSignal<string | null>(null);
  const [removingHarness, setRemovingHarness] = createSignal<string | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionFailure, setActionFailure] = createSignal<{
    message: string;
    harnessId: string | null;
  } | null>(null);

  let cachedConfigSource: unknown;
  let cachedHarnessConfig: Record<string, unknown> | null = null;
  let cachedAccounts: readonly AlternateAccount[] = [];
  let cachedDefaultDirs: ReadonlyMap<string, string> = new Map();
  let cachedAcpIds: ReadonlySet<string> = new Set();

  const syncDerivedConfig = () => {
    const cfg = hostConfig.config();
    if (cfg === cachedConfigSource) return;
    cachedConfigSource = cfg;
    if (!cfg) {
      cachedHarnessConfig = null;
      cachedAccounts = [];
      cachedDefaultDirs = new Map();
      cachedAcpIds = new Set();
      return;
    }
    const providers = asRecord(cfg.providers) ?? {};
    cachedHarnessConfig = providers;
    cachedAccounts = parseAlternateAccounts(providers);
    cachedDefaultDirs = parseParentConfigDirs(providers);
    cachedAcpIds = new Set(parseAcpHarnessIds(providers));
  };

  const harnessConfig = () => {
    syncDerivedConfig();
    return cachedHarnessConfig;
  };
  const accounts = () => {
    syncDerivedConfig();
    return cachedAccounts;
  };
  const accountsSynced = () => hostConfig.loaded();
  const defaultConfigDirs = () => {
    syncDerivedConfig();
    return cachedDefaultDirs;
  };

  const diagnostics = new Map<string, Promise<string>>();
  let listSeq = 0;
  let openCount = 0;
  const isOpen = () => openCount > 0;
  let activeLoad: Promise<void> | null = null;
  let queued: { kind: "reload" } | { kind: "push"; snapshot: HarnessSnapshotInput } | null = null;
  let pendingForceDetails = false;

  const discovery = createHarnessDiscovery({
    admin: client.admin,
    getHarnesses: harnesses,
    isOpen,
    onActionFailure: setActionFailure,
    onClearDiagnostic: (harnessId) => {
      diagnostics.delete(harnessId);
    },
  });

  const accountFlow = createAccountAuthFlow({
    getHarnesses: harnesses,
    getAccounts: accounts,
    accountsSynced,
    isOpen,
    refreshHarnesses: () => client.harnesses.refresh(),
    reload: () => load(false),
  });

  const syncConfigSideEffects = (harnessConfigs: Record<string, unknown> | null | undefined) => {
    const parsed = parseAlternateAccounts(harnessConfigs);
    if (syncGlobalRegistry) {
      setRegisteredAlternateAccounts(parsed, {
        disabledBaseHarnesses: parseDisabledBaseHarnesses(harnessConfigs),
      });
    }
    accountFlow.pruneRemovedAccountStates(parsed);
  };

  const readHarnessConfigs = async (options?: {
    reuseLoaded?: boolean;
  }): Promise<Record<string, unknown>> => {
    const res = await hostConfig.capture(options);
    if (res.status === "fulfilled") {
      res.commit();
      return asRecord(res.config.providers) ?? {};
    }
    if (res.status === "rejected") throw res.reason;
    return asRecord(hostConfig.config()?.providers) ?? {};
  };

  const patchHarnessConfigs = async (patch: Parameters<RenDaemonClient["config"]["patch"]>[0]) => {
    const next = await hostConfig.patch(patch);
    const providers = asRecord(next.providers) ?? {};
    syncConfigSideEffects(providers);
    return providers;
  };

  const setSwitch = (harnessId: string, enabled: boolean | null) =>
    setSwitching((prev) => {
      const next = new Map(prev);
      if (enabled === null) next.delete(harnessId);
      else next.set(harnessId, enabled);
      return next;
    });

  const settleSwitches = (list: readonly Harness[]) => {
    for (const [harnessId, enabled] of switching()) {
      if (list.find((h) => h.harnessId === harnessId)?.enabled === enabled)
        setSwitch(harnessId, null);
    }
  };

  const forgetChangedDiagnostics = (before: readonly Harness[], after: readonly Harness[]) => {
    for (const harnessId of diagnostics.keys()) {
      const was = before.find((h) => h.harnessId === harnessId);
      const now = after.find((h) => h.harnessId === harnessId);
      if (!was || !now || !sameHarness(was, now)) diagnostics.delete(harnessId);
    }
  };

  const load = async (
    refreshDetails = false,
    preloaded?: HarnessSnapshotInput,
    options?: { skipConfig?: boolean },
  ): Promise<void> => {
    if (refreshDetails) pendingForceDetails = true;
    if (harnesses() === null && activeLoad) {
      if (preloaded && queued?.kind !== "reload") {
        queued = { kind: "push", snapshot: preloaded };
      } else {
        queued = { kind: "reload" };
      }
      await activeLoad;
      return;
    }
    const seq = ++listSeq;
    const current: { run?: Promise<void> } = {};
    const run = (async () => {
      try {
        const snapshotPromise = preloaded
          ? Promise.resolve(preloaded)
          : client.harnesses.snapshot();
        const configPromise = options?.skipConfig
          ? Promise.resolve(undefined)
          : readHarnessConfigs({ reuseLoaded: hostConfig.isLive() }).catch(() => undefined);
        const [snapshot, harnessConfigs] = await Promise.all([snapshotPromise, configPromise]);
        if (seq !== listSeq) {
          if (activeLoad && activeLoad !== current.run) await activeLoad;
          return;
        }
        if (harnessConfigs !== undefined) syncConfigSideEffects(harnessConfigs);
        const prev = harnesses() ?? [];
        const list = normalizeHarnesses(snapshot.entries, prev);
        if (prev.length > 0) forgetChangedDiagnostics(prev, list);
        const forceDetails = refreshDetails || pendingForceDetails;

        if (harnesses() === null) {
          pendingForceDetails = false;
          const commitInitialDetails = await discovery.fetchInitialDetails(list, forceDetails);
          if (seq !== listSeq) {
            if (forceDetails) pendingForceDetails = true;
            return;
          }
          setHarnesses(list);
          settleSwitches(list);
          setLoadError(null);
          commitInitialDetails();
          return;
        }

        pendingForceDetails = false;
        setHarnesses(list);
        settleSwitches(list);
        setLoadError(null);
        const targets = forceDetails ? list : list.filter((h) => discovery.needsDetail(h));
        const pendingDetails = discovery.loadDetails(targets, forceDetails);
        if (forceDetails) await pendingDetails;
      } catch (err) {
        if (seq === listSeq) {
          pendingForceDetails = false;
          setLoadError(errorText(err));
        }
      } finally {
        if (activeLoad === current.run) activeLoad = null;
      }
    })();
    current.run = run;
    activeLoad = run;
    await run;
    if (queued) {
      const next = queued;
      queued = null;
      if (next.kind === "push") await load(false, next.snapshot, { skipConfig: true });
      else await load(false);
    }
  };

  const applyPush = (snap?: HarnessSnapshotInput) => {
    if (snap?.cwd) return;
    if (snap && Array.isArray(snap.entries)) {
      void load(false, snap, { skipConfig: true });
      return;
    }
    void load(false);
  };

  const acpHarnessIds = () => {
    syncDerivedConfig();
    return cachedAcpIds;
  };
  let cachedAddedHarnesses: readonly Harness[] | null | undefined;
  let cachedAddedConfig: Record<string, unknown> | null | undefined;
  let cachedAddedIds: ReadonlySet<string> = new Set();
  const addedHarnessIds = () => {
    const list = harnesses();
    const cfg = harnessConfig();
    if (list !== cachedAddedHarnesses || cfg !== cachedAddedConfig) {
      cachedAddedHarnesses = list;
      cachedAddedConfig = cfg;
      cachedAddedIds = collectHarnessIds(list ?? [], cfg);
    }
    return cachedAddedIds;
  };

  return {
    harnesses,
    accounts,
    addingHarness,
    removingHarness,
    addedHarnessIds,
    isAcpHarness: (harnessId: string) => acpHarnessIds().has(harnessId.trim().toLowerCase()),
    accountsSynced,
    accountStates: accountFlow.accountStates,
    defaultConfigDirs,
    details: discovery.details,
    phases: discovery.phases,
    switching,
    removingAccounts,
    loadError,
    homeDir: () => hostHomeDir(client),
    clearTransientAccountStates: accountFlow.clearTransientAccountStates,
    verifyAccountSignIn: (
      parentHarnessId: string,
      accountId: string,
      options?: AccountProbeOptions,
    ): Promise<void> => accountFlow.probeAccount(parentHarnessId, accountId, "sign_in", options),
    checkError: () => describeFailedChecks(harnesses() ?? [], discovery.failedChecks()),
    actionError: () => actionFailure()?.message ?? null,
    actionErrorFor: (harnessId: string) => {
      const failure = actionFailure();
      return failure && (failure.harnessId === harnessId || failure.harnessId === null)
        ? failure.message
        : null;
    },
    dismissError: () => setActionFailure(null),
    retry: async () => {
      const failed = discovery.failedChecks();
      await load(false);
      await discovery.loadDetails(
        (harnesses() ?? []).filter((h) => failed.has(h.harnessId)),
        true,
      );
    },
    open: (options?: { preserveDetails?: boolean }) => {
      openCount += 1;
      setActionFailure(null);
      diagnostics.clear();
      discovery.resetOnOpen(options);
      const offProviders = client.harnesses.subscribe(applyPush, {
        onRestored: () => void load(false),
      });
      const offConfig = hostConfig.subscribe((cfg) => {
        if (cfg) syncConfigSideEffects(asRecord(cfg.providers) ?? {});
      });
      void load(false, getLiveHarnessSnapshot(client) ?? undefined);
      return () => {
        offProviders();
        offConfig();
        openCount -= 1;
        if (isOpen()) return;
        discovery.closeObservers();
        accountFlow.clearTransientAccountStates();
      };
    },
    refresh: async () => {
      setActionFailure(null);
      diagnostics.clear();
      accountFlow.clearTransientAccountStates();
      try {
        await client.harnesses.refresh();
        await load(true);
      } catch (err) {
        setActionFailure({
          message: i18n().t("locations.harnesses.error.refreshFailed", { detail: errorText(err) }),
          harnessId: null,
        });
      }
    },
    update: discovery.update,
    setEnabled: async (harnessId: string, enabled: boolean) => {
      if (switching().has(harnessId)) return;
      const label = harnesses()?.find((h) => h.harnessId === harnessId)?.label ?? harnessId;
      setActionFailure(null);
      setSwitch(harnessId, enabled);
      try {
        await patchHarnessConfigs({ providers: { [harnessId]: { enabled } } });
        await client.harnesses.refresh();
        await load(false);
      } catch (err) {
        setSwitch(harnessId, null);
        setActionFailure({
          message: i18n().t(
            enabled
              ? "locations.harnesses.error.turnOnFailed"
              : "locations.harnesses.error.turnOffFailed",
            { label, detail: errorText(err) },
          ),
          harnessId,
        });
      }
    },
    environment: (id: string): HarnessEnvironment => {
      const entry = hostConfig.config()?.providers[id];
      const baseUrl = entry?.instanceSettings?.baseUrl;
      return {
        baseUrl: typeof baseUrl === "string" ? baseUrl : "",
        env: Object.fromEntries(
          Object.entries(entry?.env ?? {}).filter(([key]) => !isDirectoryKey(key)),
        ),
      };
    },
    saveEnvironment: async (id: string, initial: HarnessEnvironment, next: HarnessEnvironment) => {
      try {
        await readHarnessConfigs();
        const entry = hostConfig.config()?.providers[id];
        const env = { ...entry?.env };
        for (const key of Object.keys(initial.env)) {
          if (!Object.hasOwn(next.env, key)) delete env[key];
        }
        for (const [key, value] of Object.entries(next.env)) {
          if (initial.env[key] !== value && !isDirectoryKey(key)) env[key] = value;
        }
        const instanceSettings = { ...entry?.instanceSettings };
        if (next.baseUrl) instanceSettings.baseUrl = next.baseUrl;
        else delete instanceSettings.baseUrl;
        await patchHarnessConfigs({
          providers: {
            [id]: {
              env,
              ...(next.baseUrl !== initial.baseUrl ? { instanceSettings } : {}),
            },
          },
        });
        return { ok: true } as const;
      } catch (err) {
        return { ok: false, error: errorText(err) } as const;
      }
    },
    addAccount: async (
      parentHarnessId: string,
      input: {
        name: string;
        configDir: string | null;
        shareStaticConfig?: boolean;
        baseUrl?: string;
        env?: Record<string, string>;
      },
      options?: AccountProbeOptions,
    ): Promise<
      | { ok: true; id: string; configDir: string | null }
      | { ok: false; error: string; field?: "name" | "configDir" }
    > => {
      const homeDir = hostHomeDir(client);
      const draft = validateAddAccountDraft(parentHarnessId, input, homeDir);
      if (!draft.ok) return draft;
      const existingConfig = await readHarnessConfigs().catch(() => undefined);
      const target = resolveAddAccountTarget({
        spec: draft.spec,
        label: draft.label,
        configDir: draft.configDir,
        homeDir,
        existingConfig,
        fallbackAccounts: accounts(),
        fallbackConfigDirs: defaultConfigDirs(),
        harnesses: harnesses(),
      });
      if (!target.ok) return target;

      setActionFailure(null);
      try {
        await patchHarnessConfigs({
          providers: {
            [target.id]: {
              extends: draft.spec.parentHarnessId,
              label: draft.label,
              instanceSettings: {
                ...(draft.configDir === null
                  ? {
                      [draft.spec.dirKey]: { mode: "managed" },
                      shareStaticConfig: input.shareStaticConfig ?? false,
                    }
                  : { [draft.spec.dirKey]: { mode: "custom", path: draft.configDir } }),
                ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
              },
              ...(input.env && Object.keys(input.env).length ? { env: input.env } : {}),
            },
          },
        });
        void accountFlow.probeAccount(draft.spec.parentHarnessId, target.id, "setup", options);
        return { ok: true, id: target.id, configDir: draft.configDir };
      } catch (err) {
        const message = i18n().t("locations.harnesses.error.addFailed", {
          label: draft.label,
          detail: errorText(err),
        });
        setActionFailure({ message, harnessId: draft.spec.parentHarnessId });
        return { ok: false, error: message };
      }
    },
    removeAccount: async (
      parentHarnessId: string,
      accountId: string,
      label: string,
    ): Promise<boolean> => {
      if (removingAccounts().has(accountId)) return false;
      setActionFailure(null);
      setRemovingAccounts((prev) => new Set(prev).add(accountId));
      try {
        await patchHarnessConfigs({ removeProviders: [accountId] });
        accountFlow.dropAccountState(accountId);
        await client.harnesses.refresh();
        await load(false);
        return true;
      } catch (err) {
        setActionFailure({
          message: i18n().t("locations.harnesses.error.removeFailed", {
            label,
            detail: errorText(err),
          }),
          harnessId: parentHarnessId,
        });
        return false;
      } finally {
        setRemovingAccounts((prev) => {
          if (!prev.has(accountId)) return prev;
          const next = new Set(prev);
          next.delete(accountId);
          return next;
        });
      }
    },
    addHarness: async (
      entry: AcpCatalogEntry,
    ): Promise<{ ok: true } | { ok: false; error: string | null }> => {
      if (addingHarness() !== null) return { ok: false, error: null };
      setAddingHarness(entry.id);
      try {
        const current = await readHarnessConfigs();
        syncConfigSideEffects(current);
        const patch = buildAcpAddPatch(entry, collectHarnessIds(harnesses() ?? [], current));
        if (!patch) return { ok: false, error: null };
        await patchHarnessConfigs(patch);
        await client.harnesses.refresh();
        await load(false);
        await discovery.waitForDetail(entry.id);
        if (
          !discovery.details().has(entry.id) &&
          harnesses()?.some((h) => h.harnessId === entry.id)
        ) {
          await discovery.loadDetail(entry.id, false);
          await discovery.waitForDetail(entry.id);
        }
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: i18n().t("locations.harnesses.error.addFailed", {
            label: entry.title,
            detail: errorText(err),
          }),
        };
      } finally {
        setAddingHarness(null);
      }
    },
    removeHarness: async (harnessId: string, label: string): Promise<boolean> => {
      if (removingHarness() !== null) return false;
      setActionFailure(null);
      setRemovingHarness(harnessId);
      try {
        const patch = buildAcpRemovePatch(harnessId, await readHarnessConfigs());
        if (!patch) throw new Error(i18n().t("locations.harnesses.error.notAdded"));
        await patchHarnessConfigs(patch);
        diagnostics.delete(harnessId);
        discovery.invalidateDetail(harnessId);
        await client.harnesses.refresh();
        await load(false);
        return true;
      } catch (err) {
        setActionFailure({
          message: i18n().t("locations.harnesses.error.removeFailed", {
            label,
            detail: errorText(err),
          }),
          harnessId,
        });
        return false;
      } finally {
        setRemovingHarness(null);
      }
    },
    diagnostic: (harnessId: string): Promise<string> => {
      const known = diagnostics.get(harnessId);
      if (known) return known;
      const pending = client.harnesses.diagnostic(harnessId).then((res) => res.diagnostic);
      diagnostics.set(harnessId, pending);
      pending.catch(() => {
        if (diagnostics.get(harnessId) === pending) diagnostics.delete(harnessId);
      });
      return pending;
    },
  };
}

export type HarnessesStore = StoreAccessors<ReturnType<typeof createHarnessesStore>>;

const syncedStores = new WeakMap<RenDaemonClient, HarnessesStore>();
const scopedStores = new WeakMap<RenDaemonClient, HarnessesStore>();

export function getHarnessesStore(
  client: RenDaemonClient,
  options?: HarnessesStoreOptions,
): HarnessesStore {
  const stores = options?.syncGlobalRegistry === false ? scopedStores : syncedStores;
  const existing = stores.get(client);
  if (existing) return existing;
  const store = createHarnessesStore(client, options);
  stores.set(client, store);
  return store;
}
