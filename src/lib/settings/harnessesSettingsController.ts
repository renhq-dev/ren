import { createEffect, createMemo, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import { createAction } from "../actionStatus";
import { createCopyFeedback } from "../copyFeedback";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { safeHttpUrl, type HostAddHarness } from "../harnesses/acpHarnesses";
import {
  groupHarnessesByParent,
  isDirectoryKey,
  type AlternateAccount,
} from "../harnesses/harnessAccounts";
import {
  canUpdateHarness,
  describeHarnessProblems,
  describeHarnessVersion,
  harnessInstallUrl,
  isActiveHarness,
  needsHarnessTurnedOn,
  placeHarness,
  reconcilePinnedHarnesses,
  type Harness,
} from "../harnesses/harnessesAdmin";
import type { HarnessEnvironment, HarnessesStore } from "../harnesses/harnessesStore";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { createArmConfirm } from "../interaction/confirm";
import { createDelayedPending } from "../pending";
import { copyPendingText } from "../platform/clipboard";
import { harnessInstructionsSummary, parentHarnessOf } from "./instructions";
import { useInstructions } from "./instructionsStore";
import { bindVanishedDetailFallback } from "./hostResource";
import type { HarnessesEntryPage } from "./settingsData";
import { usePageCloseGuard, type RegisterCloseGuard } from "./settingsDirtyGuard";
import { clearSearchOnEscape, createSettingsDrilldown } from "./settingsListPage";

type HarnessesPage =
  | { kind: "list" }
  | { kind: "add" }
  | { kind: "harness"; harnessId: string; fromAdd?: boolean };

export type AccountEditor =
  | { kind: "add" }
  | { kind: "edit"; id: string; label: string; initial: HarnessEnvironment };

export function createSettledToggles(
  pending: () => ReadonlyMap<string, boolean>,
  onConfirmed: (harnessIds: readonly string[]) => void,
) {
  const waiting = new Set<string>();
  const settle = (active: ReadonlyMap<string, boolean>) => {
    const settled = [...waiting].filter((id) => !active.has(id));
    for (const id of settled) waiting.delete(id);
    if (settled.length) onConfirmed(settled);
  };
  createEffect(pending, settle);
  return (harnessId: string) => {
    waiting.delete(harnessId);
    waiting.add(harnessId);
    onSettled(() => settle(pending()));
  };
}

export function validateEnvironment(
  baseUrl: string,
  rows: readonly [string, string][],
  initial: HarnessEnvironment,
  options?: { hasConfigDir?: boolean },
) {
  if (
    baseUrl &&
    baseUrl !== initial.baseUrl &&
    (!/^https?:\/\//i.test(baseUrl) || !safeHttpUrl(baseUrl))
  ) {
    return t("settings.harnesses.accounts.invalidUrl");
  }
  const seen = new Set<string>();
  for (const [key, value] of rows) {
    if (isDirectoryKey(key)) {
      return options?.hasConfigDir === false
        ? t("settings.harnesses.accounts.reservedEdit")
        : t("settings.harnesses.accounts.reserved");
    }
    if (seen.has(key)) return t("settings.harnesses.accounts.duplicate");
    if (!Object.hasOwn(initial.env, key) && !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key))
      return t("settings.harnesses.accounts.invalidKey");
    if (value !== initial.env[key] && (!value.length || value.includes("\0")))
      return t("settings.harnesses.accounts.invalidValue");
    seen.add(key);
  }
  return null;
}

type AddAccountInput = Parameters<HarnessesStore["addAccount"]>[1];
type AccountVerifyContext = NonNullable<Parameters<HarnessesStore["verifyAccountSignIn"]>[2]>;
type EvaluateAuthFn = AccountVerifyContext["evaluateAuth"];
type UsageReportsReader = AccountVerifyContext["getUsageReports"];

interface HarnessDetailControllerOptions {
  store: HarnessesStore;
  harness: () => Harness;
  accounts: () => readonly AlternateAccount[];
  connected: () => boolean;
  instructionsCatalog: () => readonly HarnessCatalogEntry[] | undefined;
  getUsageReports: UsageReportsReader;
  evaluateAuth: EvaluateAuthFn;
  onRemoved: (harnessId: string) => void;
  onAccountsChanged?: () => void | Promise<void>;
}

export function createHarnessDetailController(options: HarnessDetailControllerOptions) {
  let viewEl: HTMLDivElement | undefined;
  const drilldown = createSettingsDrilldown({ getRoot: () => viewEl });
  const { store } = options;
  const harnessId = () => options.harness().harnessId;
  const detail = () => store.details().get(harnessId());
  const phase = () => store.phases().get(harnessId());
  const slow = createDelayedPending(() => phase() === "updating");
  const switching = () => store.switching().get(harnessId());
  const updatable = () => isActiveHarness(options.harness()) && canUpdateHarness(detail());
  const version = createMemo(() => describeHarnessVersion(detail()));
  const problems = createMemo(
    () => describeHarnessProblems(options.harness(), detail()).join("\n") || null,
  );
  const [copyError, setCopyError] = createSignal<string | null>(null);
  const [editor, setEditor] = createSignal<AccountEditor | null>(null);
  let detailMounted = true;

  const instructions = useInstructions();
  const instructionsSummary = createMemo(() => {
    const catalog = options.instructionsCatalog();
    if (!catalog || !instructions) return null;
    return {
      parent: parentHarnessOf(harnessId()),
      ...harnessInstructionsSummary(instructions.file(), catalog, harnessId()),
    };
  });

  const removable = createMemo(() => store.isAcpHarness(harnessId()));
  const removing = () => store.removingHarness() === harnessId();
  const removingSlow = createDelayedPending(removing);
  const removal = createArmConfirm({
    targetKey: () => (options.connected() && removable() ? harnessId() : null),
    onConfirm: async () => {
      const id = harnessId();
      if (await store.removeHarness(id, options.harness().label)) options.onRemoved(id);
    },
  });
  const removalArmed = () => removal.isArmed() || removing();

  const installLink = createMemo(() => {
    const inspection = detail()?.installation?.inspection?.status;
    const notInstalled =
      inspection !== "installed" &&
      (options.harness().status === "unavailable" || inspection === "not_installed");
    if (!notInstalled) return null;
    return harnessInstallUrl(options.harness(), detail());
  });

  const copyFeedback = createCopyFeedback(() => copyPendingText(store.diagnostic(harnessId())));
  const copy = createAction(async (isCurrent) => {
    setCopyError(null);
    try {
      const copied = await copyFeedback.copy(
        harnessId(),
        "diagnostic",
        t("settings.harnesses.copiedDiagnostic"),
      );
      if (!copied && isCurrent()) setCopyError(t("settings.harnesses.copyDiagnosticFailed"));
      return copied;
    } catch (err) {
      if (isCurrent())
        setCopyError(t("settings.harnesses.runDiagnosticFailed", { error: errorText(err) }));
      return false;
    }
  });

  const takenDirs = createMemo(() => [
    store.defaultConfigDirs().get(harnessId().trim().toLowerCase()),
    ...options
      .accounts()
      .filter((a) => a.parentHarnessId === harnessId())
      .map((a) => a.configDir),
  ]);

  const addAccount = (input: AddAccountInput) =>
    store.addAccount(harnessId(), input, {
      sync: options.onAccountsChanged,
      getUsageReports: options.getUsageReports,
      evaluateAuth: options.evaluateAuth,
      isActive: () => detailMounted,
    });

  const closeEditor = () => {
    const current = editor();
    setEditor(null);
    drilldown.focusSelector(
      current?.kind === "edit"
        ? `[data-edit-environment="${CSS.escape(current.id)}"]`
        : "[data-add-account]",
      { reveal: true },
    );
  };

  onCleanup(() => {
    detailMounted = false;
    const id = untrack(harnessId);
    queueMicrotask(() => store.clearTransientAccountStates(id));
  });

  return {
    harnessId,
    phase,
    slow,
    switching,
    updatable,
    version,
    problems,
    copyError,
    clearCopyError: () => setCopyError(null),
    editor,
    openAddAccount: () => setEditor({ kind: "add" }),
    editEnvironment: (id: string, label: string) =>
      setEditor({ kind: "edit", id, label, initial: store.environment(id) }),
    instructions,
    instructionsSummary,
    removable,
    removing,
    removingSlow,
    removal,
    removalArmed,
    installLink,
    copy,
    takenDirs,
    addAccount,
    closeEditor,
    setViewEl: (el: HTMLDivElement | undefined) => {
      viewEl = el;
    },
  };
}

interface HarnessesViewControllerOptions {
  store: HarnessesStore;
  accounts: () => readonly AlternateAccount[] | undefined;
  entryPage: () => HarnessesEntryPage | null | undefined;
  onEntryPageShown?: () => void;
  onAccountsChanged?: () => void | Promise<void>;
  getUsageReports: UsageReportsReader;
  evaluateAuth: EvaluateAuthFn;
  registerCloseGuard: RegisterCloseGuard;
}

export function createHarnessesViewController(options: HarnessesViewControllerOptions) {
  let viewEl: HTMLDivElement | undefined;
  const drilldown = createSettingsDrilldown({ getRoot: () => viewEl });
  const { store } = options;
  const initialEntry = untrack(options.entryPage);
  const [page, setPage] = createSignal<HarnessesPage>(
    initialEntry ? { kind: "harness", harnessId: initialEntry.harnessId } : { kind: "list" },
  );
  const [addQuery, setAddQuery] = createSignal("");
  const refresh = createAction(async () => {
    await store.refresh();
    await options.onAccountsChanged?.();
  });
  let viewMounted = true;

  const accounts = createMemo(() =>
    store.accountsSynced() ? store.accounts() : (options.accounts() ?? store.accounts()),
  );
  const grouped = createMemo(() => groupHarnessesByParent(store.harnesses() ?? [], accounts()));
  const harnesses = () => grouped().topLevel;
  const accountsByParent = () => grouped().accountsByParent;
  const placement = (harness: Harness) =>
    placeHarness(harness, store.details().get(harness.harnessId));
  const rawListed = createMemo(() => harnesses().filter((h) => placement(h) === "list"));
  const pinnedListedIds = createMemo((prev: readonly string[] = []) =>
    reconcilePinnedHarnesses(prev, harnesses(), rawListed()),
  );
  const listedIds = createMemo(() => new Set(pinnedListedIds()));
  const listed = createMemo(() => {
    const byId = new Map(harnesses().map((h) => [h.harnessId, h]));
    return pinnedListedIds()
      .map((id) => byId.get(id))
      .filter((h): h is Harness => h !== undefined);
  });
  const showOffWarning = createMemo(() => needsHarnessTurnedOn(rawListed()));
  const disabledCount = createMemo(() => rawListed().filter((h) => !h.enabled).length);
  const hosted = createMemo<readonly HostAddHarness[]>(() =>
    harnesses().flatMap((h) => {
      if (listedIds().has(h.harnessId)) return [];
      const where = placement(h);
      if (where === "list") return [];
      return [
        {
          harnessId: h.harnessId,
          label: h.label,
          description: h.description,
          placement: where,
          installUrl: harnessInstallUrl(h, store.details().get(h.harnessId)),
          iconSvg: h.iconSvg,
        },
      ];
    }),
  );
  const find = (harnessId: string) => harnesses().find((h) => h.harnessId === harnessId);
  const isListed = (harnessId: string) => listedIds().has(harnessId);
  const openHarness = createMemo<Harness | null>((previous) => {
    const current = page();
    if (current.kind !== "harness") return null;
    if (!store.harnesses() && previous?.harnessId === current.harnessId) return previous;
    return find(current.harnessId) ?? null;
  });
  const openHarnessId = createMemo(() => openHarness()?.harnessId ?? null);
  const loadProblem = () => {
    const loadError = store.loadError();
    return loadError
      ? t("settings.harnesses.loadFailed", { error: loadError })
      : store.checkError();
  };

  const focusInView = (selector: string, reveal = false) =>
    drilldown.focusSelector(selector, { reveal });

  const openList = () => {
    setPage({ kind: "list" });
    setAddQuery("");
  };

  const goBack = () => {
    const from = page();
    if (from.kind === "list") return;
    if (from.kind === "add") {
      openList();
      focusInView("[data-add-harness]");
      return;
    }
    if (from.fromAdd && !isListed(from.harnessId)) {
      setPage({ kind: "add" });
      focusInView(`[data-add-row="${CSS.escape(from.harnessId)}"] [data-add-focus]`, true);
      return;
    }
    openList();
    focusInView(
      isListed(from.harnessId)
        ? `[data-harness="${CSS.escape(from.harnessId)}"]`
        : "[data-add-harness]",
      true,
    );
  };

  const showHarness = (harnessId: string) => {
    if (!isListed(harnessId)) {
      setAddQuery("");
      focusInView(`[data-add-row="${CSS.escape(harnessId)}"] [data-add-focus]`, true);
      return;
    }
    openList();
    focusInView(`[data-harness="${CSS.escape(harnessId)}"]`, true);
  };

  const leaveHarness = (from: { harnessId: string; fromAdd?: boolean }) => {
    if (from.fromAdd) {
      setPage({ kind: "add" });
      focusInView(`[data-add-row="${CSS.escape(from.harnessId)}"] [data-add-focus]`, true);
      return;
    }
    openList();
    focusInView("[data-add-harness]");
  };

  const leaveRemoved = (harnessId: string) => {
    const current = page();
    if (current.kind === "harness" && current.harnessId === harnessId) leaveHarness(current);
  };

  const watchToggle = createSettledToggles(
    () => store.switching(),
    (harnessIds) => {
      if (!viewEl?.contains(document.activeElement)) {
        const harnessId = harnessIds.at(-1);
        if (!harnessId) return;
        focusInView(
          isListed(harnessId)
            ? `[data-harness-switch="${CSS.escape(harnessId)}"]`
            : "[data-add-harness]",
        );
      }
    },
  );
  const toggleHarness = (harnessId: string, enabled: boolean) => {
    void store.setEnabled(harnessId, enabled);
    watchToggle(harnessId);
  };

  createEffect(options.entryPage, (entry) => {
    if (!entry) return;
    setPage({ kind: "harness", harnessId: entry.harnessId });
    options.onEntryPageShown?.();
    if (entry.verifyAccountId) {
      void store.verifyAccountSignIn(entry.harnessId, entry.verifyAccountId, {
        sync: options.onAccountsChanged,
        getUsageReports: options.getUsageReports,
        evaluateAuth: options.evaluateAuth,
        isActive: () => {
          const current = page();
          return viewMounted && current.kind === "harness" && current.harnessId === entry.harnessId;
        },
      });
    }
  });

  bindVanishedDetailFallback({
    inDetail: () => page().kind === "harness",
    loaded: () => Boolean(store.harnesses()),
    found: () => openHarness() !== null,
    onVanished: () => {
      const current = untrack(page);
      if (current.kind === "harness") leaveHarness(current);
    },
  });

  const registerDetail = usePageCloseGuard(options.registerCloseGuard, {
    isNested: () => page().kind !== "list",
    back: () => {
      if (page().kind === "add" && addQuery()) {
        clearSearchOnEscape(viewEl, () => setAddQuery(""));
        return;
      }
      goBack();
    },
  });

  onCleanup(() => {
    viewMounted = false;
    queueMicrotask(() => store.clearTransientAccountStates());
  });

  return {
    page,
    setPage,
    addQuery,
    setAddQuery,
    refresh,
    accounts,
    accountsByParent,
    listed,
    showOffWarning,
    disabledCount,
    hosted,
    find,
    openHarnessId,
    loadProblem,
    goBack,
    showHarness,
    leaveRemoved,
    toggleHarness,
    registerDetail,
    isAddStepActive: () => {
      const current = page();
      return current.kind === "add" || (current.kind === "harness" && current.fromAdd === true);
    },
    setViewEl: (el: HTMLDivElement | undefined) => {
      viewEl = el;
    },
  };
}
