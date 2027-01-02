import { mergeOptionValues } from "../daemon/profileRecords";
import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import type { Thread, ThreadQueueItem } from "../daemon/domain";
import { t } from "../i18n/runtime";
import { createDraftOptions, type DraftOptionsTarget } from "./newThreadOptions";
import { hostHarnessCatalog, primaryHarnessCatalog } from "../harnesses/harnesses";
import { createLiveSettings, type LiveSettings } from "./liveSettings";
import {
  resolveHarnessEntry,
  type HarnessCatalogEntry,
  type HarnessSelection,
} from "../harnesses/models";
import { parseHarnessOptions, verifiedOptions, type OptionValues } from "../harnesses/options";
import type { SkillSource } from "../daemon/client";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { matchProfile, type Profile } from "../harnesses/profiles";
import type { HarnessDraftPref } from "../sidebar/sidebar";
import {
  isTransferSettled,
  offeredPermissions,
  planHarnessSwitch,
  resolveModelPick,
  resolveProfilePick,
  type PickAction,
  type PickContext,
  type SendState,
} from "./pendingHarnessSwitch";

export interface NewThreadSettingsSource extends DraftOptionsTarget {
  harnessOptions: OptionValues | null;
  carriesOptions: boolean;
  matchedProfileId: string | null;
  onModelChange: (harnessId: string | null, modelId: string) => void;
  onApplyProfile: (profile: Profile) => void;
  onReasoningChange: (reasoningId: string) => void;
  onPermissionsChange: (permissionId: string) => void;
  onOptionsChange: (options: OptionValues | null) => void;
}

export interface DraftOptionsScope {
  draft: Accessor<NewThreadSettingsSource | null>;
  client: Accessor<RoutedRenDaemonClient | null>;
  hostId: Accessor<string | null>;
  clientEpoch: Accessor<number>;
}

