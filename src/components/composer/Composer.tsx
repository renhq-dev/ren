import { HostRuntimeContext } from "../../lib/hostRuntime";
import { describeWakePill, resolveWakeTargets } from "../../lib/threads/subscriptions";
import { WAKE_PILL_RESERVE } from "./WakePill";
import type { ComposerHandle } from "../../lib/shell/stageControls";
import { createMemo, lazy, onSettled, Show, untrack, useContext } from "solid-js";
import type { Thread, Location } from "../../lib/daemon/domain";
import Upload from "@lucide/solid/icons/upload";
import type { Box } from "../../lib/interaction/placement";
import type { ReadSentPrompts } from "../../lib/composer/promptRecall";
import { t } from "../../lib/i18n/runtime";
import { draftInstructionsChip } from "../../lib/settings/instructions";
import { useInstructions } from "../../lib/settings/instructionsStore";
import type { NewThreadStore } from "../../lib/threads/newThreadStore";
import { createThreadStop } from "../../lib/threads/threadActions";
import {
  createComposerController,
  type ComposerControllerProps,
} from "../../lib/composer/composerController";
import { predictionFor, type LatestReply } from "../../lib/settings/promptPredictions";
import {
  arePromptPredictionsEnabled,
  type PromptPredictionsStore,
} from "../../lib/settings/promptPredictionsStore";
import { composerPlaceholder } from "../../lib/composer/prompts";
import { ErrorBanner } from "../ui/Notice";
import { ComposerAttachments } from "./ComposerAttachments";
import { ComposerInput } from "./ComposerInput";
import { ComposerToolbar } from "./ComposerToolbar";
import { ComposerTransferBar } from "./ComposerTransferBar";
import { createComposerDictation } from "./composerDictation";
import { ComposerPopoverContext } from "./Picker";
import { LazyBoundary } from "../shared/LazyBoundary";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { observeSize } from "../../lib/motion/observeSize";
import { ownedRef } from "../../lib/ownedRef";
import styles from "./Composer.module.css";

const PromptCard = lazy(() => import("./PromptCard").then((m) => ({ default: m.PromptCard })));
const QueueBar = lazy(() => import("./QueueBar").then((m) => ({ default: m.QueueBar })));

export type { ComposerHandle };

export interface ComposerProps extends ComposerControllerProps {
  newThread: ReturnType<NewThreadStore["composerDraft"]>;
  threads: readonly Thread[];
  locations: readonly Location[];
  unreadThreadIds: ReadonlySet<string>;
  workingThreadIds: ReadonlySet<string>;
  waitingThreadIds?: ReadonlySet<string>;
  promptPredictions?: PromptPredictionsStore | undefined;
  latestReply?: LatestReply | null | undefined;
  handleRef?: ((handle: ComposerHandle | null) => void) | undefined;
  readSentPrompts: ReadSentPrompts;
}

export function composerAnchorRect(card: HTMLElement | undefined): Box {
  if (!card) return { left: 0, top: 0, width: 0, height: 0 };
  const rect = card.getBoundingClientRect();
  let top = rect.top;
  for (let el = card.previousElementSibling; el; el = el.previousElementSibling) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.hasAttribute("data-queue-empty")) continue;
    const outer = el.getBoundingClientRect();
    if (outer.height > 0 && outer.width > 0) {
      top = Math.min(top, outer.top);
    }
    const surface = el.querySelector<HTMLElement>("[data-queue-surface]");
    if (surface) {
      const surfaceBox = surface.getBoundingClientRect();
      if (surfaceBox.height > 0 && surfaceBox.width > 0) {
        top = Math.min(top, surfaceBox.top);
      }
    }
  }
  return {
    left: rect.left,
    top,
    width: rect.width,
    height: rect.bottom - top,
  };
}

