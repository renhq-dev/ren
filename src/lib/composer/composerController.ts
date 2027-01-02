import { canOpenModelPicker } from "../harnesses/modelPicker";
import {
  closesOptionsMenu,
  optionsToolbarMode,
  type OptionsToolbarMode,
} from "../harnesses/options";
import { createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type { Thread, ThreadPermissionResponse } from "../daemon/domain";
import { useBootGate } from "../bootBarrier";
import { createComposerCardHandlers } from "./composerCardInteraction";
import { createComposerDelivery, type DeliveryMode } from "./composerDelivery";
import { createComposerDock } from "./composerDock";
import { isPersistentThinking } from "./composerKeys";
import { createAnimationFrames } from "../platform/clock";
import {
  appendDraftText,
  createDraftEditor,
  type DraftStore,
  type DraftContent,
  type SentMessage,
} from "./draftStore";
import {
  createComposerSettings,
  type DraftOptionsScope,
  type NewThreadSettingsSource,
} from "./composerSettings";
import { bindConfirmedSendReconciliation } from "./composerInputLifecycle";
import { ignoreHeldKey, isKeyboardActivation } from "../interaction/inputGuards";
import { bindObserver } from "../interaction/reactive";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { createFileDrop } from "./fileDrop";
import type { AlternateAccount } from "../harnesses/harnessAccounts";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { OptimisticStore } from "./optimistic";
import { isCoarsePointer } from "../platform/media";
import { canFocusNativeComposer, focusNativeComposer, haptic } from "../platform/platform";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import type { Profile } from "../harnesses/profiles";
import type { PromptRequest } from "./prompts";
import type { HarnessDraftPref } from "../sidebar/sidebar";
import { createSkills, type SkillCache, type SkillEntry } from "./skills";
import {
  describeTransferBar,
  formatTransferTarget,
  type TransferBarView,
} from "./pendingHarnessSwitch";
import { createThreadQueue, type ThreadQueueSource } from "./threadQueue";
import { isTurnActive } from "../daemon/threads";
import { isModalOpen } from "../interaction/overlay";
import type { ComposerStageAnchor } from "./composerStage";
import type { TextRange } from "./mentionWire";

const NO_PROMPTS: readonly PromptRequest[] = [];

export interface ComposerInputHandle {
  element: () => HTMLTextAreaElement | undefined;
  selection: () => TextRange | null;
  replace: (range: TextRange, inserted: string, next: DraftContent, caret: number) => void;
  focus: () => void;
  focusRange: (start: number, end: number) => void;
  refocus: (toEnd: boolean, selectFrom?: number) => void;
  resize: () => void;
  settle: () => void;
  collapse: () => void;
  closeSuggestions: () => void;
  reset: () => void;
}

export type PickerMenuId = "model" | "reasoning" | "permissions" | "options" | `option:${string}`;
export type DraftTargetIssue = {
  message: string;
  action: string;
} & ({ field: "location" | "harness" } | { field: "projects"; retry: () => void });

interface ComposerNewThreadConfig extends NewThreadSettingsSource {
  canSubmit: boolean;
  needsLocation: boolean;
  issue: DraftTargetIssue | null;
  instructions: string | null;
  focusKey: number;
  onChooseLocation: (byKeyboard?: boolean) => void;
  onSubmit: () => Promise<void> | void;
}

export interface ComposerControllerProps {
  draftStore: DraftStore;
  dictationClient: RoutedRenDaemonClient | null;
  client: RoutedRenDaemonClient | null;
  hostId?: string | null;
  clientEpoch: number;
  thread: Thread | null;
  connState: DaemonConnState;
  optimistic: OptimisticStore;
  creating: boolean;
  held?: boolean | undefined;
  upcoming?: ThreadQueueSource | null;
  draftScope?: DraftOptionsScope | undefined;
  newThread: ComposerNewThreadConfig | null;
  harnessCatalog: readonly HarnessCatalogEntry[];
  harnessCatalogLoaded?: boolean;
  harnessCatalogLoading?: readonly string[];
  alternateAccounts?: readonly AlternateAccount[];
  profiles: readonly Profile[];
  harnessPrefs: Readonly<Record<string, HarnessDraftPref>>;
  onHarnessSwitched: (harnessId: string, pref: HarnessDraftPref) => void;
  noHarnesses?: boolean;
  hostOffline?: string | null;
  onHeightChange: (height: number) => void;
  centerLift?: number;
  centerAnchor?: ComposerStageAnchor | null;
  skillCache?: SkillCache;
  onEngage: (threadId: string) => void;
  dropZone?: HTMLElement | undefined;
}

export interface ComposerDictationInput {
  client: Accessor<RoutedRenDaemonClient | null>;
  sessionKey: Accessor<string | null>;
  locked: Accessor<boolean>;
  held: Accessor<boolean>;
  offline: Accessor<boolean>;
  draft: () => DraftContent;
  skills: () => readonly SkillEntry[] | null;
  field: () => ComposerInputHandle | undefined;
  toolbar?: () => HTMLElement | undefined;
  dictationBar?: () => HTMLElement | undefined;
  onStart: () => void;
  onError: (message: string | null) => void;
}

interface DictationControls {
  busy: () => boolean;
  notice: () => string | null;
  dismissNotice: () => boolean;
}

export function createComposerController<D extends DictationControls>(
  props: ComposerControllerProps,
  createDictation: (input: ComposerDictationInput) => D,
  reservedWidth: Accessor<number>,
) {
  const refs: {
    toolbar?: HTMLDivElement;
    dictationBar?: HTMLElement | undefined;
    card?: HTMLFormElement;
    errorBanner?: HTMLDivElement | undefined;
    field?: ComposerInputHandle;
  } = {};
  const store = untrack(() => props.draftStore);
  const frames = createAnimationFrames();
  const focusInput = () => focusNativeComposer(() => refs.field?.focus());
  let returnFocusToInput = false;

  const client = createMemo(() => props.client);
  const newThread = createMemo(() => props.newThread);
  const thread = createMemo(() => props.thread);
  const engage = createMemo(() => props.onEngage);
  const onEngage = (id: string) => engage()(id);
  const onHarnessSwitched = createMemo(() => props.onHarnessSwitched);
  const onHeightChange = createMemo(() => props.onHeightChange);
  const isDraftMode = createMemo(() => Boolean(newThread()));
  const draftFocusKey = createMemo(() => newThread()?.focusKey ?? 0);
  const threadId = createMemo(() => (isDraftMode() ? null : (thread()?.id ?? null)));
  const sessionKey = createMemo(() => (isDraftMode() ? `draft:${store.sessionId()}` : threadId()));
  const isCreating = createMemo(() => !newThread() && props.creating);
  const isHostOffline = createMemo(() => Boolean(props.hostOffline));
  const inputLocked = createMemo(() => Boolean(props.noHarnesses) || isHostOffline());
  const held = createMemo(() => Boolean(props.held));
  bindObserver(
    () => (held() ? null : sessionKey()),
    () => frames.cancel,
  );
  const isCreatePending = () => isCreating() && thread()?.status !== "error";
  const isOffline = createMemo(() => props.connState !== "connected" || isHostOffline());
  const isRunning = createMemo(
    () => !isDraftMode() && !isCreating() && isTurnActive(thread()?.status),
  );

  const drafts = createDraftEditor(store, {
    threadId,
    newThread: isDraftMode,
    client,
    creating: isCreating,
  });

  bindConfirmedSendReconciliation({
    threadId,
    optimistic: () => props.optimistic,
    snapshot: drafts.snapshot,
    reconcileConfirmed: drafts.reconcileConfirmed,
    bannerMessage: () => bannerMessage(),
    errorBanner: () => refs.errorBanner,
    card: () => refs.card,
    textarea: () => refs.field?.element(),
    focusInput,
    resizeInput: () => refs.field?.resize(),
  });

  const delivery = createComposerDelivery({
    get optimistic() {
      return props.optimistic;
    },
    updateDraft: drafts.update,
    setError: drafts.setError,
    clearCarriedOptions: () =>
      settings.patchPendingHarnessSwitch({ harnessOptions: null, carriesOptions: false }),
    clearPendingHarnessSwitch: (id, expected) => settings.clearPendingHarnessSwitch(id, expected),
    onHarnessSwitched: (harnessId, pref) => onHarnessSwitched()(harnessId, pref),
    onEngage,
    onAccepted: () => {
      refs.field?.reset();
      haptic("commit");
      refs.field?.collapse();
    },
    onRejected: (id) => {
      if (threadId() === id) frames.schedule(() => refs.field?.resize());
    },
  });
  const sendText = (targetId: string, text: string) => {
    const daemon = client();
    if (!daemon || isOffline()) return Promise.reject(new Error(t("composer.error.notConnected")));
    return delivery.sendText(daemon, targetId, text);
  };
  const sendState = () => delivery.sendState(threadId());
  const isSending = () => sendState() !== "idle";

  const queue = createThreadQueue({
    client,
    clientEpoch: () => props.clientEpoch,
    connState: () => props.connState,
    threadId: () => (isCreating() ? null : threadId()),
    upcoming: () => props.upcoming ?? null,
    optimistic: untrack(() => props.optimistic),
    running: isRunning,
    onEdit: (id, item) => restoreMessage(id, item),
    onError: drafts.setError,
    onEngage,
  });

  const settings = createComposerSettings({
    thread,
    threadId,
    draft: newThread,
    draftScope: () => props.draftScope,
    creating: isCreating,
    catalog: () => props.harnessCatalog,
    catalogLoaded: () => props.harnessCatalogLoaded ?? true,
    catalogLoading: () => props.harnessCatalogLoading ?? [],
    profiles: () => props.profiles,
    harnessPrefs: () => props.harnessPrefs,
    client,
    clientEpoch: () => props.clientEpoch,
    hostId: () => props.hostId ?? null,
    connState: () => props.connState,
    running: isRunning,
    sendState,
    queuedSwitch: queue.queuedSwitch,
    setError: drafts.setError,
    setComposerError: drafts.setComposerError,
  });

  const skills = createSkills({
    hostId: () => props.hostId ?? null,
    clientEpoch: () => props.clientEpoch,
    client,
    connState: () => props.connState,
    session: sessionKey,
    cache: untrack(() => props.skillCache),
    source: settings.skillSource,
  });

  const prompts = createMemo(() => {
    const pending = isDraftMode() || isCreating() ? null : thread()?.pendingPermissions;
    return pending?.length ? pending : NO_PROMPTS;
  });
  const promptPending = createMemo(() => prompts().length > 0);
  const canQueue = createMemo(
    () => isRunning() && !promptPending() && !isPersistentThinking(thread()),
  );
  const hasAttachments = createMemo(
    () =>
      drafts.images().length > 0 ||
      drafts.attachments().length > 0 ||
      Boolean(newThread()?.instructions),
  );
  const promptDisabled = createMemo(() => isOffline() || !client() || isSending());
  const hasComposer = createMemo(() => isDraftMode() || Boolean(threadId()));
  const dictation = createDictation({
    client: () => props.dictationClient,
    sessionKey,
    locked: inputLocked,
    held,
    offline: () => props.connState !== "connected",
    draft: () => ({ text: drafts.text(), mentions: drafts.mentions() }),
    skills: skills.skills,
    field: () => refs.field,
    toolbar: () => refs.toolbar,
    dictationBar: () => refs.dictationBar,
    onStart: () => refs.field?.closeSuggestions(),
    onError: drafts.setComposerError,
  });

  const fileDrop = createFileDrop({
    blocked: () =>
      held() ||
      dictation.busy() ||
      !hasComposer() ||
      inputLocked() ||
      isCreating() ||
      isModalOpen(),
    onFiles: drafts.addFiles,
    resetKey: sessionKey,
  });
  const menuResetKey = createMemo(
    () =>
      `${threadId() ?? ""}:${isDraftMode()}:${draftFocusKey()}:${held() ? 1 : 0}:${fileDrop.active() ? 1 : 0}`,
  );
  const dock = createComposerDock({
    centerAnchor: () => props.centerAnchor,
    centerLift: () => props.centerLift,
    sessionKey,
    onHeightChange: (height) => onHeightChange()(height),
    onSettle: () => refs.field?.settle(),
  });

  const optionsMode = createMemo(() =>
    optionsToolbarMode(settings.harnessOptions().length, dock.columnWidth(), reservedWidth()),
  );
  const hasModels = createMemo(() =>
    canOpenModelPicker(
      props.profiles.length,
      props.harnessCatalog,
      settings.effectiveEntry(),
      Boolean(settings.pendingHarnessSwitch()),
    ),
  );
  const hasPermissions = createMemo(() => settings.permissions().length > 0);
  const hasReasoning = createMemo(() => Boolean(settings.activeModel()?.reasoningOptions.length));
  type Picker = { menu: PickerMenuId; key: string; mode: OptionsToolbarMode };
  const [picker, setPicker] = createSignal<Picker | null>((prev = null) => {
    const key = menuResetKey();
    const mode = optionsMode();
    const models = hasModels();
    const permissions = hasPermissions();
    const reasoning = hasReasoning();
    if (
      dictation.busy() ||
      !prev ||
      prev.key !== key ||
      closesOptionsMenu(prev.menu, prev.mode, mode)
    )
      return null;
    if (
      (prev.menu === "permissions" && !permissions) ||
      (prev.menu === "reasoning" && !reasoning) ||
      (prev.menu === "model" && !models)
    )
      return null;
    return prev;
  });
  const openMenu = createMemo(() => picker()?.menu ?? null);
  const openPicker = (menu: PickerMenuId) => {
    if (menu === "model" && !hasModels()) return;
    setPicker({ menu, key: menuResetKey(), mode: optionsMode() });
  };
  bindObserver(
    () => held() || fileDrop.active(),
    () => {
      refs.field?.closeSuggestions();
    },
  );
  const blockWhileHeld = (e: Event) => {
    if (!held()) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const heldBlockedEvents = ["click", "submit", "beforeinput", "paste", "change"] as const;

  const dropZone = createMemo(() => props.dropZone);
  bindObserver(dropZone, (zone) => fileDrop.bind(zone, window));

  const isMenuOpen = createMemo(() => openMenu() !== null);
  const setPickerOpen = (menu: PickerMenuId, open: boolean) => {
    if (open && (held() || isCreating())) return;
    if (open) {
      const textarea = refs.field?.element();
      returnFocusToInput = Boolean(
        textarea && document.activeElement === textarea && !isCoarsePointer(),
      );
      openPicker(menu);
    } else setPicker((current) => (current?.menu === menu ? null : current));
  };
  const popoverReturnFocus = () => (returnFocusToInput ? refs.field?.element() : undefined);

  const restoreFailedSend = (e?: MouseEvent) => {
    if (e && isKeyboardActivation(e)) ignoreHeldKey("Enter");
    if (drafts.restoreFailed()) frames.schedule(() => refs.field?.refocus(false));
  };

  bindObserver(drafts.error, (err) => {
    if (err) dictation.dismissNotice();
  });

  const dismissError = () => {
    if (drafts.error()) drafts.dismissError();
    else if (dictation.dismissNotice()) return;
    else if (!drafts.dismissError()) settings.dismissOptionsError();
  };

  const bannerMessage = () =>
    drafts.error() ||
    dictation.notice() ||
    (drafts.hasFailedSend() ? t("composer.error.previousSendFailed") : settings.optionsError());
  const restoreAction = createMemo(() =>
    drafts.hasFailedSend() && (drafts.error() || !dictation.notice())
      ? t("composer.actions.restore")
      : undefined,
  );
  const draftIssue = createMemo(() => (bannerMessage() ? null : (newThread()?.issue ?? null)));
  const resolveIssue = (e?: MouseEvent) => {
    const issue = draftIssue();
    if (issue?.field === "projects") issue.retry();
    else if (issue?.field === "harness") openPicker("model");
    else if (issue) newThread()?.onChooseLocation(Boolean(e && isKeyboardActivation(e)));
  };

  const canChooseLocation = createMemo(() => newThread()?.needsLocation && drafts.hasContent());
  const canActivateDraftSend = createMemo(() =>
    Boolean(newThread()?.canSubmit || canChooseLocation()),
  );

  const submit = async (mode: DeliveryMode, byKeyboard = false) => {
    if (held() || dictation.busy() || inputLocked()) return;
    const draft = newThread();
    if (draft) {
      if (isOffline() || !client() || drafts.reading()) return;
      if (canChooseLocation()) {
        draft.onChooseLocation(byKeyboard);
        return;
      }
      if (!draft.canSubmit) return;
      haptic("commit");
      const keepFocus = !isCoarsePointer() && Boolean(refs.card?.contains(document.activeElement));
      const sent = draft.onSubmit();
      if (keepFocus) refs.field?.focus();
      await sent;
      return;
    }
    if (isCreating()) return;
    const daemon = client();
    const targetId = threadId();
    if (!daemon || !targetId || isOffline()) return;
    await delivery.deliver({
      client: daemon,
      threadId: targetId,
      mode,
      draft: drafts.snapshot(targetId),
      reading: drafts.readingFor(targetId),
      plan: settings.transferPlan(),
      pendingHarnessSwitch: settings.pendingHarnessSwitch,
      prompts: prompts(),
      running: isRunning(),
    });
  };

  const respondToPrompt = async (requestId: string, response: ThreadPermissionResponse) => {
    const daemon = client();
    const targetId = threadId();
    if (held()) throw new Error(t("composer.error.switchingThreads"));
    if (!daemon || !targetId) return;
    drafts.setError(targetId, null);
    onEngage(targetId);
    try {
      await daemon.respondToPermission(targetId, requestId, response);
    } catch (err) {
      drafts.setError(targetId, errorText(err));
      throw err;
    }
  };

  const restoreMessage = (targetId: string, message: SentMessage) => {
    const merged = drafts.restoreMessage(targetId, message);
    if (!merged) return;
    if (!held() && threadId() === targetId) {
      frames.schedule(() => refs.field?.refocus(true, merged.selectFrom ?? undefined));
    }
  };

  const canAppendDraft = (targetId: string, rawText?: string): boolean => {
    if (
      isDraftMode() ||
      held() ||
      inputLocked() ||
      isOffline() ||
      isCreating() ||
      dictation.busy() ||
      threadId() !== targetId ||
      Boolean(thread()?.archivedAt)
    ) {
      return false;
    }
    return rawText === undefined || appendDraftText(drafts.snapshot(targetId), rawText) !== null;
  };

  const appendDraft = (targetId: string, rawText: string): boolean => {
    if (!canAppendDraft(targetId)) return false;
    const cur = drafts.snapshot(targetId);
    const next = appendDraftText(cur, rawText);
    if (!next) return false;
    if (refs.field?.element()) {
      const isAppend = cur.text.trim().length > 0;
      const range = isAppend
        ? { start: cur.text.length, end: cur.text.length }
        : { start: 0, end: cur.text.length };
      const inserted = isAppend ? next.text.slice(cur.text.length) : next.text;
      refs.field.replace(
        range,
        inserted,
        { text: next.text, mentions: next.mentions },
        next.text.length,
      );
      if (drafts.snapshot(targetId).text !== next.text) {
        drafts.update(targetId, () => next);
      }
      frames.schedule(() => {
        const el = refs.field?.element();
        if (el && (document.activeElement !== el || canFocusNativeComposer()))
          refs.field?.refocus(true);
      });
    } else {
      drafts.update(targetId, () => next);
      frames.schedule(() => refs.field?.refocus(true));
    }
    return true;
  };

  const transferBar = createMemo<TransferBarView | null>((sending = null) => {
    const executing = sendState() === "switch";
    if (executing && sending?.executing) return sending;
    const plan = settings.transferPlan();
    const current = thread();
    if (!plan || !current || isDraftMode() || isCreating()) return null;
    return describeTransferBar({
      plan,
      target: formatTransferTarget(
        plan.target.harnessId,
        current.provider,
        props.alternateAccounts,
        props.harnessCatalog,
      ),
      executing,
      running: isRunning() || promptPending(),
    });
  });

  const cancelSwitch = () => {
    const keepFocus = !isCoarsePointer() && Boolean(refs.card?.contains(document.activeElement));
    settings.resetPendingHarnessSwitch();
    if (keepFocus) refs.field?.focus();
  };

  const choosePermissions = () => {
    const textarea = refs.field?.element();
    if (!textarea || document.activeElement !== textarea || isCoarsePointer()) {
      refs.card
        ?.querySelector<HTMLElement>('[data-picker-trigger="permissions"]')
        ?.focus({ preventScroll: true });
    }
    setPickerOpen("permissions", true);
  };

  const cardHandlers = createComposerCardHandlers({
    isDictating: dictation.busy,
    isMenuOpen,
    shouldReturnFocusToInput: () => returnFocusToInput,
    getTextarea: () => refs.field?.element(),
    focusInput,
  });

  useBootGate(
    "composer",
    () =>
      !hasComposer() ||
      (dock.measured() && (!isDraftMode() || inputLocked() || settings.optionsSettled())),
  );

  return {
    refs,
    client,
    thread,
    threadId,
    sessionKey,
    isDraftMode,
    draftFocusKey,
    isCreating,
    isHostOffline,
    inputLocked,
    held,
    isCreatePending,
    isOffline,
    isRunning,
    drafts,
    isSending,
    queue,
    settings,
    skills,
    prompts,
    promptPending,
    canQueue,
    hasAttachments,
    promptDisabled,
    hasComposer,
    fileDrop,
    openMenu,
    optionsMode,
    dictation,
    blockWhileHeld,
    heldBlockedEvents,
    isMenuOpen,
    setPickerOpen,
    popoverReturnFocus,
    dock,
    restoreFailedSend,
    dismissError,
    bannerMessage,
    restoreAction,
    draftIssue,
    resolveIssue,
    canActivateDraftSend,
    submit,
    respondToPrompt,
    transferBar,
    cancelSwitch,
    choosePermissions,
    cardHandlers,
    handle: {
      sendText,
      restoreMessage,
      canAppendDraft,
      appendDraft,
      armLaunchGlide: dock.armLaunchGlide,
      flushHeight: dock.flushHeight,
      draftOptionsSettled: settings.draftOptionsSettled,
    },
  };
}