export function createComposerSettings(input: {
  thread: Accessor<Thread | null>;
  threadId: Accessor<string | null>;
  draft: Accessor<NewThreadSettingsSource | null>;
  draftScope?: Accessor<DraftOptionsScope | undefined>;
  creating: Accessor<boolean>;
  catalog: Accessor<readonly HarnessCatalogEntry[]>;
  catalogLoaded?: Accessor<boolean>;
  catalogLoading?: Accessor<readonly string[]>;
  profiles: Accessor<readonly Profile[]>;
  harnessPrefs: Accessor<Readonly<Partial<Record<string, HarnessDraftPref>>>>;
  client: Accessor<RoutedRenDaemonClient | null>;
  clientEpoch: Accessor<number>;
  hostId: Accessor<string | null>;
  connState: Accessor<DaemonConnState>;
  running: Accessor<boolean>;
  sendState: Accessor<SendState>;
  queuedSwitch: Accessor<NonNullable<ThreadQueueItem["providerSwitch"]> | null>;
  setError: (id: string, message: string | null) => void;
  setComposerError: (message: string | null) => void;
}) {
  const [fallbackEntry, setFallbackEntry] = createSignal<HarnessCatalogEntry | null>(null);
  const [pendingHarnessSwitches, setPendingHarnessSwitches] = createSignal<
    Partial<Record<string, HarnessSelection>>
  >({});

  const pendingHarnessSwitch = createMemo<HarnessSelection | null>(() => {
    if (input.draft()) return null;
    const id = input.threadId();
    if (!id) return null;
    return pendingHarnessSwitches()[id] ?? null;
  });
  const skillSource = (): SkillSource | null => {
    if (input.creating()) return null;
    const thread = input.thread();
    const draft = input.draft();
    const chosen = draft ?? pendingHarnessSwitch();
    if (!draft && thread && (!chosen || chosen.harnessId === thread.provider)) {
      return { threadId: thread.id, harnessId: thread.provider };
    }
    if (!chosen?.harnessId || !chosen.modelId) return null;
    const harnessOptions = verifiedOptions(chosen);
    return {
      harnessId: chosen.harnessId,
      model: chosen.modelId,
      ...(chosen.permissionId && { permissionId: chosen.permissionId }),
      ...(chosen.reasoningId && { reasoningId: chosen.reasoningId }),
      ...(harnessOptions && { harnessOptions }),
      cwd: (draft ?? thread)?.cwd || ".",
    };
  };

  const effectiveHarness = createMemo(() => {
    const chosen = input.draft() ?? pendingHarnessSwitch();
    return chosen ? chosen.harnessId : (input.thread()?.provider ?? null);
  });
  const missingHarness = createMemo(() => {
    const harnessId = input.draft() ? undefined : input.thread()?.provider;
    return input.catalog().some((entry) => entry.harnessId === harnessId) ? undefined : harnessId;
  });
  const catalogLoaded = createMemo(() => input.catalogLoaded?.() ?? true);
  const missingHarnessLoading = createMemo(() => {
    const harnessId = missingHarness();
    return Boolean(harnessId && input.catalogLoading?.().includes(harnessId));
  });
  const effectiveEntry = createMemo(() =>
    resolveHarnessEntry(
      input.catalog(),
      effectiveHarness(),
      pendingHarnessSwitch() ? null : fallbackEntry(),
    ),
  );

  createEffect(
    () => ({
      current: input.client(),
      epoch: input.clientEpoch(),
      harnessId: missingHarness(),
      hostId: input.hostId(),
      creating: input.creating(),
      catalogLoaded: catalogLoaded(),
      harnessLoading: missingHarnessLoading(),
    }),
    ({ current, harnessId, hostId, creating, catalogLoaded: loaded, harnessLoading }) => {
      const catalog = hostId ? current && hostHarnessCatalog(current) : primaryHarnessCatalog;
      setFallbackEntry((harnessId && catalog?.getKnown(harnessId)) || null);
      if (!current || !catalog || !harnessId || creating || !loaded || harnessLoading) {
        return undefined;
      }

      let stale = false;
      void catalog.fetchEntry(current, harnessId).then((entry) => {
        if (!stale) setFallbackEntry(entry);
      });

      return () => {
        stale = true;
      };
    },
  );

  const permissions = createMemo(() =>
    offeredPermissions(effectiveHarness(), effectiveEntry(), input.draft() ? null : input.thread()),
  );

  const transferPlan = createMemo(() => {
    const harnessSwitch = pendingHarnessSwitch();
    const thread = input.thread();
    if (!harnessSwitch || !thread) return null;
    return planHarnessSwitch({
      pendingHarnessSwitch: harnessSwitch,
      entry: effectiveEntry(),
      permissions: permissions(),
      currentHarness: thread.provider,
      running: input.running(),
      switchQueued: input.queuedSwitch() !== null,
    });
  });

  const liveSettings = createLiveSettings(input.setError);

  const pendingLive = (): LiveSettings =>
    pendingHarnessSwitch()
      ? {}
      : liveSettings.latest(input.threadId() ?? "", input.thread()?.provider ?? "");

  const selection = createMemo(() => {
    const chosen = input.draft() ?? transferPlan()?.target;
    if (chosen) return chosen;
    const thread = input.thread();
    const pending = pendingLive();
    return {
      modelId: pending.modelId ?? thread?.model ?? null,
      reasoningId: pending.reasoningId ?? thread?.thinkingOptionId ?? null,
      permissionId: pending.permissionId ?? thread?.currentModeId ?? null,
    };
  });

  const applying = (field: "modelId" | "reasoningId" | "permissionId") =>
    !input.draft() && pendingLive()[field] !== undefined;

  const activeModel = createMemo(
    () => effectiveEntry()?.models.find((m) => m.id === selection().modelId) ?? null,
  );
  const reasoningId = () => selection().reasoningId ?? activeModel()?.defaultReasoningId ?? null;

  const liveOptions = createMemo(() =>
    mergeOptionValues(input.thread()?.options, pendingLive().options),
  );

  const liveHarnessOptions = createMemo(() => parseHarnessOptions(input.thread()?.controls));

  const clearPendingHarnessSwitch = (id: string, expected?: HarnessSelection) => {
    setPendingHarnessSwitches((prev) => {
      if (!prev[id]) return prev;
      if (expected && prev[id] !== expected) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const patchPendingHarnessSwitch = (patch: Partial<Omit<HarnessSelection, "harnessId">>) => {
    const id = input.threadId();
    const harnessSwitch = pendingHarnessSwitch();
    if (!id || !harnessSwitch) return;
    setPendingHarnessSwitches((prev) => ({ ...prev, [id]: { ...harnessSwitch, ...patch } }));
  };

  const newThreadOptions = createDraftOptions({
    client: () => {
      const scope = input.draftScope?.();
      return scope ? scope.client() : input.client();
    },
    clientEpoch: () => {
      const scope = input.draftScope?.();
      return scope ? scope.clientEpoch() : input.clientEpoch();
    },
    hostId: () => {
      const scope = input.draftScope?.();
      return scope ? scope.hostId() : input.hostId();
    },
    connState: input.connState,
    target: () => {
      const scope = input.draftScope?.();
      return scope ? scope.draft() : input.draft();
    },
    fallbackHasOptions: () => liveHarnessOptions().length > 0,
    onOptionsChange: (options) => {
      const scope = input.draftScope?.();
      const draft = scope ? scope.draft() : input.draft();
      draft?.onOptionsChange(options);
    },
  });

  const liveSwitchOptions = createDraftOptions({
    client: input.client,
    clientEpoch: input.clientEpoch,
    hostId: input.hostId,
    connState: input.connState,
    target: () => {
      if (input.draft()) return null;
      const thread = input.thread();
      if (!thread) return null;
      const target = transferPlan()?.target;
      if (target) return { ...target, cwd: thread.cwd };
      if (!input.creating()) return null;
      return { ...selection(), harnessId: thread.provider, cwd: thread.cwd };
    },
    fallbackHasOptions: () => liveHarnessOptions().length > 0,
    onOptionsChange: (options) => {
      patchPendingHarnessSwitch({ harnessOptions: options, carriesOptions: false });
    },
  });

  const activeDraftOptions = () => (input.draft() ? newThreadOptions : liveSwitchOptions);
  const usesDraftOptions = () =>
    Boolean(input.draft() || pendingHarnessSwitch() || input.creating());
  const harnessOptions = () =>
    usesDraftOptions() ? activeDraftOptions().options() : liveHarnessOptions();
  const optionsError = () => {
    const error = usesDraftOptions() ? activeDraftOptions().error() : null;
    return error && t("composer.error.loadOptions", { error });
  };
  const optionDefaults = () => (usesDraftOptions() ? activeDraftOptions().defaults() : null);
  const optionsPending = () => usesDraftOptions() && !activeDraftOptions().ready();
  const optionsSettled = () => !usesDraftOptions() || activeDraftOptions().settled();
  const draftOptionsSettled = createMemo(() =>
    input.draftScope?.()?.draft() ? newThreadOptions.settled() : true,
  );
  const optionsReserving = () => usesDraftOptions() && activeDraftOptions().reserving();
  const optionValues = (): OptionValues | null => {
    const draft = input.draft();
    if (draft) return draft.harnessOptions;
    const harnessSwitch = pendingHarnessSwitch();
    if (!harnessSwitch) return liveOptions();
    return mergeOptionValues(
      harnessSwitch.harnessId === input.thread()?.provider ? liveOptions() : null,
      harnessSwitch.harnessOptions,
    );
  };

  const matchedProfileId = createMemo<string | null>(() => {
    const draft = input.draft();
    if (draft) return draft.matchedProfileId;
    return (
      matchProfile(input.profiles(), {
        ...selection(),
        harnessId: effectiveHarness(),
        options: optionValues(),
      })?.id ?? null
    );
  });

  createEffect(
    () => {
      const id = input.threadId();
      const thread = input.thread();
      const harnessSwitch = pendingHarnessSwitch();
      const plan = transferPlan();
      if (!id || !thread || !harnessSwitch || !plan) return null;
      return isTransferSettled({
        pendingHarnessSwitch: harnessSwitch,
        plan,
        thread,
        sending: input.sendState(),
      })
        ? { id, harnessSwitch }
        : null;
    },
    (settled) => {
      if (settled) clearPendingHarnessSwitch(settled.id, settled.harnessSwitch);
    },
  );

  const resetPendingHarnessSwitch = () => {
    const id = input.threadId();
    if (!id || input.sendState() === "switch") return;
    clearPendingHarnessSwitch(id);
    input.setError(id, null);
  };

  const setPendingHarnessSwitch = (id: string, target: HarnessSelection) => {
    setPendingHarnessSwitches((prev) => ({ ...prev, [id]: target }));
    input.setError(id, null);
  };

  const applyLive = (
    settings: LiveSettings,
    send: (current: RoutedRenDaemonClient, id: string) => Promise<void>,
  ) => {
    const id = input.threadId();
    const current = input.client();
    const harnessId = input.thread()?.provider;
    if (id && current && harnessId) {
      void liveSettings.apply(id, harnessId, settings, () => send(current, id));
    }
  };

  const pickReasoning = (nextReasoningId: string) => {
    if (!input.draft() && input.creating()) return;
    if (nextReasoningId === (pendingLive().reasoningId ?? reasoningId())) return;
    const draft = input.draft();
    if (draft) draft.onReasoningChange(nextReasoningId);
    else if (pendingHarnessSwitch()) patchPendingHarnessSwitch({ reasoningId: nextReasoningId });
    else {
      applyLive({ reasoningId: nextReasoningId }, (current, id) =>
        current.setThreadReasoning(id, nextReasoningId),
      );
    }
  };

  const pickPermissions = (nextPermissionId: string) => {
    if (!input.draft() && input.creating()) return;
    if (nextPermissionId === (pendingLive().permissionId ?? selection().permissionId)) return;
    const draft = input.draft();
    if (draft) draft.onPermissionsChange(nextPermissionId);
    else if (pendingHarnessSwitch()) {
      patchPendingHarnessSwitch({ permissionId: nextPermissionId });
      input.setComposerError(null);
    } else
      applyLive({ permissionId: nextPermissionId }, (current, id) =>
        current.setThreadPermissions(id, nextPermissionId),
      );
  };

  const pickOptions = (patch: OptionValues) => {
    if (!input.draft() && input.creating()) return;
    const thread = input.thread();
    if (usesDraftOptions()) activeDraftOptions().edit(patch);
    else if (thread) {
      applyLive({ options: patch }, (current, id) =>
        current.setThreadOptions(id, patch, thread.provider),
      );
    }
  };

  const pickContext = (): PickContext | null => {
    const id = input.threadId();
    const thread = input.thread();
    if (!id || !thread) return null;
    const fallback = fallbackEntry();
    return {
      thread,
      pending: liveSettings.latest(id, thread.provider),
      pendingHarnessSwitch: pendingHarnessSwitch(),
      queuedSwitch: input.queuedSwitch(),
      sending: input.sendState(),
      entries: fallback ? [...input.catalog(), fallback] : input.catalog(),
    };
  };

  const applyPick = (
    action: PickAction | null,
    send: (current: RoutedRenDaemonClient, id: string, settings: LiveSettings) => Promise<void>,
  ) => {
    const id = input.threadId();
    if (!id || !action) return;
    if (action.kind === "reject") {
      input.setError(id, action.error);
    } else if (action.kind === "switch") {
      setPendingHarnessSwitch(id, action.target);
    } else {
      if (pendingHarnessSwitch()) resetPendingHarnessSwitch();
      const { settings } = action;
      if (Object.keys(settings).length === 0) return;
      applyLive(settings, (current) => send(current, id, settings));
    }
  };

  const unresolvedPermissions = createMemo(() => transferPlan()?.issue === "permissions");
  const currentPermissionId = () =>
    transferPlan()?.sameHarness ? (input.thread()?.currentModeId ?? null) : null;

  const pickModel = (targetHarness: string | null, modelId: string) => {
    const draft = input.draft();
    if (!draft && input.creating()) return;
    if (draft) {
      if (targetHarness !== draft.harnessId || modelId !== draft.modelId) {
        draft.onModelChange(targetHarness, modelId);
      }
      return;
    }
    const context = pickContext();
    if (!context) return;
    const harnessId = targetHarness ?? context.thread.provider;
    applyPick(
      resolveModelPick(context, {
        harness: harnessId,
        modelId,
        savedReasoningId: input.harnessPrefs()[harnessId]?.thinkingOptionId,
      }),
      (current, id) => current.setThreadModel(id, modelId),
    );
  };

  const pickProfile = (profile: Profile) => {
    const draft = input.draft();
    if (!draft && input.creating()) return;
    if (draft) {
      draft.onApplyProfile(profile);
      return;
    }
    const context = pickContext();
    if (!context) return;
    applyPick(resolveProfilePick(context, profile), async (current, id, settings) => {
      await current.applyThreadConfig(id, settings, context.thread.provider);
      input.setError(id, null);
    });
  };

  return {
    pendingHarnessSwitch,
    skillSource,
    effectiveHarness,
    effectiveEntry,
    permissions,
    transferPlan,
    selection,
    activeModel,
    reasoningId,
    harnessOptions,
    optionsError,
    optionDefaults,
    optionsPending,
    optionsSettled,
    draftOptionsSettled,
    optionsReserving,
    optionValues,
    dismissOptionsError: () => activeDraftOptions().dismissError(),
    matchedProfileId,
    unresolvedPermissions,
    currentPermissionId,
    applyingModel: () => applying("modelId"),
    applyingReasoning: () => applying("reasoningId"),
    applyingPermissions: () => applying("permissionId"),
    applyingOptions: (): readonly string[] =>
      input.draft() ? [] : Object.keys(pendingLive().options ?? {}),
    pickModel,
    pickProfile,
    pickReasoning,
    pickPermissions,
    pickOptions,
    resetPendingHarnessSwitch,
    patchPendingHarnessSwitch,
    clearPendingHarnessSwitch,
  };
}