export function observeComposerAnchor(
  card: HTMLElement | undefined,
  schedule: () => void,
): () => void {
  const column = card?.parentElement;
  if (!card || !column) return () => {};
  const resizes = observeSize([], schedule, { immediate: false });
  const observed = new Set<Element>();
  const siblingMutators = new Map<HTMLElement, MutationObserver>();

  const sync = () => {
    const next = new Set<Element>([column, card]);
    const siblings = new Set<HTMLElement>();
    for (let el = card.previousElementSibling; el; el = el.previousElementSibling) {
      if (!(el instanceof HTMLElement)) continue;
      siblings.add(el);
      next.add(el);
      const surface = el.querySelector<HTMLElement>("[data-queue-surface]");
      if (surface) next.add(surface);
    }
    for (const el of observed) {
      if (!next.has(el)) {
        resizes.unobserve(el);
        observed.delete(el);
      }
    }
    for (const el of next) {
      if (!observed.has(el)) {
        resizes.observe(el);
        observed.add(el);
      }
    }
    for (const [el, observer] of siblingMutators) {
      if (!siblings.has(el)) {
        observer.disconnect();
        siblingMutators.delete(el);
      }
    }
    for (const el of siblings) {
      if (!siblingMutators.has(el)) {
        const observer = new MutationObserver(() => {
          sync();
          schedule();
        });
        observer.observe(el, {
          childList: true,
          attributes: true,
          attributeFilter: ["data-queue-empty", "data-expanded", "data-peek-count"],
        });
        siblingMutators.set(el, observer);
      }
    }
  };

  sync();
  const columnMutations = new MutationObserver(() => {
    sync();
    schedule();
  });
  columnMutations.observe(column, { childList: true });
  return () => {
    columnMutations.disconnect();
    for (const observer of siblingMutators.values()) observer.disconnect();
    siblingMutators.clear();
    resizes();
  };
}

