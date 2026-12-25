import { createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import Upload from "lucide-solid/icons/upload";
import { createComposerCardHandlers } from "../../lib/composer/composerCardInteraction";
import {
  createComposerDelivery,
  createTextSender,
  type DeliveryMode,
} from "../../lib/composer/composerDelivery";
import { createComposerDock } from "../../lib/composer/composerDock";
import {
  createComposerDrafts,
  type NewThreadDraftSource,
  type SentMessage,
} from "../../lib/composer/composerDrafts";
import {
  createComposerSettings,
  type NewThreadSettingsSource,
} from "../../lib/composer/composerSettings";
import {
  focusFirstAvailable,
  isFocusableTarget,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { errorText } from "../../lib/errorText";
import { createFileDrop } from "../../lib/composer/fileDrop";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { draftInstructionsChip } from "../../lib/settings/instructions";
import { useInstructions } from "../../lib/settings/instructionsStore";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { DraftTargetIssue } from "../../lib/threads/newThreadStore";
import type { OptimisticStore } from "../../lib/composer/optimistic";
import { isCoarsePointer } from "../../lib/composer/composerKeys";
import { haptic } from "../../lib/platform/platform";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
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
import { isTurnActive } from "../../lib/threads/threadActions";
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
import { glassSheen } from "../../lib/motion/glassSheen";
import styles from "./Composer.module.css";

interface ComposerNewThreadConfig extends NewThreadDraftSource, NewThreadSettingsSource {
  canSubmit: boolean;
  blockedReason: string | null;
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
  armLaunchGlide: () => void;
  flushHeight: () => void;
}

export interface ComposerProps {
  client: RenDaemonClient | null;
  dictationClient: RenDaemonClient | null;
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
  promptPredictions?: PromptPredictionsStore;
  latestReply?: LatestReply | null;
  creating: boolean;
  held?: boolean;
  upcoming?: ThreadQueueSource | null;
  newThread: ComposerNewThreadConfig | null;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly AlternateAccount[];
  profiles: readonly Profile[];
  harnessPrefs: Readonly<Record<string, HarnessDraftPref>>;
  onHarnessSwitched: (harnessId: string, pref: HarnessDraftPref) => void;
  noHarnesses?: boolean;
  hostOffline?: string | null;
  hostLabel?: string | null;
  onHeightChange: (height: number) => void;
  centerLift?: number;
  centerAnchor?: ComposerStageAnchor | null;
  handleRef?: (handle: ComposerHandle | null) => void;
  onDictatingChange: (active: boolean) => void;
  onFocusChange: (focused: boolean) => void;
  readSentPrompts: (threadId: string) => readonly string[];
  skillCache?: SkillCache;
  onEngage: (threadId: string) => void;
  dropZone?: HTMLElement;
}

export function Composer(props: ComposerProps) {
  const [openMenu, setOpenMenu] = createSignal<PickerMenuId | null>(null);
  const [inputFocused, setInputFocused] = createSignal(false);
  let cardEl: HTMLFormElement | undefined;
  let errorBannerEl: HTMLDivElement | undefined;
  let toolbarEl: HTMLDivElement | undefined;
  let dictationBarEl: HTMLElement | undefined;
  let field: ComposerInputHandle | undefined;
  let returnFocusToInput = false;

  const isDraftMode = createMemo(() => Boolean(props.newThread));
  const draftSessionId = createMemo(() => props.newThread?.sessionId ?? 0);
  const draftFocusKey = createMemo(() => props.newThread?.focusKey ?? 0);
  const threadId = createMemo(() => (isDraftMode() ? null : (props.thread?.id ?? null)));
  const sessionKey = createMemo(() => (isDraftMode() ? `draft:${draftSessionId()}` : threadId()));
  const isCreating = createMemo(() => !props.newThread && props.creating);
  const isHostOffline = createMemo(() => Boolean(props.hostOffline));
  const inputLocked = createMemo(() => Boolean(props.noHarnesses) || isHostOffline());
  const held = createMemo(() => Boolean(props.held));
  const isCreatePending = () => isCreating() && props.thread?.status !== "error";
  const isOffline = () => props.connState !== "connected" || isHostOffline();
  const isRunning = () => !props.newThread && !isCreating() && isTurnActive(props.thread?.status);

  const drafts = createComposerDrafts({
    threadId,
    draft: () => props.newThread,
    threads: () => props.threads,
    client: () => props.client,
    creating: isCreating,
  });

  createEffect(() => {
    const id = threadId();
    if (!id) return;
    const cur = drafts.snapshot(id);
    if (!cur.rejectedSend && !cur.failedSend?.messageId) return;
    const confirmed = props.optimistic.confirmedIdsFor(id);
    if (confirmed.size === 0) return;
    const clearedDraft =
      cur.rejectedSend?.restoredIntoDraft && confirmed.has(cur.rejectedSend.messageId);
    const banner = errorBannerEl;
    const hadBanner = Boolean(untrack(bannerMessage));
    const bannerOwned = Boolean(banner?.contains(document.activeElement));
    if (untrack(() => drafts.reconcileConfirmed(id, confirmed))) {
      if (clearedDraft) requestAnimationFrame(() => field?.resize());
      if (hadBanner && !untrack(bannerMessage)) {
        announcePolite("Message sent");
        if (bannerOwned) {
          queueMicrotask(() => {
            if (!isFocusLost(banner)) return;
            const textarea = field?.element();
            if (textarea && isFocusableTarget(textarea)) {
              field?.focus();
              return;
            }
            const scrollRegion =
              cardEl?.closest("main")?.querySelector<HTMLElement>("[data-timeline-scroll]") ?? null;
            focusFirstAvailable([scrollRegion]);
          });
        }
      }
    }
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
    onHarnessSwitched: (harnessId, pref) => props.onHarnessSwitched(harnessId, pref),
    onEngage: (id) => props.onEngage(id),
    onAccepted: () => {
      field?.reset();
      haptic("commit");
      field?.collapse();
    },
    onRejected: (id) => {
      if (threadId() === id) requestAnimationFrame(() => field?.resize());
    },
  });
  const textSender = createTextSender({
    get optimistic() {
      return props.optimistic;
    },
    onEngage: (id) => props.onEngage(id),
  });
  const sendText = (targetId: string, text: string) => {
    const client = props.client;
    if (!client || isOffline()) return Promise.reject(new Error("Not connected."));
    return textSender(client, targetId, text);
  };
  const sendState = () => delivery.sendState(threadId());
  const isSending = () => sendState() !== "idle";

  const queue = createThreadQueue({
    client: () => props.client,
    clientEpoch: () => props.clientEpoch,
    connState: () => props.connState,
    threadId: () => (isCreating() ? null : threadId()),
    upcoming: () => props.upcoming ?? null,
    optimistic: untrack(() => props.optimistic),
    running: isRunning,
    onEdit: (id, item) => restoreMessage(id, item),
    onError: drafts.setError,
    onEngage: (id) => props.onEngage(id),
  });

  const settings = createComposerSettings({
    thread: () => props.thread,
    threadId,
    draft: () => props.newThread,
    creating: isCreating,
    catalog: () => props.harnessCatalog,
    profiles: () => props.profiles,
    harnessPrefs: () => props.harnessPrefs,
    client: () => props.client,
    clientEpoch: () => props.clientEpoch,
    remote: () => Boolean(props.hostId),
    connState: () => props.connState,
    running: isRunning,
    sendState,
    queuedSwitch: queue.queuedSwitch,
    setError: drafts.setError,
    setComposerError: drafts.setComposerError,
  });

  const instructions = useInstructions();
  const draftInstructions = createMemo(() => {
    const draft = props.newThread;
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
    client: () => props.client,
    connState: () => props.connState,
    session: sessionKey,
    cache: untrack(() => props.skillCache),
    source: () => {
      if (isCreating()) return null;
      const thread = props.thread;
      const chosen = props.newThread ?? settings.pendingHarnessSwitch();
      if (!props.newThread && thread && (!chosen || chosen.provider === thread.provider)) {
        return { threadId: thread.id, harnessId: thread.provider };
      }
      if (!chosen?.provider || !chosen.modelId) return null;
      return {
        harnessId: chosen.provider,
        model: chosen.modelId,
        cwd: (props.newThread ?? thread)?.cwd || ".",
      };
    },
  });

  const prompts = (): readonly PromptRequest[] =>
    props.newThread || isCreating() ? [] : (props.thread?.pendingPermissions ?? []);
  const answersPrompt = () => prompts().length > 0;
  const promptPending = createMemo(answersPrompt);
  const canQueue = createMemo(() => isRunning() && !answersPrompt());
  const hasAttachments = createMemo(
    () =>
      drafts.images().length > 0 ||
      drafts.imageAttachments().length > 0 ||
      drafts.fileAttachments().length > 0 ||
      drafts.uploads().length > 0 ||
      Boolean(props.newThread?.systemPrompt),
  );
  const predictionReply = createMemo<LatestReply | null>(() => {
    if (
      !arePromptPredictionsEnabled() ||
      isDraftMode() ||
      inputLocked() ||
      isRunning() ||
      isSending() ||
      answersPrompt() ||
      hasAttachments() ||
      !props.thread ||
      Boolean(props.thread.archivedAt) ||
      (props.thread.status !== "idle" && props.thread.status !== "closed")
    ) {
      return null;
    }
    const id = threadId();
    const reply = props.latestReply;
    return id && reply && reply.threadId === id ? reply : null;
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
  createEffect(() => props.onDictatingChange(dictation.active()));
  createEffect(() => props.onFocusChange(inputFocused() && !isCreating()));

  createEffect(on([threadId, isDraftMode, draftFocusKey], () => setOpenMenu(null)));
  createEffect(() => {
    if (!held()) return;
    setOpenMenu(null);
    field?.closeSuggestions();
  });
  const blockWhileHeld = {
    capture: true,
    handleEvent: (e: Event) => {
      if (!held()) return;
      e.preventDefault();
      e.stopPropagation();
    },
  };

  const hasComposer = createMemo(() => isDraftMode() || Boolean(threadId()));
  const fileDrop = createFileDrop({
    blocked: () => held() || !hasComposer() || inputLocked() || isCreating() || isModalOpen(),
    onFiles: drafts.addFiles,
  });
  const dropZone = createMemo(() => props.dropZone);
  createEffect(() => {
    const zone = dropZone();
    if (!zone) return;
    onCleanup(fileDrop.bind(zone, window));
  });
  createEffect(on(sessionKey, fileDrop.reset, { defer: true }));
  createEffect(
    on(fileDrop.active, (active) => {
      if (!active) return;
      setOpenMenu(null);
      field?.closeSuggestions();
    }),
  );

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
    onHeightChange: (height) => props.onHeightChange(height),
    onSettle: () => field?.settle(),
  });

  const restoreFailedSend = (e?: MouseEvent) => {
    if (e && isKeyboardActivation(e)) ignoreHeldKey("Enter");
    if (drafts.restoreFailed()) requestAnimationFrame(() => field?.refocus(false));
  };

  const dismissError = () => {
    if (!drafts.dismissError()) settings.dismissOptionsError();
  };

  const bannerMessage = () =>
    drafts.error() ||
    (drafts.failedSend() ? "Previous message failed to send." : settings.optionsError());
  const draftIssue = createMemo(() => (bannerMessage() ? null : (props.newThread?.issue ?? null)));
  const resolveIssue = (e?: MouseEvent) => {
    const issue = draftIssue();
    if (issue?.field === "harness") setOpenMenu("model");
    else if (issue) props.newThread?.onChooseLocation(Boolean(e && isKeyboardActivation(e)));
  };

  const submit = async (mode: DeliveryMode, byKeyboard = false) => {
    if (held() || dictation.active() || inputLocked()) return;
    const draft = props.newThread;
    if (draft) {
      if (isOffline() || !props.client || drafts.reading()) return;
      if (draft.needsLocation && drafts.hasContent()) draft.onChooseLocation(byKeyboard);
      if (!draft.canSubmit) return;
      haptic("commit");
      const keepFocus = !isCoarsePointer() && Boolean(cardEl?.contains(document.activeElement));
      const sent = draft.onSubmit();
      if (keepFocus) field?.focus();
      await sent;
      return;
    }
    if (isCreating()) return;
    const client = props.client;
    const targetId = threadId();
    if (!client || !targetId || isOffline()) return;
    await delivery.deliver({
      client,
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
    const client = props.client;
    const targetId = threadId();
    if (held()) throw new Error("Switching threads");
    if (!client || !targetId) return;
    drafts.setError(targetId, null);
    props.onEngage(targetId);
    try {
      await client.respondToPermission(targetId, requestId, response);
    } catch (err) {
      drafts.setError(targetId, errorText(err));
      throw err;
    }
  };

  const restoreMessage = (targetId: string, message: SentMessage) => {
    const merged = drafts.restoreMessage(targetId, message);
    if (!merged) return;
    if (threadId() === targetId) {
      requestAnimationFrame(() => field?.refocus(true, merged.selectFrom ?? undefined));
    }
  };

  const transferBar = createMemo<TransferBarView | null>((sending) => {
    const executing = sendState() === "switch";
    if (executing && sending?.executing) return sending;
    const plan = settings.transferPlan();
    const thread = props.thread;
    if (!plan || !thread || isDraftMode() || isCreating()) return null;
    return describeTransferBar({
      plan,
      target: formatTransferTarget(
        plan.target.provider,
        thread.provider,
        props.alternateAccounts,
        props.harnessCatalog,
      ),
      executing,
      running: isRunning() || answersPrompt(),
    });
  }, null);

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
    focusInput: () => field?.focus(),
  });

  untrack(() =>
    props.handleRef?.({
      toggleDictation: dictation.toggle,
      stopThread: drafts.stopThread,
      sendText,
      restoreMessage,
      armLaunchGlide: dock.armLaunchGlide,
      flushHeight: dock.flushHeight,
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
        on:click={blockWhileHeld}
        on:submit={blockWhileHeld}
        on:beforeinput={blockWhileHeld}
        on:paste={blockWhileHeld}
        on:change={blockWhileHeld}
        ref={(el) => {
          dock.setOuterEl(el);
        }}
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
            action={drafts.failedSend() ? "Restore" : undefined}
            onAction={restoreFailedSend}
            onDismiss={dismissError}
          />
          <ErrorBanner
            class={styles.error}
            message={draftIssue()?.message}
            action={draftIssue()?.action ?? "Choose location"}
            onAction={resolveIssue}
          />
          <Show when={!isDraftMode() && !isCreating()}>
            <PromptCard
              threadId={threadId()}
              hostId={props.hostId ?? null}
              readFile={props.client?.readFile ?? null}
              cwd={props.thread?.cwd ?? null}
              threads={props.threads}
              requests={prompts()}
              disabled={isOffline() || !props.client || isSending()}
              onRespond={respondToPrompt}
            />
            <QueueBar
              client={props.client}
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
            <ComposerPopoverContext.Provider value={popoverReturnFocus}>
              <span class={styles.cardGlass} aria-hidden="true" />
              <span ref={(el) => glassSheen(el)} class={styles.cardRim} aria-hidden="true" />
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
                  )}
                  prediction={prediction()}
                  predictionKey={
                    props.latestReply && props.latestReply.threadId === threadId()
                      ? props.latestReply.turnKey
                      : null
                  }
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
                  onFocusChange={setInputFocused}
                >
                  <ComposerAttachments
                    sessionKey={sessionKey()}
                    remote={Boolean(props.hostId)}
                    images={drafts.images()}
                    imageAttachments={drafts.imageAttachments()}
                    fileAttachments={drafts.fileAttachments()}
                    uploads={drafts.uploads()}
                    systemPrompt={props.newThread?.systemPrompt}
                    systemPromptSource={props.newThread?.systemPromptSource}
                    instructions={draftInstructions()}
                    removable={!inputLocked()}
                    onRemoveImage={drafts.dropImage}
                    onRemoveAttachment={drafts.dropAttachment}
                    onCancelUpload={drafts.dropUpload}
                    onClearSystemPrompt={() => props.newThread?.onClearSystemPrompt()}
                  />
                </ComposerInput>

                <div
                  class={styles.controls}
                  on:click={{
                    capture: true,
                    handleEvent: (e: MouseEvent) => {
                      if (!dictation.blocksClick(e)) return;
                      e.preventDefault();
                      e.stopPropagation();
                    },
                  }}
                >
                  <ComposerToolbar
                    toolbarRef={(el) => {
                      toolbarEl = el;
                    }}
                    client={props.client}
                    thread={props.thread}
                    threads={props.threads}
                    threadId={threadId()}
                    harnessCatalog={props.harnessCatalog}
                    alternateAccounts={props.alternateAccounts}
                    profiles={props.profiles}
                    hostLabel={props.hostLabel}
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
                    canSubmitDraft={Boolean(props.newThread?.canSubmit)}
                    draftBlockedReason={props.newThread?.blockedReason}
                    columnWidth={dock.columnWidth()}
                    openMenu={openMenu()}
                    onSetOpenMenu={setOpenMenu}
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
                  <Upload size={16} strokeWidth={1.85} class={styles.dropIcon} />
                  <span>Drop files or images to attach</span>
                </div>
              </Show>
            </ComposerPopoverContext.Provider>
          </form>
        </div>
      </div>
    </Show>
  );
}
