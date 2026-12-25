import type { AcpCatalogEntry } from "@ren/protocol/acp-catalog";
import { batch, createSignal } from "solid-js";
import {
  buildAcpAddPatch,
  buildAcpRemovePatch,
  collectHarnessIds,
  parseAcpHarnessIds,
} from "./acpHarnesses";
import { buildParentHarnessByAccountId, setRegisteredAlternateAccounts } from "./accountRegistry";
import { errorText } from "../errorText";
import {
  buildAlternateAccountId,
  expandAccountConfigDir,
  findAccountConfigDirConflict,
  getAccountHarnessSpec,
  parseDisabledBaseHarnesses,
  parseAlternateAccounts,
  parseParentConfigDirs,
  type AccountVerificationState,
  type AlternateAccount,
} from "./harnessAccounts";
import {
  describeFailedChecks,
  isActiveHarness,
  normalizeHarnesses,
  sameHarness,
  type Harness,
  type HarnessDetail,
} from "./harnessesAdmin";
import { hostHomeDir, type UsageReportEntry } from "../daemon/client";
import type { AdminClient, RenDaemonClient } from "../daemon/daemon";

type AccountAuthOutcome =
  | { kind: "signed_in" }
  | { kind: "not_signed_in" }
  | { kind: "error"; message: string };

interface AccountAuthInput {
  account: Pick<AlternateAccount, "id" | "parentHarnessId">;
  harnesses: readonly Harness[];
  usageReports: readonly UsageReportEntry[];
  parentHarnessByAccountId?: ReadonlyMap<string, string>;
  refreshError?: string | null;
}

function defaultEvaluateAccountAuth(input: AccountAuthInput): AccountAuthOutcome {
  const cleanId = input.account.id.trim().toLowerCase();
  const harness = input.harnesses.find((entry) => entry.provider.trim().toLowerCase() === cleanId);
  if (harness?.authStatus === "not_signed_in") return { kind: "not_signed_in" };
  if (harness && (harness.status === "error" || harness.error)) {
    return { kind: "error", message: harness.error ?? "Couldn't verify sign-in." };
  }
  if (harness?.authStatus === "ready") return { kind: "signed_in" };
  const failure = input.refreshError?.trim();
  return failure ? { kind: "error", message: failure } : { kind: "not_signed_in" };
}

type HarnessUpdatePhase = "updating" | "updated";
type UpdateOperation = NonNullable<
  Awaited<ReturnType<AdminClient["updateProvider"]>>["update"]
>["operation"];

interface AccountProbeOptions {
  sync?: (() => void | Promise<void>) | undefined;
  getUsageReports?: (() => readonly UsageReportEntry[]) | undefined;
  evaluateAuth?: ((input: AccountAuthInput) => AccountAuthOutcome) | undefined;
  isActive?: (() => boolean) | undefined;
}

const UPDATED_LINGER_MS = 2000;
export const SIGNED_IN_LINGER_MS = 4000;

interface HarnessesStoreOptions {
  syncGlobalRegistry?: boolean | undefined;
}

