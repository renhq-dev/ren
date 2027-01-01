import { createMemo, onCleanup, Show, untrack } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import Upload from "@lucide/solid/icons/upload";
import { useBootGate } from "../../lib/bootBarrier";
import type { ReadSentPrompts } from "../../lib/composer/promptRecall";
import { createComposerCardHandlers } from "../../lib/composer/composerCardInteraction";
import { createComposerDelivery, type DeliveryMode } from "../../lib/composer/composerDelivery";
import { createComposerDock } from "../../lib/composer/composerDock";
import { isPersistentThinking } from "../../lib/composer/composerKeys";
import { createAnimationFrames } from "../../lib/platform/clock";
import {
  appendDraftText,
  createComposerDrafts,
  type NewThreadDraftSource,
  type SentMessage,
} from "../../lib/composer/composerDrafts";
import {
  createComposerSettings,
  type NewThreadSettingsSource,
  type UpcomingDraftSource,
} from "../../lib/composer/composerSettings";
import { bindConfirmedSendReconciliation } from "../../lib/composer/composerInputLifecycle";
import { ignoreHeldKey, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { errorText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { createFileDrop } from "../../lib/composer/fileDrop";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { draftInstructionsChip } from "../../lib/settings/instructions";
import { useInstructions } from "../../lib/settings/instructionsStore";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { DraftProjectDefault, DraftTargetIssue } from "../../lib/threads/newThreadStore";
import type { OptimisticStore } from "../../lib/composer/optimistic";
import { isCoarsePointer } from "../../lib/platform/media";
import { canFocusNativeComposer, focusNativeComposer, haptic } from "../../lib/platform/platform";
import type { DaemonConnState, RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import type { Profile } from "../../lib/harnesses/profiles";
import { predictionFor, type LatestReply } from "../../lib/settings/promptPredictions";
import {
  arePromptPredictionsEnabled,
  type PromptPredictionsStore,
} from "../../lib/settings/promptPredictionsStore";
import { composerPlaceholder, type PromptRequest } from "../../lib/composer/prompts";
import type { HarnessDraftPref } from "../../lib/sidebar/sidebar";
import { createSkills, type SkillCache } from "../../lib/composer/skills";
import {
  describeTransferBar,
  formatTransferTarget,
  type TransferBarView,
} from "../../lib/composer/pendingHarnessSwitch";
import { createThreadQueue, type ThreadQueueSource } from "../../lib/composer/threadQueue";
import { isTurnActive } from "../../lib/daemon/threads";
import { isModalOpen } from "../../lib/interaction/overlay";
import { ErrorBanner } from "../ui/States";
import { ComposerAttachments } from "./ComposerAttachments";
import { ComposerInput, type ComposerInputHandle } from "./ComposerInput";
import { ComposerToolbar, type PickerMenuId } from "./ComposerToolbar";
import { ComposerTransferBar } from "./ComposerTransferBar";
import { measureDockHeight } from "./composerSizing";
import type { ComposerStageAnchor } from "../../lib/composer/composerStage";
import { createComposerDictation } from "./composerDictation";
import { DictationBar } from "./DictationBar";
import { ComposerPopoverContext } from "./Picker";
import { PromptCard, type PromptCardProps } from "./PromptCard";
import { QueueBar } from "./QueueBar";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { ownedRef } from "../../lib/ownedRef";
import styles from "./Composer.module.css";

const NO_PROMPTS: readonly PromptRequest[] = [];

interface ComposerNewThreadConfig extends NewThreadDraftSource, NewThreadSettingsSource {
  projectDefault?: DraftProjectDefault | null;
  canSubmit: boolean;
  blockedReason: string | null;
  hasForkContext?: boolean;
  needsLocation: boolean;
  issue: DraftTargetIssue | null;
  systemPrompt: string | null;
  systemPromptSource: string | null;
  focusKey: number;
  onClearSystemPrompt: () => void;
  onChooseLocation: (byKeyboard?: boolean) => void;
  onSubmit: () => Promise<void> | void;
}

export interface ComposerHandle {
  toggleDictation: () => void;
  stopThread: (threadId: string) => Promise<void>;
  sendText: (threadId: string, text: string) => Promise<void>;
  restoreMessage: (threadId: string, message: SentMessage) => void;
  canAppendDraft: (threadId: string, text?: string) => boolean;
  appendDraft: (threadId: string, text: string) => boolean;
  armLaunchGlide: () => void;
  flushHeight: () => void;
  draftOptionsSettled: () => boolean;
}

export interface ComposerProps {
  client: RoutedRenDaemonClient | null;
  dictationClient: RoutedRenDaemonClient | null;
  hostId?: string | null;
  clientEpoch: number;
  thread: RenAgent | null;
  threads: readonly RenAgent[];
  locations: readonly RenWorkspace[];
  unreadThreadIds: ReadonlySet<string>;
  workingThreadIds: ReadonlySet<string>;
  waitingThreadIds?: ReadonlySet<string>;
  connState: DaemonConnState;
  optimistic: OptimisticStore;
  promptPredictions?: PromptPredictionsStore | undefined;
  latestReply?: LatestReply | null | undefined;
  creating: boolean;
  held?: boolean | undefined;
  upcoming?: ThreadQueueSource | null;
  upcomingDraft?: UpcomingDraftSource | null | undefined;
  newThread: ComposerNewThreadConfig | null;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly AlternateAccount[];
  profiles: readonly Profile[];
  harnessPrefs: Readonly<Record<string, HarnessDraftPref>>;
  onHarnessSwitched: (harnessId: string, pref: HarnessDraftPref) => void;
  noHarnesses?: boolean;
  hostOffline?: string | null;
  onHeightChange: (height: number) => void;
  centerLift?: number;
  centerAnchor?: ComposerStageAnchor | null;
  handleRef?: ((handle: ComposerHandle | null) => void) | undefined;
  readSentPrompts: ReadSentPrompts;
  skillCache?: SkillCache;
  onEngage: (threadId: string) => void;
  dropZone?: HTMLElement | undefined;
}

export function Composer(props: ComposerProps) {
  const frames = createAnimationFrames();
  let cardEl: HTMLFormElement | undefined;
  let errorBannerEl: HTMLDivElement | undefined;
  let toolbarEl: HTMLDivElement | undefined;
  let dictationBarEl: HTMLElement | undefined;
  let field: ComposerInputHandle | undefined;
  const focusInput = () => focusNativeComposer(() => field?.focus());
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
  const sessionKey = createMemo(() =>
    isDraftMode() ? `draft:${newThread()?.sessionId}` : threadId(),
  );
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

  const drafts = createComposerDrafts({
    threadId,
    draft: newThread,
    threads: () => props.threads,
    client,
    creating: isCreating,
  });

  bindConfirmedSendReconciliation({
    threadId,
    optimistic: () => props.optimistic,
    snapshot: drafts.snapshot,
    reconcileConfirmed: drafts.reconcileConfirmed,
    bannerMessage: () => bannerMessage(),
    errorBanner: () => errorBannerEl,
    card: () => cardEl,
    textarea: () => field?.element(),
    focusInput,
    resizeInput: () => field?.resize(),
  });

  const delivery = createComposerDelivery({
    get optimistic() {
      return props.optimistic;
    },
    updateDraft: drafts.update,
    setError: drafts.setError,
    clearCarriedOptions: () =>
      settings.patchPendingHarnessSwitch({ providerOptions: null, carriesOptions: false }),
    clearPendingHarnessSwitch: (id, expected) => settings.clearPendingHarnessSwitch(id, expected),
    onHarnessSwitched: (harnessId, pref) => onHarnessSwitched()(harnessId, pref),
    onEngage,
    onAccepted: () => {
      field?.reset();
      haptic("commit");
      field?.collapse();
    },
    onRejected: (id) => {
      if (threadId() === id) frames.schedule(() => field?.resize());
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
    upcomingDraft: () => props.upcomingDraft ?? null,
    creating: isCreating,
    catalog: () => props.harnessCatalog,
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

  const instructions = useInstructions();
  const draftInstructions = createMemo(() => {
    const draft = newThread();
    if (!draft || props.hostId || !instructions) return null;
    const chip = draftInstructionsChip(
      instructions.file(),
      draft.provider,
      draft.modelId,
      props.harnessCatalog,
    );
    if (!chip) return null;
    const { scope, key } = chip.target;
    return {
      label: chip.label,
      onOpen: (opener: HTMLElement) => instructions.open({ scope, key, edit: true }, opener),
    };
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
      Boolean(newThread()?.systemPrompt),
  );
  const promptDisabled = createMemo(() => isOffline() || !client() || isSending());
  const predictionReply = createMemo<LatestReply | null>(() => {
    const current = thread();
    if (
      !arePromptPredictionsEnabled() ||
      isDraftMode() ||
      inputLocked() ||
      isRunning() ||
      isSending() ||
      promptPending() ||
      hasAttachments() ||
      !current ||
      Boolean(current.archivedAt) ||
      (current.status !== "idle" && current.status !== "closed")
    ) {
      return null;
    }
    const id = threadId();
    const reply = props.latestReply;
    return id && reply?.threadId === id ? reply : null;
  });
  const prediction = createMemo<string | null>(() => {
    const reply = predictionReply();
    return predictionFor(reply, props.promptPredictions?.forThread(reply?.threadId ?? null));
  });

  const dictation = createComposerDictation({
    client: () => props.dictationClient,
    sessionKey,
    locked: inputLocked,
    held,
    offline: () => props.connState !== "connected",
    draft: () => ({ text: drafts.text(), mentions: drafts.mentions() }),
    skills: skills.skills,
    field: () => field,
    toolbar: () => toolbarEl,
    dictationBar: () => dictationBarEl,
    onStart: () => {
      setOpenMenu(null);
      field?.closeSuggestions();
    },
    onError: drafts.setComposerError,
  });

  const hasComposer = createMemo(() => isDraftMode() || Boolean(threadId()));
  const fileDrop = createFileDrop({
    blocked: () => held() || !hasComposer() || inputLocked() || isCreating() || isModalOpen(),
    onFiles: drafts.addFiles,
    resetKey: sessionKey,
  });
  const menuResetKey = createMemo(
    () =>
      `${threadId() ?? ""}:${isDraftMode()}:${draftFocusKey()}:${held() ? 1 : 0}:${fileDrop.active() ? 1 : 0}`,
  );
  const [openMenu, setOpenMenu] = createKeyedSignal<PickerMenuId | null, string>(
    menuResetKey,
    () => null,
  );
  bindObserver(
    () => held() || fileDrop.active(),
    () => {
      field?.closeSuggestions();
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
      const textarea = field?.element();
      returnFocusToInput = Boolean(
        textarea && document.activeElement === textarea && !isCoarsePointer(),
      );
    }
    setOpenMenu((current) => (open ? menu : current === menu ? null : current));
  };
  const popoverReturnFocus = () => (returnFocusToInput ? field?.element() : undefined);

  const dock = createComposerDock({
    centerAnchor: () => props.centerAnchor,
    centerLift: () => props.centerLift,
    sessionKey,
    measureHeight: measureDockHeight,
    onHeightChange: (height) => onHeightChange()(height),
    onSettle: () => field?.settle(),
  });

  const restoreFailedSend = (e?: MouseEvent) => {
    if (e && isKeyboardActivation(e)) ignoreHeldKey("Enter");
    if (drafts.restoreFailed()) frames.schedule(() => field?.refocus(false));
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
  const predictionKey = createMemo(() => {
    const reply = props.latestReply;
    return reply && reply.threadId === threadId() ? reply.turnKey : null;
  });
  const draftIssue = createMemo(() => (bannerMessage() ? null : (newThread()?.issue ?? null)));
  const resolveIssue = (e?: MouseEvent) => {
    const issue = draftIssue();
    if (issue?.field === "projects") issue.retry();
    else if (issue?.field === "harness") setOpenMenu("model");
    else if (issue) newThread()?.onChooseLocation(Boolean(e && isKeyboardActivation(e)));
  };

  const canChooseLocation = createMemo(() => newThread()?.needsLocation && drafts.hasContent());
  const canActivateDraftSend = createMemo(() =>
    Boolean(newThread()?.canSubmit || canChooseLocation()),
  );

  const submit = async (mode: DeliveryMode, byKeyboard = false) => {
    if (held() || dictation.active() || inputLocked()) return;
    const draft = newThread();
    if (draft) {
      if (isOffline() || !client() || drafts.reading()) return;
      if (canChooseLocation()) {
        draft.onChooseLocation(byKeyboard);
        return;
      }
      if (!draft.canSubmit) return;
      haptic("commit");
      const keepFocus = !isCoarsePointer() && Boolean(cardEl?.contains(document.activeElement));
      const sent = draft.onSubmit();
      if (keepFocus) field?.focus();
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

  const respondToPrompt: PromptCardProps["onRespond"] = async (requestId, response) => {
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
      frames.schedule(() => field?.refocus(true, merged.selectFrom ?? undefined));
    }
  };

  const canAppendDraft = (targetId: string, rawText?: string): boolean => {
    if (
      isDraftMode() ||
      held() ||
      inputLocked() ||
      isOffline() ||
      isCreating() ||
      dictation.active() ||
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
    if (field?.element()) {
      const isAppend = cur.text.trim().length > 0;
      const range = isAppend
        ? { start: cur.text.length, end: cur.text.length }
        : { start: 0, end: cur.text.length };
      const inserted = isAppend ? next.text.slice(cur.text.length) : next.text;
      field.replace(
        range,
        inserted,
        { text: next.text, mentions: next.mentions },
        next.text.length,
      );
      if (drafts.snapshot(targetId).text !== next.text) {
        drafts.update(targetId, () => next);
      }
      frames.schedule(() => {
        const el = field?.element();
        if (el && (document.activeElement !== el || canFocusNativeComposer())) field?.refocus(true);
      });
    } else {
      drafts.update(targetId, () => next);
      frames.schedule(() => field?.refocus(true));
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
        plan.target.provider,
        current.provider,
        props.alternateAccounts,
        props.harnessCatalog,
      ),
      executing,
      running: isRunning() || promptPending(),
    });
  });

  const cancelSwitch = () => {
    const keepFocus = !isCoarsePointer() && Boolean(cardEl?.contains(document.activeElement));
    settings.resetPendingHarnessSwitch();
    if (keepFocus) field?.focus();
  };

  const choosePermissions = () => {
    const textarea = field?.element();
    if (!textarea || document.activeElement !== textarea || isCoarsePointer()) {
      cardEl
        ?.querySelector<HTMLElement>('[data-picker-trigger="permissions"]')
        ?.focus({ preventScroll: true });
    }
    setPickerOpen("permissions", true);
  };

  const cardHandlers = createComposerCardHandlers({
    isDictating: dictation.active,
    isMenuOpen,
    shouldReturnFocusToInput: () => returnFocusToInput,
    getTextarea: () => field?.element(),
    focusInput,
  });

  useBootGate(
    "composer",
    () =>
      !hasComposer() ||
      (dock.measured() && (!isDraftMode() || inputLocked() || settings.optionsSettled())),
  );

  untrack(() =>
    props.handleRef?.({
      toggleDictation: dictation.toggle,
      stopThread: drafts.stopThread,
      sendText,
      restoreMessage,
      canAppendDraft,
      appendDraft,
      armLaunchGlide: dock.armLaunchGlide,
      flushHeight: dock.flushHeight,
      draftOptionsSettled: settings.draftOptionsSettled,
    }),
  );
  onCleanup(() => props.handleRef?.(null));

  return (
    <Show when={hasComposer()}>
      <div
        class={styles.outer}
        data-host-id={props.hostId ?? ""}
        data-prompt-pending={promptPending() ? "true" : undefined}
        data-lifted={dock.isLifted() || dock.gliding() ? "true" : undefined}
        data-anchored={dock.anchoredTop() !== null ? "top" : undefined}
        ref={ownedRef((el) => {
          dock.setOuterEl(el);
          for (const type of heldBlockedEvents) el.addEventListener(type, blockWhileHeld, true);
          return () => {
            for (const type of heldBlockedEvents) {
              el.removeEventListener(type, blockWhileHeld, true);
            }
          };
        })}
      >
        <div
          class={styles.column}
          style={{
            transform: dock.columnTransform(),
          }}
          ref={(el) => {
            dock.setColumnEl(el);
          }}
        >
          <ErrorBanner
            ref={(el) => {
              errorBannerEl = el;
            }}
            class={styles.error}
            message={bannerMessage()}
            action={restoreAction()}
            onAction={restoreFailedSend}
            onDismiss={dismissError}
          />
          <ErrorBanner
            class={styles.error}
            message={draftIssue()?.message}
            action={draftIssue()?.action ?? t("composer.actions.chooseLocation")}
            onAction={resolveIssue}
          />
          <Show when={!isDraftMode() && !isCreating()}>
            <PromptCard
              threadId={threadId()}
              hostId={props.hostId ?? null}
              readFile={client()?.readFile ?? null}
              cwd={thread()?.cwd ?? null}
              threads={props.threads}
              requests={prompts()}
              disabled={promptDisabled()}
              onRespond={respondToPrompt}
            />
            <QueueBar
              client={client()}
              clientEpoch={props.clientEpoch}
              threadId={threadId()}
              threads={props.threads}
              connState={props.connState}
              locked={promptPending()}
              queue={queue}
              harnessCatalog={props.harnessCatalog}
              alternateAccounts={props.alternateAccounts}
            />
          </Show>
          <form
            ref={(el) => {
              cardEl = el;
            }}
            class={`${styles.card} ${inputLocked() || dictation.active() ? styles.cardDisabled : ""} ${
              fileDrop.active() ? styles.cardDropActive : ""
            }`}
            data-dictation={dictation.active() ? dictation.phase() : undefined}
            onPointerDown={cardHandlers.onPointerDown}
            onMouseDown={cardHandlers.onMouseDown}
            onClick={cardHandlers.onClick}
            onSubmit={(e) => {
              e.preventDefault();
              void submit("send");
            }}
          >
            <ComposerPopoverContext value={popoverReturnFocus}>
              <span class={styles.cardGlass} aria-hidden="true" />
              <span ref={glassSheenRef()} class={styles.cardRim} aria-hidden="true" />
              <div
                class={styles.cardContent}
                data-transfer-bar={transferBar() ? "true" : undefined}
              >
                <Show when={transferBar()}>
                  {(view) => (
                    <ComposerTransferBar
                      view={view()}
                      inert={dictation.active()}
                      onCancel={cancelSwitch}
                      onChoose={choosePermissions}
                    />
                  )}
                </Show>
                <ComposerInput
                  ref={(handle) => {
                    field = handle;
                  }}
                  text={drafts.text()}
                  mentions={drafts.mentions()}
                  sessionKey={sessionKey()}
                  threadId={threadId()}
                  hostId={props.hostId ?? null}
                  draftMode={isDraftMode()}
                  focusKey={draftFocusKey()}
                  threads={props.threads}
                  locations={props.locations}
                  unreadThreadIds={props.unreadThreadIds}
                  workingThreadIds={props.workingThreadIds}
                  waitingThreadIds={props.waitingThreadIds}
                  skills={skills}
                  creating={inputLocked()}
                  recording={dictation.active()}
                  held={held()}
                  canQueue={canQueue()}
                  menuOpen={isMenuOpen()}
                  placeholder={composerPlaceholder(
                    prompts()[0],
                    props.noHarnesses,
                    props.hostOffline ?? null,
                    canQueue(),
                  )}
                  prediction={prediction()}
                  predictionKey={predictionKey()}
                  preview={dictation.preview()}
                  transcribing={dictation.transcribing()}
                  listening={dictation.listening()}
                  anchorRect={() =>
                    cardEl?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 }
                  }
                  readSentPrompts={props.readSentPrompts}
                  onCommit={drafts.commitText}
                  onFiles={drafts.addFiles}
                  onSubmit={(mode) => void submit(mode, true)}
                >
                  <ComposerAttachments
                    sessionKey={sessionKey()}
                    remote={Boolean(props.hostId)}
                    hideForkTranscript={Boolean(newThread()?.hasForkContext)}
                    images={drafts.images()}
                    attachments={drafts.attachments()}
                    systemPrompt={newThread()?.systemPrompt}
                    systemPromptSource={newThread()?.systemPromptSource}
                    instructions={draftInstructions()}
                    removable={!inputLocked()}
                    onRemoveImage={drafts.dropImage}
                    onRemoveAttachment={drafts.dropAttachment}
                    onClearSystemPrompt={() => newThread()?.onClearSystemPrompt()}
                  />
                </ComposerInput>

                <div
                  class={styles.controls}
                  ref={ownedRef((el) => {
                    const onClickCapture = (e: MouseEvent) => {
                      if (!dictation.blocksClick(e)) return;
                      e.preventDefault();
                      e.stopPropagation();
                    };
                    el.addEventListener("click", onClickCapture, true);
                    return () => el.removeEventListener("click", onClickCapture, true);
                  })}
                >
                  <ComposerToolbar
                    projectDefault={newThread()?.projectDefault}
                    toolbarRef={(el) => {
                      toolbarEl = el;
                    }}
                    client={client()}
                    thread={thread()}
                    threads={props.threads}
                    threadId={threadId()}
                    harnessCatalog={props.harnessCatalog}
                    alternateAccounts={props.alternateAccounts}
                    profiles={props.profiles}
                    drafts={drafts}
                    settings={settings}
                    dictation={dictation}
                    prompts={prompts()}
                    isDraftMode={isDraftMode()}
                    isCreating={isCreating()}
                    isCreatePending={isCreatePending()}
                    isHostOffline={isHostOffline()}
                    isOffline={isOffline()}
                    isRunning={isRunning()}
                    isSending={isSending()}
                    inputLocked={inputLocked()}
                    canActivateDraftSend={canActivateDraftSend()}
                    draftBlockedReason={newThread()?.blockedReason}
                    columnWidth={dock.columnWidth()}
                    openMenu={openMenu()}
                    onSetPickerOpen={setPickerOpen}
                    onSubmit={(mode) => void submit(mode)}
                  />
                  <DictationBar
                    view={dictation.view()}
                    sessionKey={sessionKey()}
                    shouldFocusFinish={dictation.shouldFocusFinish}
                    barRef={(el) => {
                      dictationBarEl = el;
                    }}
                    onDiscard={dictation.discard}
                    onFinish={dictation.toggle}
                  />
                </div>
              </div>
              <Show when={fileDrop.active()}>
                <div class={styles.dropOverlay}>
                  <Upload size={16} strokeWidth={1.85} class={styles.dropIcon ?? ""} />
                  <span>{t("composer.drop.hint")}</span>
                </div>
              </Show>
            </ComposerPopoverContext>
          </form>
        </div>
      </div>
    </Show>
  );
}
