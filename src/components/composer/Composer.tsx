import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  Show,
  untrack,
  useContext,
} from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import ArrowUp from "lucide-solid/icons/arrow-up";
import ListPlus from "lucide-solid/icons/list-plus";
import Mic from "lucide-solid/icons/mic";
import Plus from "lucide-solid/icons/plus";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import Square from "lucide-solid/icons/square";
import Upload from "lucide-solid/icons/upload";
import {
  createComposerDelivery,
  createTextSender,
  deliveryPlan,
  type DeliveryMode,
} from "../../lib/composer/composerDelivery";
import {
  createComposerDrafts,
  type NewThreadDraftSource,
  type SentMessage,
} from "../../lib/composer/composerDrafts";
import {
  createComposerSettings,
  type NewThreadSettingsSource,
} from "../../lib/composer/composerSettings";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { dictationAvailable } from "../../lib/voice/hostDictation";
import { errorText } from "../../lib/errorText";
import { createFileDrop } from "../../lib/composer/fileDrop";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { PrimaryHostContext } from "../../lib/daemon/hostRef";
import { draftInstructionsChip } from "../../lib/settings/instructions";
import { useInstructions } from "../../lib/settings/instructionsStore";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { DraftTargetIssue } from "../../lib/threads/newThreadStore";
import type { OptimisticStore } from "../../lib/composer/optimistic";
import { closesOptionsMenu, optionsToolbarMode, toolbarOptions } from "../../lib/harnesses/options";
import { describeWakePill, resolveWakeTargets } from "../../lib/threads/subscriptions";
import { createDelayedPending } from "../../lib/pending";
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
  describeLooserPermissions,
  describeSendButton,
  describeTransferBar,
  formatTransferTarget,
  type TransferBarView,
} from "../../lib/composer/pendingHarnessSwitch";
import { createThreadQueue, type ThreadQueueSource } from "../../lib/composer/threadQueue";
import { isTurnActive } from "../../lib/threads/threadActions";
import { addFlightPart, retargetFlight } from "../../lib/platform/keyboardFlight";
import { isModalOpen } from "../../lib/interaction/overlay";
import { onVisualViewportResize } from "../../lib/platform/viewport";
import { AccountTag } from "../ui/AccountTag";
import { Button } from "../ui/Button";
import { ErrorBanner } from "../ui/States";
import { ComposerAttachments } from "./ComposerAttachments";
import { ComposerInput, type ComposerInputHandle } from "./ComposerInput";
import { ComposerTransferBar } from "./ComposerTransferBar";
import { measureDockHeight } from "./composerSizing";
import {
  glideDistance,
  glidesToDock,
  glideToDock,
  type ComposerStageAnchor,
} from "../../lib/composer/composerStage";
import type { WaapiSpringHandle } from "../../lib/motion/spring";
import { createComposerDictation } from "./composerDictation";
import { ContextMeter } from "./ContextMeter";
import { DictationBar } from "./DictationBar";
import { ModelPicker } from "./ModelPicker";
import { OptionButtons, OptionsPicker } from "./OptionsPicker";
import { PermissionsPicker } from "./PermissionsPicker";
import { ComposerPopoverContext } from "./Picker";
import { PromptCard, type PromptCardProps } from "./PromptCard";
import { QueueBar } from "./QueueBar";
import { ReasoningPicker } from "./ReasoningPicker";
import { glassSheen } from "../../lib/motion/glassSheen";
import { WAKE_PILL_RESERVE, WakePill } from "./WakePill";
import styles from "./Composer.module.css";