export function createHarnessesStore(
  client: RenDaemonClient,
  storeOptions: HarnessesStoreOptions = {},
) {
  const syncGlobalRegistry = storeOptions.syncGlobalRegistry !== false;
  const [harnesses, setHarnesses] = createSignal<readonly Harness[] | null>(null);
  const [accounts, setAccounts] = createSignal<readonly AlternateAccount[]>([]);
  const [accountsSynced, setAccountsSynced] = createSignal(false);
  const [accountStates, setAccountStates] = createSignal<
    ReadonlyMap<string, AccountVerificationState>
  >(new Map());
  const [defaultConfigDirs, setDefaultConfigDirs] = createSignal<ReadonlyMap<string, string>>(
    new Map(),
  );
  const [details, setDetails] = createSignal<ReadonlyMap<string, HarnessDetail>>(new Map());
  const [phases, setPhases] = createSignal<ReadonlyMap<string, HarnessUpdatePhase>>(new Map());
  const [switching, setSwitching] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const [removingAccounts, setRemovingAccounts] = createSignal<ReadonlySet<string>>(new Set());
  const [harnessConfig, setHarnessConfig] = createSignal<Record<string, unknown> | null>(null);
  const [addingHarness, setAddingHarness] = createSignal<string | null>(null);
  const [removingHarness, setRemovingHarness] = createSignal<string | null>(null);
  const [failedChecks, setFailedChecks] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionFailure, setActionFailure] = createSignal<{
    message: string;
    harnessId: string | null;
  } | null>(null);

  const accountGens = new Map<string, number>();
  const accountTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const clearAccountTimer = (accountId: string) => {
    const timer = accountTimers.get(accountId);
    if (timer !== undefined) {
      clearTimeout(timer);
      accountTimers.delete(accountId);
    }
  };

  const setAccountState = (accountId: string, state: AccountVerificationState | null) =>
    setAccountStates((prev) => {
      if (state === null && !prev.has(accountId)) return prev;
      const next = new Map(prev);
      if (state === null) next.delete(accountId);
      else next.set(accountId, state);
      return next;
    });

  const bumpAccountGen = (accountId: string): number => {
    clearAccountTimer(accountId);
    const gen = (accountGens.get(accountId) ?? 0) + 1;
    accountGens.set(accountId, gen);
    return gen;
  };

  const dropAccountState = (accountId: string) => {
    bumpAccountGen(accountId);
    setAccountState(accountId, null);
  };

  const clearTransientAccountStates = (parentHarnessId?: string) => {
    const cleanParent = parentHarnessId?.trim().toLowerCase() ?? null;
    const byId = new Map(accounts().map((account) => [account.id, account]));
    const matchesScope = (accountId: string) => {
      if (!cleanParent) return true;
      const account = byId.get(accountId);
      if (account) return account.parentHarnessId === cleanParent;
      return accountId.toLowerCase().startsWith(`${cleanParent}-`);
    };
    for (const accountId of accountTimers.keys()) {
      if (matchesScope(accountId)) clearAccountTimer(accountId);
    }
    setAccountStates((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const [accountId, state] of prev) {
        if (!matchesScope(accountId)) continue;
        if (state.kind !== "setting_up" && state.kind !== "checking_sign_in") {
          next.delete(accountId);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const pruneRemovedAccountStates = (present: readonly AlternateAccount[]) => {
    const ids = new Set(present.map((account) => account.id));
    for (const accountId of accountTimers.keys()) {
      if (!ids.has(accountId)) clearAccountTimer(accountId);
    }
    setAccountStates((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const accountId of prev.keys()) {
        if (!ids.has(accountId)) {
          bumpAccountGen(accountId);
          next.delete(accountId);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const commitHarnessConfigs = (harnessConfigs: Record<string, unknown> | null | undefined) => {
    const parsed = parseAlternateAccounts(harnessConfigs);
    if (syncGlobalRegistry) {
      setRegisteredAlternateAccounts(parsed, {
        disabledBaseHarnesses: parseDisabledBaseHarnesses(harnessConfigs),
      });
    }
    batch(() => {
      setHarnessConfig(harnessConfigs ?? {});
      setAccounts(parsed);
      setAccountsSynced(true);
      setDefaultConfigDirs(parseParentConfigDirs(harnessConfigs));
      pruneRemovedAccountStates(parsed);
    });
  };

  const readHarnessConfigs = async () => (await client.config.get()).config.providers;
  const patchHarnessConfigs = async (patch: Parameters<RenDaemonClient["config"]["patch"]>[0]) =>
    commitHarnessConfigs((await client.config.patch(patch)).config.providers);

  const tracked = new Set<string>();
  const detailed = new Map<string, boolean>();
  const observed = new Map<string, () => void>();
  const detailSeq = new Map<string, number>();
  const detailInFlight = new Map<string, Promise<void>>();
  const diagnostics = new Map<string, Promise<string>>();
  let listSeq = 0;
  let openCount = 0;
  const isOpen = () => openCount > 0;
  let activeLoad: Promise<void> | null = null;
  let queuedReload = false;
  let pendingForceDetails = false;

  const patchDetail = (harnessId: string, patch: Partial<HarnessDetail>) =>
    setDetails((prev) =>
      new Map(prev).set(harnessId, {
        installation: null,
        updateCheck: null,
        ...prev.get(harnessId),
        ...patch,
      }),
    );

  const setPhase = (harnessId: string, phase: HarnessUpdatePhase | null) =>
    setPhases((prev) => {
      const next = new Map(prev);
      if (phase) next.set(harnessId, phase);
      else next.delete(harnessId);
      return next;
    });

  const failUpdate = (harnessId: string, message: string, problem = "Couldn't update") => {
    const label = harnesses()?.find((h) => h.provider === harnessId)?.label ?? harnessId;
    batch(() => {
      setPhase(harnessId, null);
      setActionFailure({ message: `${problem} ${label}. ${message}`, harnessId });
    });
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
      if (list.find((h) => h.provider === harnessId)?.enabled === enabled)
        setSwitch(harnessId, null);
    }
  };

  const forgetChangedDiagnostics = (before: readonly Harness[], after: readonly Harness[]) => {
    for (const harnessId of diagnostics.keys()) {
      const was = before.find((h) => h.provider === harnessId);
      const now = after.find((h) => h.provider === harnessId);
      if (!was || !now || !sameHarness(was, now)) diagnostics.delete(harnessId);
    }
  };

  const recheck = (harnessId: string, phase: HarnessUpdatePhase | null) => {
    diagnostics.delete(harnessId);
    batch(() => {
      setPhase(harnessId, phase);
      patchDetail(harnessId, { updateCheck: null });
    });
    void loadDetail(harnessId, true);
  };

  const settle = (harnessId: string, operation: UpdateOperation) => {
    if (operation.status === "failed") {
      failUpdate(harnessId, operation.message);
      return;
    }
    recheck(harnessId, "updated");
    setTimeout(() => {
      if (phases().get(harnessId) === "updated") setPhase(harnessId, null);
    }, UPDATED_LINGER_MS);
  };

  const applyOperation = (harnessId: string, operation: UpdateOperation | null) => {
    if (operation?.status === "running") {
      tracked.add(harnessId);
      setPhase(harnessId, "updating");
      return;
    }
    if (!tracked.delete(harnessId)) return;
    if (operation) settle(harnessId, operation);
    else recheck(harnessId, null);
  };

  const observeUpdates = (harnessId: string) => {
    if (!isOpen() || observed.has(harnessId)) return;
    const sub = client.admin.observeProviderUpdates(harnessId);
    const off = sub.subscribe({
      snapshot: (snapshot) => applyOperation(harnessId, snapshot.update?.operation ?? null),
      update: (msg) => {
        if (msg.type === "provider.installation.update.progress") {
          applyOperation(harnessId, msg.payload.operation);
        }
      },
      error: (err) => {
        observed.delete(harnessId);
        if (tracked.delete(harnessId)) {
          failUpdate(harnessId, errorText(err), "Couldn't follow the update of");
        }
      },
    });
    observed.set(harnessId, () => {
      off();
      void sub.release().catch(() => {});
    });
  };

  interface DetailResult {
    harness: string;
    active: boolean;
    inspected: boolean;
    patch: Partial<HarnessDetail>;
    problem: string | null;
  }

  const fetchDetail = async (
    harnessId: string,
    active: boolean,
    refresh: boolean,
  ): Promise<DetailResult> => {
    const inspect = async () => {
      const { installation, error } = await client.admin
        .inspectProviderInstallation(harnessId, { refresh })
        .catch((err: unknown) => ({ installation: null, error: errorText(err) }));
      const inspection = installation?.inspection;
      const problem = error ?? (inspection?.status === "error" ? inspection.message : null);
      return { installation: problem === null ? installation : null, problem };
    };
    const check = async () => {
      if (!active) return { updateCheck: undefined, problem: null };
      const { updateCheck, error } = await client.admin
        .checkProviderUpdates(harnessId, { refresh })
        .catch((err: unknown) => ({ updateCheck: null, error: errorText(err) }));
      const result = error === null ? updateCheck : { status: "error" as const, message: error };
      return { updateCheck: result, problem: result?.status === "error" ? result.message : null };
    };
    const [inspected, checked] = await Promise.all([inspect(), check()]);
    const patch: Partial<HarnessDetail> = {};
    if (inspected.problem === null) patch.installation = inspected.installation;
    if (checked.updateCheck !== undefined) patch.updateCheck = checked.updateCheck;
    return {
      harness: harnessId,
      active,
      inspected: inspected.problem === null,
      patch,
      problem: active ? (inspected.problem ?? checked.problem) : null,
    };
  };

  const nextDetailSeq = (harnessId: string) => {
    const seq = (detailSeq.get(harnessId) ?? 0) + 1;
    detailSeq.set(harnessId, seq);
    return seq;
  };

  const invalidateDetail = (harnessId: string) => {
    nextDetailSeq(harnessId);
    detailed.delete(harnessId);
    detailInFlight.delete(harnessId);
    setDetails((prev) => {
      if (!prev.has(harnessId)) return prev;
      const next = new Map(prev);
      next.delete(harnessId);
      return next;
    });
  };

  const commitDetail = (result: DetailResult, refresh: boolean) => {
    const { harness, active, inspected, patch, problem } = result;
    if (inspected) {
      patchDetail(harness, patch);
    } else {
      const known = details().get(harness)?.installation;
      patchDetail(harness, {
        ...patch,
        installation: known ? { ...known, canUpdate: false } : null,
      });
    }
    if (active && patch.installation?.canUpdate) observeUpdates(harness);
    if (problem !== null && !refresh) return;
    setFailedChecks((prev) => {
      const next = new Map(prev);
      if (problem === null) next.delete(harness);
      else next.set(harness, problem);
      return next;
    });
  };

  const loadDetail = (
    harnessId: string,
    refresh: boolean,
    activeOverride?: boolean,
  ): Promise<void> => {
    const seq = nextDetailSeq(harnessId);
    const active =
      activeOverride ??
      (() => {
        const harness = harnesses()?.find((h) => h.provider === harnessId);
        return harness !== undefined && isActiveHarness(harness);
      })();
    detailed.set(harnessId, active);
    const pending = fetchDetail(harnessId, active, refresh)
      .then((result) => {
        if (detailSeq.get(harnessId) !== seq) return;
        batch(() => commitDetail(result, refresh));
      })
      .finally(() => {
        if (detailInFlight.get(harnessId) === pending) detailInFlight.delete(harnessId);
      });
    detailInFlight.set(harnessId, pending);
    return pending;
  };

  const loadDetails = async (list: readonly Harness[], refresh: boolean) => {
    await Promise.all(list.map((h) => loadDetail(h.provider, refresh, isActiveHarness(h))));
  };

  const load = async (refreshDetails = false): Promise<void> => {
    if (refreshDetails) pendingForceDetails = true;
    if (harnesses() === null && activeLoad) {
      queuedReload = true;
      await activeLoad;
      return;
    }
    const seq = ++listSeq;
    const current: { run?: Promise<void> } = {};
    const run = (async () => {
      try {
        const [snapshot, harnessConfigs] = await Promise.all([
          client.providers.snapshot(),
          readHarnessConfigs().catch(() => undefined),
        ]);
        if (seq !== listSeq) {
          if (activeLoad && activeLoad !== current.run) await activeLoad;
          return;
        }
        if (harnessConfigs !== undefined) commitHarnessConfigs(harnessConfigs);
        const prev = harnesses() ?? [];
        const list = normalizeHarnesses(snapshot.entries, prev);
        if (prev.length > 0) forgetChangedDiagnostics(prev, list);
        const forceDetails = refreshDetails || pendingForceDetails;

        if (harnesses() === null) {
          pendingForceDetails = false;
          const seqs = new Map(list.map((h) => [h.provider, nextDetailSeq(h.provider)]));
          const detailPromises = list.map((h) => {
            const p = fetchDetail(h.provider, isActiveHarness(h), forceDetails);
            const trackedPromise = p.then(
              () => undefined,
              () => undefined,
            );
            detailInFlight.set(h.provider, trackedPromise);
            void trackedPromise.finally(() => {
              if (detailInFlight.get(h.provider) === trackedPromise) {
                detailInFlight.delete(h.provider);
              }
            });
            return p;
          });
          const settled = await Promise.allSettled(detailPromises);
          if (seq !== listSeq) {
            if (forceDetails) pendingForceDetails = true;
            return;
          }
          batch(() => {
            setHarnesses(list);
            settleSwitches(list);
            setLoadError(null);
            list.forEach((h, index) => {
              detailed.set(h.provider, isActiveHarness(h));
              const result = settled.at(index);
              if (result?.status !== "fulfilled") return;
              if (detailSeq.get(h.provider) !== seqs.get(h.provider)) return;
              commitDetail(result.value, forceDetails);
            });
          });
          return;
        }

        pendingForceDetails = false;
        batch(() => {
          setHarnesses(list);
          settleSwitches(list);
          setLoadError(null);
        });
        const targets = forceDetails
          ? list
          : list.filter((h) => detailed.get(h.provider) !== isActiveHarness(h));
        const pendingDetails = loadDetails(targets, forceDetails);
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
    if (queuedReload) {
      queuedReload = false;
      await load(false);
    }
  };

  const isCurrentAccountCheck = (accountId: string, gen: number): boolean =>
    accountGens.get(accountId) === gen &&
    (!accountsSynced() || accounts().some((account) => account.id === accountId));

  const probeAccount = async (
    parentHarnessId: string,
    accountId: string,
    mode: "setup" | "sign_in",
    options?: AccountProbeOptions,
  ): Promise<void> => {
    const gen = bumpAccountGen(accountId);
    setAccountState(
      accountId,
      mode === "setup" ? { kind: "setting_up" } : { kind: "checking_sign_in" },
    );

    let refreshError: string | null = null;
    try {
      await client.providers.refresh();
    } catch (err) {
      refreshError = errorText(err);
    }
    if (!isCurrentAccountCheck(accountId, gen)) return;

    await load(false);
    if (!isCurrentAccountCheck(accountId, gen)) return;

    try {
      await options?.sync?.();
    } catch (err) {
      if (!refreshError) refreshError = errorText(err);
    }
    if (!isCurrentAccountCheck(accountId, gen)) return;

    const currentAccounts = accounts();
    const account = currentAccounts.find((entry) => entry.id === accountId) ?? {
      id: accountId,
      parentHarnessId: parentHarnessId.trim().toLowerCase(),
    };
    const outcome = (options?.evaluateAuth ?? defaultEvaluateAccountAuth)({
      account,
      harnesses: harnesses() ?? [],
      usageReports: options?.getUsageReports?.() ?? [],
      parentHarnessByAccountId: buildParentHarnessByAccountId(currentAccounts),
      refreshError,
    });

    if (outcome.kind === "signed_in") {
      const active = options?.isActive ? options.isActive() : isOpen();
      const highlight = mode === "sign_in" && active;
      setAccountState(accountId, { kind: "signed_in", highlight });
      if (highlight) {
        const timer = setTimeout(() => {
          accountTimers.delete(accountId);
          if (accountGens.get(accountId) !== gen) return;
          const current = accountStates().get(accountId);
          if (current?.kind === "signed_in" && current.highlight) {
            setAccountState(accountId, { kind: "signed_in", highlight: false });
          }
        }, SIGNED_IN_LINGER_MS);
        accountTimers.set(accountId, timer);
      }
      return;
    }

    if (outcome.kind === "error") {
      setAccountState(accountId, { kind: "error", message: outcome.message });
      return;
    }

    const active = options?.isActive ? options.isActive() : isOpen();
    setAccountState(accountId, {
      kind: "not_signed_in",
      afterSignIn: mode === "sign_in" && active,
    });
  };

  const acpHarnessIds = () => new Set(parseAcpHarnessIds(harnessConfig()));

  return {
    harnesses,
    accounts,
    addingHarness,
    removingHarness,
    addedHarnessIds: () => collectHarnessIds(harnesses() ?? [], harnessConfig()),
    isAcpHarness: (harnessId: string) => acpHarnessIds().has(harnessId.trim().toLowerCase()),
    accountsSynced,
    accountStates,
    defaultConfigDirs,
    details,
    phases,
    switching,
    removingAccounts,
    loadError,
    homeDir: () => hostHomeDir(client),
    clearTransientAccountStates,
    verifyAccountSignIn: (
      parentHarnessId: string,
      accountId: string,
      options?: AccountProbeOptions,
    ): Promise<void> => probeAccount(parentHarnessId, accountId, "sign_in", options),
    checkError: () => describeFailedChecks(harnesses() ?? [], failedChecks()),
    actionError: () => actionFailure()?.message ?? null,
    actionErrorFor: (harnessId: string) => {
      const failure = actionFailure();
      return failure && (failure.harnessId === harnessId || failure.harnessId === null)
        ? failure.message
        : null;
    },
    dismissError: () => setActionFailure(null),
    retry: async () => {
      const failed = failedChecks();
      await load(false);
      await loadDetails(
        (harnesses() ?? []).filter((h) => failed.has(h.provider)),
        true,
      );
    },
    open: () => {
      openCount += 1;
      setActionFailure(null);
      diagnostics.clear();
      detailed.clear();
      for (const harnessId of tracked) observeUpdates(harnessId);
      const off = client.providers.subscribe(() => void load(false));
      void load(false);
      return () => {
        off();
        openCount -= 1;
        if (isOpen()) return;
        for (const release of observed.values()) release();
        observed.clear();
        clearTransientAccountStates();
      };
    },
    refresh: async () => {
      setActionFailure(null);
      diagnostics.clear();
      clearTransientAccountStates();
      try {
        await client.providers.refresh();
        await load(true);
      } catch (err) {
        setActionFailure({
          message: `Couldn't refresh harnesses. ${errorText(err)}`,
          harnessId: null,
        });
      }
    },
    update: async (harnessId: string) => {
      if (phases().has(harnessId)) return;
      batch(() => {
        setActionFailure(null);
        setPhase(harnessId, "updating");
      });
      try {
        const res = await client.admin.updateProvider(harnessId);
        if (res.error || !res.update) throw new Error(res.error ?? "The host didn't start it.");
        const { operation } = res.update;
        if (operation.status !== "running") {
          settle(harnessId, operation);
          return;
        }
        applyOperation(harnessId, operation);
        observeUpdates(harnessId);
      } catch (err) {
        failUpdate(harnessId, errorText(err));
      }
    },
    setEnabled: async (harnessId: string, enabled: boolean) => {
      if (switching().has(harnessId)) return;
      const label = harnesses()?.find((h) => h.provider === harnessId)?.label ?? harnessId;
      batch(() => {
        setActionFailure(null);
        setSwitch(harnessId, enabled);
      });
      try {
        await client.config.patch({ providers: { [harnessId]: { enabled } } });
        await client.providers.refresh();
        await load(false);
      } catch (err) {
        batch(() => {
          setSwitch(harnessId, null);
          setActionFailure({
            message: `Couldn't turn ${label} ${enabled ? "on" : "off"}. ${errorText(err)}`,
            harnessId,
          });
        });
      }
    },
    addAccount: async (
      parentHarnessId: string,
      input: { name: string; configDir: string },
      options?: AccountProbeOptions,
    ): Promise<
      | { ok: true; id: string; configDir: string }
      | { ok: false; error: string; field?: "name" | "configDir" }
    > => {
      const spec = getAccountHarnessSpec(parentHarnessId);
      if (!spec) return { ok: false, error: "This harness doesn't support multiple accounts." };
      const label = input.name.trim();
      if (!label) return { ok: false, error: "Enter a name for this account.", field: "name" };
      const rawDir = input.configDir.trim();
      const homeDir = hostHomeDir(client);
      const expanded = expandAccountConfigDir(rawDir, homeDir);
      if (expanded.path === null) {
        return { ok: false, error: expanded.error, field: "configDir" };
      }

      const existingConfig = await readHarnessConfigs().catch(() => undefined);
      const existingAccounts = existingConfig ? parseAlternateAccounts(existingConfig) : accounts();
      const parentDirs = existingConfig
        ? parseParentConfigDirs(existingConfig)
        : defaultConfigDirs();
      const conflict = findAccountConfigDirConflict(
        expanded.path,
        spec.parentHarnessId,
        existingAccounts,
        homeDir,
        parentDirs.get(spec.parentHarnessId) ?? null,
      );
      if (conflict) return { ok: false, error: conflict, field: "configDir" };

      const existingIds = new Set<string>([
        ...(harnesses() ?? []).map((h) => h.provider),
        ...existingAccounts.map((a) => a.id),
        ...Object.keys(existingConfig ?? {}),
      ]);
      const id = buildAlternateAccountId(spec.parentHarnessId, label, existingIds);
      if (!id) {
        return {
          ok: false,
          error: "Use letters or numbers in the account name.",
          field: "name",
        };
      }

      setActionFailure(null);
      try {
        await patchHarnessConfigs({
          providers: {
            [id]: {
              extends: spec.parentHarnessId,
              label,
              env: { [spec.envKey]: expanded.path },
            },
          },
        });
        void probeAccount(spec.parentHarnessId, id, "setup", options);
        return { ok: true, id, configDir: expanded.path };
      } catch (err) {
        const message = `Couldn't add ${label}. ${errorText(err)}`;
        setActionFailure({ message, harnessId: spec.parentHarnessId });
        return { ok: false, error: message };
      }
    },
    removeAccount: async (
      parentHarnessId: string,
      accountId: string,
      label: string,
    ): Promise<boolean> => {
      if (removingAccounts().has(accountId)) return false;
      batch(() => {
        setActionFailure(null);
        setRemovingAccounts((prev) => new Set(prev).add(accountId));
      });
      try {
        await patchHarnessConfigs({ removeProviders: [accountId] });
        dropAccountState(accountId);
        await client.providers.refresh();
        await load(false);
        return true;
      } catch (err) {
        setActionFailure({
          message: `Couldn't remove ${label}. ${errorText(err)}`,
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
        commitHarnessConfigs(current);
        const patch = buildAcpAddPatch(entry, collectHarnessIds(harnesses() ?? [], current));
        if (!patch) return { ok: false, error: null };
        await patchHarnessConfigs(patch);
        await client.providers.refresh();
        await load(false);
        while (detailInFlight.has(entry.id)) {
          await detailInFlight.get(entry.id);
        }
        if (!details().has(entry.id) && harnesses()?.some((h) => h.provider === entry.id)) {
          await loadDetail(entry.id, false);
          while (detailInFlight.has(entry.id)) {
            await detailInFlight.get(entry.id);
          }
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: `Couldn't add ${entry.title}. ${errorText(err)}` };
      } finally {
        setAddingHarness(null);
      }
    },
    removeHarness: async (harnessId: string, label: string): Promise<boolean> => {
      if (removingHarness() !== null) return false;
      batch(() => {
        setActionFailure(null);
        setRemovingHarness(harnessId);
      });
      try {
        const patch = buildAcpRemovePatch(harnessId, await readHarnessConfigs());
        if (!patch) throw new Error("It isn't an added harness.");
        await patchHarnessConfigs(patch);
        diagnostics.delete(harnessId);
        invalidateDetail(harnessId);
        await client.providers.refresh();
        await load(false);
        return true;
      } catch (err) {
        setActionFailure({ message: `Couldn't remove ${label}. ${errorText(err)}`, harnessId });
        return false;
      } finally {
        setRemovingHarness(null);
      }
    },
    diagnostic: (harnessId: string): Promise<string> => {
      const known = diagnostics.get(harnessId);
      if (known) return known;
      const pending = client.providers.diagnostic(harnessId).then((res) => res.diagnostic);
      diagnostics.set(harnessId, pending);
      pending.catch(() => {
        if (diagnostics.get(harnessId) === pending) diagnostics.delete(harnessId);
      });
      return pending;
    },
  };
}

export type HarnessesStore = ReturnType<typeof createHarnessesStore>;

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