export function Composer(props: ComposerProps) {
  const { primaryHostId, hostLabel: hostLabelFor } = useContext(HostRuntimeContext);
  const threadId = createMemo(() => (props.newThread ? null : (props.thread?.id ?? null)));
  const wakeTargets = createMemo(() => {
    const id = threadId();
    return id ? resolveWakeTargets(id, props.threads, primaryHostId()) : [];
  });
  const wakePill = createMemo(() => describeWakePill(wakeTargets(), threadId(), hostLabelFor));

  const ctrl = createComposerController(
    props,
    (dictationInput) =>
      createComposerDictation(dictationInput, () =>
        import("./DictationBar").then((m) => m.DictationBar),
      ),
    () => (wakePill() ? WAKE_PILL_RESERVE : 0),
  );
  const { dictation } = ctrl;
  const stopping = createThreadStop(ctrl.client, ctrl.drafts.setError);
  const newThread = createMemo(() => props.newThread);
  const instructions = useInstructions();
  const draftInstructions = createMemo(() => {
    const draft = newThread();
    if (!draft || props.hostId || !instructions) return null;
    const chip = draftInstructionsChip(
      instructions.file(),
      draft.harnessId,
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

  const predictionReply = createMemo<LatestReply | null>(() => {
    const current = ctrl.thread();
    if (
      !arePromptPredictionsEnabled() ||
      ctrl.isDraftMode() ||
      ctrl.inputLocked() ||
      ctrl.isRunning() ||
      ctrl.isSending() ||
      ctrl.promptPending() ||
      ctrl.hasAttachments() ||
      !current ||
      Boolean(current.archivedAt) ||
      (current.status !== "idle" && current.status !== "closed")
    ) {
      return null;
    }
    const id = ctrl.threadId();
    const reply = props.latestReply;
    return id && reply?.threadId === id ? reply : null;
  });
  const prediction = createMemo<string | null>(() => {
    if (dictation.busy()) return null;
    const reply = predictionReply();
    return predictionFor(reply, props.promptPredictions?.forThread(reply?.threadId ?? null));
  });

  const predictionKey = createMemo(() => {
    const reply = props.latestReply;
    return reply && reply.threadId === ctrl.threadId() ? reply.turnKey : null;
  });
  const promptCardMounted = createMemo<boolean>(
    (mounted = false) => mounted || ctrl.prompts().length > 0,
  );
  const queueBarMounted = createMemo<boolean>(
    (mounted = false) => mounted || ctrl.queue.items().length > 0,
  );
  onSettled(() => {
    props.handleRef?.({
      toggleDictation: dictation.toggle,
      stopThread: stopping.stopThread,
      ...ctrl.handle,
    });
    return () => props.handleRef?.(null);
  });

  return (
    <Show when={ctrl.hasComposer()}>
      <div
        class={styles.outer}
        data-host-id={props.hostId ?? ""}
        data-prompt-pending={ctrl.promptPending() ? "true" : undefined}
        data-lifted={ctrl.dock.isLifted() || ctrl.dock.gliding() ? "true" : undefined}
        data-anchored={ctrl.dock.anchoredTop() !== null ? "top" : undefined}
        ref={ownedRef((el) => {
          ctrl.dock.setOuterEl(el);
          for (const type of ctrl.heldBlockedEvents)
            el.addEventListener(type, ctrl.blockWhileHeld, true);
          return () => {
            for (const type of ctrl.heldBlockedEvents) {
              el.removeEventListener(type, ctrl.blockWhileHeld, true);
            }
          };
        })}
      >
        <div
          class={styles.column}
          style={{
            transform: ctrl.dock.columnTransform(),
          }}
          ref={(el) => {
            ctrl.dock.setColumnEl(el);
          }}
        >
          <ErrorBanner
            ref={(el) => {
              ctrl.refs.errorBanner = el;
            }}
            class={styles.error}
            message={ctrl.bannerMessage()}
            action={ctrl.restoreAction()}
            onAction={ctrl.restoreFailedSend}
            onDismiss={ctrl.dismissError}
          />
          <ErrorBanner
            class={styles.error}
            message={ctrl.draftIssue()?.message}
            action={ctrl.draftIssue()?.action ?? t("composer.actions.chooseLocation")}
            onAction={ctrl.resolveIssue}
          />
          <Show when={!ctrl.isDraftMode() && !ctrl.isCreating()}>
            <Show when={promptCardMounted()}>
              <LazyBoundary inline title={t("startup.somethingWentWrong")}>
                <PromptCard
                  threadId={ctrl.threadId()}
                  hostId={props.hostId ?? null}
                  readFile={ctrl.client()?.readFile ?? null}
                  cwd={ctrl.thread()?.cwd ?? null}
                  threads={props.threads}
                  requests={ctrl.prompts()}
                  disabled={ctrl.promptDisabled()}
                  onRespond={ctrl.respondToPrompt}
                />
              </LazyBoundary>
            </Show>
            <Show when={queueBarMounted()}>
              <LazyBoundary inline title={t("startup.somethingWentWrong")}>
                <QueueBar
                  client={ctrl.client()}
                  clientEpoch={props.clientEpoch}
                  threadId={ctrl.threadId()}
                  threads={props.threads}
                  connState={props.connState}
                  locked={ctrl.promptPending()}
                  queue={ctrl.queue}
                  harnessCatalog={props.harnessCatalog}
                  alternateAccounts={props.alternateAccounts}
                />
              </LazyBoundary>
            </Show>
          </Show>
          <form
            ref={(el) => {
              ctrl.refs.card = el;
            }}
            class={`${styles.card} ${ctrl.inputLocked() || dictation.busy() ? styles.cardDisabled : ""} ${
              ctrl.fileDrop.active() ? styles.cardDropActive : ""
            }`}
            data-dictation={dictation.active() ? dictation.phase() : undefined}
            data-gesture-ignore="true"
            onPointerDown={ctrl.cardHandlers.onPointerDown}
            onMouseDown={ctrl.cardHandlers.onMouseDown}
            onClick={ctrl.cardHandlers.onClick}
            onSubmit={(e) => {
              e.preventDefault();
              void ctrl.submit("send");
            }}
          >
            <ComposerPopoverContext value={ctrl.popoverReturnFocus}>
              <span class={styles.cardGlass} aria-hidden="true" />
              <span ref={glassSheenRef({ spot: true })} class={styles.cardRim} aria-hidden="true" />
              <div
                class={styles.cardContent}
                data-transfer-bar={ctrl.transferBar() ? "true" : undefined}
              >
                <Show when={ctrl.transferBar()}>
                  {(view) => (
                    <ComposerTransferBar
                      view={view()}
                      inert={dictation.busy()}
                      onCancel={ctrl.cancelSwitch}
                      onChoose={ctrl.choosePermissions}
                    />
                  )}
                </Show>
                <ComposerInput
                  ref={(handle) => {
                    ctrl.refs.field = handle;
                  }}
                  text={ctrl.drafts.text()}
                  mentions={ctrl.drafts.mentions()}
                  sessionKey={ctrl.sessionKey()}
                  threadId={ctrl.threadId()}
                  hostId={props.hostId ?? null}
                  draftMode={ctrl.isDraftMode()}
                  focusKey={ctrl.draftFocusKey()}
                  threads={props.threads}
                  locations={props.locations}
                  unreadThreadIds={props.unreadThreadIds}
                  workingThreadIds={props.workingThreadIds}
                  waitingThreadIds={props.waitingThreadIds}
                  skills={ctrl.skills}
                  creating={ctrl.inputLocked()}
                  recording={dictation.active()}
                  held={ctrl.held() || dictation.pending()}
                  canQueue={ctrl.canQueue()}
                  menuOpen={ctrl.isMenuOpen()}
                  placeholder={composerPlaceholder(
                    ctrl.prompts()[0],
                    props.noHarnesses,
                    props.hostOffline ?? null,
                    ctrl.canQueue(),
                  )}
                  prediction={prediction()}
                  predictionKey={predictionKey()}
                  preview={dictation.preview()}
                  transcribing={dictation.transcribing()}
                  listening={dictation.listening()}
                  anchorRect={() => composerAnchorRect(ctrl.refs.card)}
                  observeAnchor={(schedule) => observeComposerAnchor(ctrl.refs.card, schedule)}
                  readSentPrompts={props.readSentPrompts}
                  onCommit={ctrl.drafts.commitText}
                  onFiles={ctrl.drafts.addFiles}
                  onSubmit={(mode) => void ctrl.submit(mode, true)}
                >
                  <ComposerAttachments
                    sessionKey={ctrl.sessionKey()}
                    remote={Boolean(props.hostId)}
                    hideForkTranscript={Boolean(newThread()?.hasForkContext)}
                    images={ctrl.drafts.images()}
                    attachments={ctrl.drafts.attachments()}
                    profileInstructions={newThread()?.instructions}
                    profileInstructionsSource={newThread()?.instructionsSource}
                    instructions={draftInstructions()}
                    removable={!ctrl.inputLocked() && !dictation.busy()}
                    onRemoveImage={ctrl.drafts.dropImage}
                    onRemoveAttachment={ctrl.drafts.dropAttachment}
                    onClearProfileInstructions={() => newThread()?.onClearProfileInstructions()}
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
                      ctrl.refs.toolbar = el;
                    }}
                    client={ctrl.client()}
                    thread={ctrl.thread()}
                    wakePill={wakePill()}
                    threadId={ctrl.threadId()}
                    harnessCatalog={props.harnessCatalog}
                    alternateAccounts={props.alternateAccounts}
                    profiles={props.profiles}
                    drafts={ctrl.drafts}
                    stopping={stopping}
                    settings={ctrl.settings}
                    dictation={dictation}
                    prompts={ctrl.prompts()}
                    isDraftMode={ctrl.isDraftMode()}
                    isCreating={ctrl.isCreating()}
                    isCreatePending={ctrl.isCreatePending()}
                    isHostOffline={ctrl.isHostOffline()}
                    isOffline={ctrl.isOffline()}
                    isRunning={ctrl.isRunning()}
                    isSending={ctrl.isSending()}
                    inputLocked={ctrl.inputLocked()}
                    canActivateDraftSend={ctrl.canActivateDraftSend()}
                    draftBlockedReason={newThread()?.blockedReason}
                    optionsMode={ctrl.optionsMode()}
                    openMenu={ctrl.openMenu()}
                    onSetPickerOpen={ctrl.setPickerOpen}
                    onSubmit={(mode) => void ctrl.submit(mode)}
                  />
                  <Show when={dictation.bar()}>
                    {(bar) => {
                      const Bar = untrack(bar);
                      return (
                        <Bar
                          view={dictation.view()}
                          sessionKey={ctrl.sessionKey()}
                          shouldFocusFinish={dictation.shouldFocusFinish}
                          barRef={(el) => {
                            ctrl.refs.dictationBar = el;
                          }}
                          onDiscard={dictation.discard}
                          onFinish={dictation.toggle}
                        />
                      );
                    }}
                  </Show>
                </div>
              </div>
              <Show when={ctrl.fileDrop.active()}>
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