type PickerMenuId =
  | "model"
  | "reasoning"
  | "permissions"
  | "options"
  | "context"
  | `option:${string}`;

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
  const primaryHostId = useContext(PrimaryHostContext);
  const [openMenu, setOpenMenu] = createSignal<PickerMenuId | null>(null);
  const [inputFocused, setInputFocused] = createSignal(false);
  const [outerEl, setOuterEl] = createSignal<HTMLDivElement | null>(null);
  const [columnEl, setColumnEl] = createSignal<HTMLDivElement | null>(null);
  const [columnWidth, setColumnWidth] = createSignal<number | null>(null);
  let cardEl: HTMLFormElement | undefined;
  let toolbarEl: HTMLDivElement | undefined;
  let dictationBarEl: HTMLElement | undefined;
  let fileInputEl: HTMLInputElement | undefined;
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
    if (untrack(() => drafts.reconcileConfirmed(id, confirmed)) && clearedDraft) {
      requestAnimationFrame(() => field?.resize());
    }
  });

  const createBusy = createMemo(() => isCreatePending() && drafts.hasContent());
  const createSlow = createDelayedPending(createBusy);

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

  const wakeTargets = createMemo(() => {
    const id = threadId();
    return id ? resolveWakeTargets(id, props.threads, primaryHostId()) : [];
  });
  const wakePill = createMemo(() => describeWakePill(wakeTargets()));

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
  const sendPlan = () => deliveryPlan(settings.transferPlan(), prompts());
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

  const contextOpen = createMemo(() => openMenu() === "context");
  const isMenuOpen = createMemo(() => openMenu() !== null);
  const openOptionKey = createMemo(() => {
    const menu = openMenu();
    return menu?.startsWith("option:") ? menu.slice(7) : null;
  });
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

  createEffect(() => {
    const el = outerEl();
    if (!el) return;
    let resizeFrame = 0;
    const cancelResize = () => {
      if (!resizeFrame) return;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = 0;
    };
    const ro = new ResizeObserver((entries) => {
      props.onHeightChange(measureDockHeight(el, entries[0]?.borderBoxSize?.[0]?.blockSize));
    });
    ro.observe(el, { box: "border-box" });
    const sync = () => {
      cancelResize();
      props.onHeightChange(measureDockHeight(el));
      field?.settle();
    };
    const scheduleSync = () => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        sync();
      });
    };
    const offViewport = onVisualViewportResize(scheduleSync);
    const offFlight = addFlightPart({
      el: () => el,
      y: () => columnEl()?.getBoundingClientRect().top ?? null,
      sync,
      settle: sync,
    });
    window.addEventListener("resize", scheduleSync);
    sync();
    onCleanup(() => {
      cancelResize();
      ro.disconnect();
      offViewport();
      offFlight();
      window.removeEventListener("resize", scheduleSync);
    });
  });

  const anchoredTop = createMemo<number | null>(() => {
    const anchor = props.centerAnchor;
    return anchor && anchor.lift > 0 ? Math.round(anchor.top) : null;
  });
  const centerLift = createMemo(() =>
    Math.max(0, Math.round(props.centerAnchor?.lift ?? props.centerLift ?? 0)),
  );
  const isLifted = createMemo(() => centerLift() > 0);
  const columnTransform = createMemo(() => {
    const top = anchoredTop();
    if (top !== null) return `translate3d(0, ${top}px, 0)`;
    const lift = centerLift();
    return lift > 0 ? `translate3d(0, ${-lift}px, 0)` : undefined;
  });
  const [gliding, setGliding] = createSignal(false);
  let glide: WaapiSpringHandle | null = null;
  const endGlide = () => {
    glide?.stop();
    glide = null;
    setGliding(false);
  };
  let launchArmed = false;
  let launchTop: number | null = null;
  let lastLift = 0;
  createEffect(() => {
    const lift = centerLift();
    if (lift > 0) lastLift = lift;
  });
  createEffect(
    on(isLifted, (next, previous) => {
      const launching = launchArmed;
      const fromTop = launchTop;
      launchArmed = false;
      launchTop = null;
      endGlide();
      const el = untrack(columnEl);
      const wasLifted = Boolean(previous);
      const from = wasLifted ? lastLift : 0;
      const to = next ? untrack(centerLift) : 0;
      const glides = Boolean(el) && glidesToDock(from, to, launching);
      if (next !== wasLifted) retargetFlight(glides);
      if (!el || !glides) return;
      const rect = el.getBoundingClientRect();
      const dockedTop = rect.height > 0 ? rect.top : null;
      const distance = glideDistance(fromTop, dockedTop, from);
      if (distance <= 0) return;
      setGliding(true);
      glide = glideToDock(el, distance, {
        reducedMotion: prefersReducedMotion,
        onRest: () => {
          glide = null;
          setGliding(false);
        },
      });
    }),
  );
  onCleanup(endGlide);

  const flushHeight = () => {
    const el = outerEl();
    if (!el || !el.isConnected) return;
    props.onHeightChange(measureDockHeight(el));
    field?.settle();
  };

  createEffect(
    on(
      sessionKey,
      () => {
        const expected = sessionKey();
        queueMicrotask(() => {
          if (untrack(sessionKey) !== expected) return;
          flushHeight();
        });
      },
      { defer: true },
    ),
  );

  createEffect(() => {
    const el = columnEl();
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setColumnWidth(entries[0]?.contentBoxSize?.[0]?.inlineSize ?? el.clientWidth);
    });
    ro.observe(el);
    onCleanup(() => ro.disconnect());
  });

  const optionsMode = createMemo(() =>
    optionsToolbarMode(
      settings.harnessOptions().length,
      columnWidth(),
      wakePill() ? WAKE_PILL_RESERVE : 0,
    ),
  );

  createEffect(
    on(
      optionsMode,
      (mode, previous) => {
        if (closesOptionsMenu(openMenu(), previous ?? null, mode)) setOpenMenu(null);
      },
      { defer: true },
    ),
  );

  const restoreFailedSend = () => {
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

  const stopping = createMemo(() => {
    const id = threadId();
    return Boolean(id && drafts.isStopping(id));
  });
  const stopSlow = createDelayedPending(stopping);
  const stopThread = () => {
    const id = threadId();
    if (!id) return;
    haptic("confirm");
    void drafts.stopThread(id);
  };

  const sendButton = createMemo(() =>
    describeSendButton({
      draft: isDraftMode(),
      running: isRunning(),
      plan: sendPlan(),
      blocked: props.newThread?.blockedReason,
    }),
  );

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

  const onCardPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || dictation.active() || openMenu() === null) return;
    const target = e.target as HTMLElement | null;
    if (!target || target.closest("[data-picker-popover]")) return;
    if (target.closest('[aria-expanded="true"]')) return;
    if (returnFocusToInput) field?.focus();
  };

  const onCardMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || dictation.active() || isCoarsePointer()) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        'textarea, select, [contenteditable], input:not([type="checkbox"], [type="radio"])',
      )
    ) {
      return;
    }
    const active = document.activeElement;
    const textarea = field?.element();
    const inTextarea = Boolean(textarea && active === textarea);
    const inPopover = Boolean(active?.closest("[data-picker-popover]"));
    if (!inTextarea && !inPopover) return;
    if (target.closest("[data-picker-popover], [data-suggestion-popover]")) {
      if (!inPopover) return;
      const tab = target.closest<HTMLElement>('[role="tab"], [role="radio"]');
      if (tab) {
        if (!tab.matches(':disabled, [aria-disabled="true"]')) {
          e.preventDefault();
          tab.focus({ preventScroll: true });
        }
        return;
      }
      const inScrollbar =
        (target.scrollHeight > target.clientHeight && e.offsetX >= target.clientWidth) ||
        (target.scrollWidth > target.clientWidth && e.offsetY >= target.clientHeight);
      if (!inScrollbar) e.preventDefault();
      return;
    }
    e.preventDefault();
  };

  const onCardClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (!target || dictation.active()) return;
    if (
      target.closest(
        "button, a, input, textarea, [data-picker-popover], [data-suggestion-popover], [data-zoomable='true']",
      )
    ) {
      return;
    }
    field?.focus();
  };

  untrack(() =>
    props.handleRef?.({
      toggleDictation: dictation.toggle,
      stopThread: drafts.stopThread,
      sendText,
      restoreMessage,
      armLaunchGlide: () => {
        launchArmed = true;
        const rect = untrack(columnEl)?.getBoundingClientRect();
        launchTop = rect && rect.height > 0 ? rect.top : null;
      },
      flushHeight,
    }),
  );
  onCleanup(() => props.handleRef?.(null));

  return (
    <Show when={hasComposer()}>
      <div
        class={styles.outer}
        data-host-id={props.hostId ?? ""}
        data-prompt-pending={promptPending() ? "true" : undefined}
        data-lifted={isLifted() || gliding() ? "true" : undefined}
        data-anchored={anchoredTop() !== null ? "top" : undefined}
        on:click={blockWhileHeld}
        on:submit={blockWhileHeld}
        on:beforeinput={blockWhileHeld}
        on:paste={blockWhileHeld}
        on:change={blockWhileHeld}
        ref={(el) => {
          setOuterEl(el);
        }}
      >
        <div
          class={styles.column}
          style={{
            transform: columnTransform(),
          }}
          ref={(el) => {
            setColumnEl(el);
          }}
        >
          <ErrorBanner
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
            onPointerDown={onCardPointerDown}
            onMouseDown={onCardMouseDown}
            onClick={onCardClick}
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
                  <div
                    ref={(el) => {
                      toolbarEl = el;
                    }}
                    class={styles.toolbar}
                    inert={dictation.active()}
                  >
                    <div class={styles.leftActions}>
                      <input
                        ref={(el) => {
                          fileInputEl = el;
                        }}
                        type="file"
                        name="attachments"
                        multiple
                        class={styles.hiddenInput}
                        onChange={(e) => {
                          const files = e.currentTarget.files;
                          if (files && files.length > 0 && !inputLocked()) drafts.addFiles(files);
                          e.currentTarget.value = "";
                        }}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="lg"
                        icon
                        class={styles.attachBtn}
                        disabled={inputLocked()}
                        onClick={() => {
                          if (!isCreating()) fileInputEl?.click();
                        }}
                        aria-label="Attach files"
                        data-tooltip="Attach files"
                      >
                        <Plus size={18} strokeWidth={2} />
                      </Button>
                      <ModelPicker
                        harness={settings.effectiveHarness()}
                        currentHarness={isDraftMode() ? null : (props.thread?.provider ?? null)}
                        harnesses={props.harnessCatalog}
                        alternateAccounts={props.alternateAccounts}
                        profiles={props.profiles}
                        matchedProfileId={settings.matchedProfileId()}
                        pending={Boolean(settings.pendingHarnessSwitch())}
                        applying={settings.applyingModel()}
                        entry={settings.effectiveEntry()}
                        activeModel={settings.activeModel()}
                        value={settings.selection().modelId}
                        onSelectModel={settings.pickModel}
                        onSelectProfile={settings.pickProfile}
                        disabled={isHostOffline()}
                        open={openMenu() === "model"}
                        onOpenChange={(v) => setPickerOpen("model", v)}
                      />
                      <ReasoningPicker
                        activeModel={settings.activeModel()}
                        value={settings.reasoningId()}
                        applying={settings.applyingReasoning()}
                        onChange={settings.pickReasoning}
                        disabled={isHostOffline()}
                        open={openMenu() === "reasoning"}
                        onOpenChange={(v) => setPickerOpen("reasoning", v)}
                      />
                      <PermissionsPicker
                        permissions={settings.permissions()}
                        value={settings.selection().permissionId}
                        unresolved={settings.unresolvedPermissions()}
                        applying={settings.applyingPermissions()}
                        currentPermissionId={settings.currentPermissionId()}
                        note={describeLooserPermissions(settings.pendingHarnessSwitch())}
                        onChange={settings.pickPermissions}
                        disabled={isHostOffline()}
                        open={openMenu() === "permissions"}
                        onOpenChange={(v) => setPickerOpen("permissions", v)}
                      />
                      <Show
                        when={
                          optionsMode() === "toolbar" && toolbarOptions(settings.harnessOptions())
                        }
                      >
                        {(options) => (
                          <OptionButtons
                            options={options()}
                            values={settings.optionValues()}
                            defaults={settings.optionDefaults()}
                            onChange={settings.pickOptions}
                            pending={settings.optionsPending()}
                            applying={settings.applyingOptions()}
                            disabled={isHostOffline()}
                            openKey={openOptionKey()}
                            onOpenChange={(key, v) => setPickerOpen(`option:${key}`, v)}
                          />
                        )}
                      </Show>
                      <Show when={optionsMode() === "overflow"}>
                        <OptionsPicker
                          options={settings.harnessOptions()}
                          values={settings.optionValues()}
                          defaults={settings.optionDefaults()}
                          onChange={settings.pickOptions}
                          pending={settings.optionsPending()}
                          applying={settings.applyingOptions()}
                          disabled={isHostOffline()}
                          open={openMenu() === "options"}
                          onOpenChange={(v) => setPickerOpen("options", v)}
                        />
                      </Show>
                      <Show when={optionsMode() === null && settings.optionsReserving()}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="md"
                          icon
                          class={styles.optionsSlot}
                          disabled
                          aria-busy="true"
                          aria-label="Loading options"
                          data-tooltip="Loading options"
                        >
                          <SlidersHorizontal size={16} strokeWidth={1.85} />
                        </Button>
                      </Show>
                    </div>

                    <div class={styles.actions}>
                      <Show when={props.hostLabel}>
                        {(host) => <AccountTag label={host()} class={styles.hostTag} />}
                      </Show>
                      <Show when={wakePill()}>
                        {(pill) => <WakePill class={styles.wakePill} pill={pill()} />}
                      </Show>
                      <Show when={threadId()} keyed>
                        {(_id) => (
                          <ContextMeter
                            class={styles.contextMeter}
                            lastUsage={props.thread?.lastUsage}
                            open={contextOpen()}
                            onOpenChange={(v) => setPickerOpen("context", v)}
                          />
                        )}
                      </Show>
                      <Show when={dictationAvailable()}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="lg"
                          icon
                          class={styles.micBtn}
                          disabled={!dictation.ready()}
                          onClick={(e) => dictation.toggle(isKeyboardActivation(e))}
                          aria-label="Dictate"
                          data-tooltip="Dictate"
                        >
                          <Mic size={17} strokeWidth={2} />
                        </Button>
                      </Show>

                      <Show
                        when={
                          isRunning() &&
                          drafts.hasContent() &&
                          !settings.pendingHarnessSwitch() &&
                          !answersPrompt()
                        }
                      >
                        <Button
                          type="button"
                          variant="secondary"
                          size="lg"
                          icon
                          class={styles.queueBtn}
                          disabled={
                            dictation.active() ||
                            isSending() ||
                            drafts.reading() ||
                            drafts.uploading() ||
                            isOffline() ||
                            !props.client
                          }
                          onClick={() => void submit("queue")}
                          aria-label="Queue message"
                          data-tooltip="Queue for after current turn"
                        >
                          <ListPlus size={17} strokeWidth={2} />
                        </Button>
                      </Show>

                      <Show
                        when={(isRunning() || isCreatePending()) && !drafts.hasContent()}
                        fallback={
                          <Button
                            type="submit"
                            variant="primary"
                            size="lg"
                            icon
                            disabled={
                              (props.newThread
                                ? !props.newThread.canSubmit
                                : !drafts.hasContent()) ||
                              dictation.active() ||
                              inputLocked() ||
                              isCreating() ||
                              sendPlan()?.issue === "model" ||
                              isSending() ||
                              drafts.reading() ||
                              drafts.uploading() ||
                              isOffline() ||
                              !props.client
                            }
                            pending={createSlow()}
                            aria-busy={createBusy() || undefined}
                            aria-label={sendButton().label}
                            data-tooltip={
                              drafts.uploading()
                                ? "Waiting for uploads"
                                : (sendButton().title ?? sendButton().label)
                            }
                          >
                            <ArrowUp size={18} strokeWidth={2} />
                          </Button>
                        }
                      >
                        <Button
                          type="button"
                          variant="danger"
                          size="lg"
                          icon
                          disabled={isOffline() || !props.client || stopping() || isCreatePending()}
                          pending={stopSlow()}
                          onClick={stopThread}
                          aria-label="Stop thread"
                          data-tooltip={isCreatePending() ? "Starting thread" : "Stop"}
                        >
                          <Square size={14} fill="currentColor" strokeWidth={0} />
                        </Button>
                      </Show>
                    </div>
                  </div>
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
