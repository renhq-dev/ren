import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  ErrorBoundary,
  lazy,
  on,
  onCleanup,
  Show,
  Suspense,
  untrack,
  useContext,
} from "solid-js";
import type { RenAgent, RenAgentQueueItem } from "@ren/client";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Clock from "lucide-solid/icons/clock";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Pencil from "lucide-solid/icons/pencil";
import Play from "lucide-solid/icons/play";
import X from "lucide-solid/icons/x";
import {
  catalogDisabledBaseHarnesses,
  type RegisteredAlternateAccount,
} from "../../lib/harnesses/accountRegistry";
import { createArmConfirm } from "../../lib/interaction/confirm";
import {
  findComposerInput,
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
  pickNeighbor,
} from "../../lib/interaction/focusHandoff";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { blockRepeatedEnter, isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { createMenuSelectionBlink } from "../../lib/interaction/menuBlink";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import { glassSheen } from "../../lib/motion/glassSheen";
import { isRemoteHostKey, PrimaryHostContext, hostIdFromKey } from "../../lib/daemon/hostRef";
import { Keyed } from "../../lib/keyed";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { stripMentionIdsForDisplay } from "../../lib/composer/mentions";
import {
  formatTargetDisplayText,
  resolveModelBrand,
  resolveModelIconLabel,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import {
  canRoundTripEdit,
  describeQueueAttachment,
  queuedThreadMessage,
} from "../../lib/composer/queue";
import { createDelayedPending } from "../../lib/pending";
import { placeMenu } from "../../lib/interaction/placement";
import { createQueueDeckMotion } from "../../lib/composer/queueDeckMotion";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { diffQueueItems, resolveQueueDeck, type QueueItemExit } from "../../lib/composer/queueRows";
import { isAbsoluteFsPath } from "../../lib/links";
import { imageZoomLabel, videoPlayLabel } from "../../lib/media/lightboxGallery";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { createSenderModel } from "../../lib/threads/senderLookup";
import { keyQueueAttachments, type ThreadQueue } from "../../lib/composer/threadQueue";
import type { ThreadMessage } from "../../lib/timeline/timeline";
import {
  THREAD_MESSAGE_VERBS,
  threadMessagePreview,
  threadSenderName,
} from "../../lib/timeline/turns";
import { AccountTag } from "../ui/AccountTag";
import { ArmedButton, useArmAnnouncement } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { FileChip } from "../ui/FileChip";
import { HarnessIcon } from "../ui/HarnessIcon";
import { LinkPreview } from "../ui/LinkPreview";
import { attachMenuGlide } from "../ui/menuGlide";
import rows from "../ui/MenuRows.module.css";
import { ModelIcon } from "../ui/ModelIcon";
import { Pill } from "../ui/Pill";
import { Popover, type VirtualAnchor } from "../ui/Popover";
import { ThreadLink } from "../ui/ThreadLink";
import { parseWakeMessageId } from "@ren/protocol/ren/pr-watch";
import styles from "./QueueBar.module.css";

const QueuedPrWake = lazy(() =>
  import("../timeline/PrWatchRows").then((m) => ({ default: m.QueuedPrWake })),
);

export interface QueueBarProps {
  client: RenDaemonClient | null;
  clientEpoch: number;
  threadId: string | null;
  threads: readonly RenAgent[];
  connState: DaemonConnState;
  locked?: boolean;
  queue: Pick<
    ThreadQueue,
    | "items"
    | "animateIn"
    | "intents"
    | "isPending"
    | "actionFor"
    | "sendNow"
    | "editItem"
    | "withdraw"
  >;
  harnessCatalog?: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[];
}

function isDispatching(item: RenAgentQueueItem): boolean {
  return item.state === "dispatching";
}

function queueCue(item: RenAgentQueueItem): string {
  if (isDispatching(item)) return "Sending";
  return item.held ? "Queued, sends after your next message" : "Queued, sends after this turn";
}

function QueuedThreadMessage(props: {
  message: ThreadMessage;
  client: RenDaemonClient | null;
  threads: readonly RenAgent[];
  catalog: readonly HarnessCatalogEntry[];
}) {
  const sender = createMemo(() => {
    const id = props.message.senderId;
    return id ? props.threads.find((thread) => thread.id === id) : undefined;
  });
  const senderModel = createSenderModel(
    () => props.client,
    () => props.message.senderId,
    () => props.threads,
  );
  const name = () => threadSenderName(props.message, sender(), senderModel()?.title);
  const preview = createMemo(() => threadMessagePreview(props.message.text));
  const previewOverflowOnly = createMemo(() =>
    preview() === props.message.text.trim() ? "true" : undefined,
  );
  return (
    <div class={styles.threadMessage} data-context-scope="">
      <span class={styles.threadMessageIcon} aria-hidden="true">
        <Show
          when={senderModel()}
          fallback={<ModelIcon brand="generic" label={name()} size={13} monochrome />}
        >
          {(model) => (
            <ModelIcon
              brand={resolveModelBrand(model().model, model().provider)}
              label={resolveModelIconLabel(props.catalog, model().provider, model().model)}
              size={13}
            />
          )}
        </Show>
      </span>
      <div class={styles.threadMessageContent}>
        <div class={styles.threadMessageHead}>
          <Show
            when={props.message.senderId}
            fallback={
              <span
                class={styles.threadMessageSender}
                data-tooltip={name()}
                data-tooltip-overflow="true"
              >
                {name()}
              </span>
            }
          >
            {(id) => (
              <ThreadLink
                threadId={id()}
                data-host-id=""
                label={name()}
                truncate
                class={styles.threadMessageSenderLink}
              />
            )}
          </Show>
          <span class={styles.threadMessageVerb} data-event={props.message.event}>
            {THREAD_MESSAGE_VERBS[props.message.event]}
          </span>
        </div>
        <Show when={preview()}>
          <span
            class={styles.threadMessagePreview}
            data-tooltip={props.message.text}
            data-tooltip-overflow={previewOverflowOnly()}
          >
            {preview()}
          </span>
        </Show>
      </div>
    </div>
  );
}

interface QueueRowMenuState {
  id: string;
  anchor: VirtualAnchor;
  byKeyboard: boolean;
}

interface PendingCommit {
  enteredIds: Set<string>;
  exited: QueueItemExit<RenAgentQueueItem>[];
  animateEnter: boolean;
  fanOutFromDeck: boolean;
  skip: boolean;
}

export function QueueBar(props: QueueBarProps) {
  const primaryHostId = useContext(PrimaryHostContext);
  let zoneEl: HTMLDivElement | undefined;
  let barEl: HTMLDivElement | undefined;
  let listEl: HTMLDivElement | undefined;
  let ghostLayerEl: HTMLDivElement | undefined;
  let collapseBtnEl: HTMLButtonElement | undefined;
  let deckHitEl: HTMLButtonElement | undefined;

  const [brokenImages, setBrokenImages] = createSignal<Record<string, boolean>>({});
  const [expanded, setExpanded] = createSignal(false);
  const [lockedHeight, setLockedHeight] = createSignal<number | null>(null);
  const [hasGhosts, setHasGhosts] = createSignal(false);
  const locked = createMemo(() => Boolean(props.locked));
  createComputed(() => {
    if (locked()) setExpanded(false);
  });

  const [listNode, setListNode] = createSignal<HTMLDivElement | undefined>(undefined);

  const deckMotion = createQueueDeckMotion({
    reducedMotion: prefersReducedMotion,
    onGhostsChange: (count) => setHasGhosts(count > 0),
    onRest: () => scrollFadeHandle?.refresh(),
  });

  createEffect(
    on(
      [() => props.client, () => props.clientEpoch, () => props.threadId, () => props.connState],
      () => setBrokenImages({}),
    ),
  );

  const isOffline = () => props.connState !== "connected";
  const scope = createMemo(() => `${props.clientEpoch}:${props.threadId ?? ""}`);
  const leadId = createMemo(() => props.queue.items()[0]?.id ?? null);
  const deck = createMemo(() => resolveQueueDeck(props.queue.items(), expanded()));

  const handOffQueueFocus = (targetId: string | null, actionKind: string | null) => {
    const scope = zoneEl;
    queueMicrotask(() => {
      const active = document.activeElement;
      const stillValid =
        active instanceof HTMLElement &&
        active !== document.body &&
        active.isConnected &&
        !active.closest("[inert]");
      if (stillValid) return;
      const targetCard = targetId
        ? listEl?.querySelector<HTMLElement>(
            `[data-flip-key="${CSS.escape(targetId)}"]:not([inert])`,
          )
        : null;
      const matchingAction =
        targetCard && actionKind
          ? targetCard.querySelector<HTMLElement>(`[data-queue-action="${actionKind}"]`)
          : null;
      const firstRowControl = targetCard ? focusablesInScope(targetCard)[0] : null;
      const firstAnyControl = listEl ? focusablesInScope(listEl)[0] : null;
      focusFirstAvailable(
        [matchingAction, firstRowControl, deckHitEl, firstAnyControl, findComposerInput(scope)],
        { reveal: true },
      );
    });
  };

  let prevScope: string | symbol = Symbol();
  let prevItems: readonly RenAgentQueueItem[] = [];
  let hadVisibleItems = false;
  let prevExpanded = false;
  let pendingCommit: PendingCommit | null = null;
  let scrollFadeHandle: ReturnType<typeof attachScrollFade> | undefined;
  let pendingFocusAction: {
    itemId: string;
    actionKind: string | null;
    prevIds: string[];
  } | null = null;
  let deferredMenuHandoff: { targetId: string | null; actionKind: string | null } | null = null;

  const onPendingFocusMove = (e: FocusEvent) => {
    if (!pendingFocusAction) return;
    const next = e.target;
    if (!(next instanceof Node)) return;
    if (zoneEl?.contains(next) || rowMenuEl?.contains(next)) return;
    pendingFocusAction = null;
    document.removeEventListener("focusin", onPendingFocusMove, true);
  };

  const clearPendingFocusAction = () => {
    pendingFocusAction = null;
    document.removeEventListener("focusin", onPendingFocusMove, true);
  };

  const armFocusAction = (itemId: string, actionKind: string | null) => {
    const active = document.activeElement;
    if (!active || (!zoneEl?.contains(active) && !rowMenuEl?.contains(active))) return;
    pendingFocusAction = {
      itemId,
      actionKind,
      prevIds: props.queue.items().map((entry) => entry.id),
    };
    document.addEventListener("focusin", onPendingFocusMove, true);
  };

  createComputed(() => {
    const currentScope = scope();
    const nextItems = props.queue.items();
    const nextExpanded = expanded();
    const animateIn = props.queue.animateIn();

    untrack(() => {
      if (currentScope !== prevScope) {
        prevScope = currentScope;
        prevItems = nextItems;
        hadVisibleItems = nextItems.length > 0;
        prevExpanded = false;
        clearPendingFocusAction();
        deferredMenuHandoff = null;
        props.queue.intents.clear();
        deckMotion.reset();
        setHasGhosts(false);
        setLockedHeight(null);
        if (nextExpanded) setExpanded(false);
        pendingCommit = {
          enteredIds: new Set(),
          exited: [],
          animateEnter: false,
          fanOutFromDeck: false,
          skip: true,
        };
        return;
      }

      const effectiveExpanded = nextItems.length > 1 && nextExpanded;
      if (nextItems === prevItems && effectiveExpanded === prevExpanded) {
        if (nextItems.length <= 1 && nextExpanded) setExpanded(false);
        return;
      }

      const { enteredIds, exited } = diffQueueItems(prevItems, nextItems, props.queue.intents.map);
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const exitedIds = new Set(exited.map((entry) => entry.id));
      const activeCard = activeEl?.closest<HTMLElement>("[data-flip-key]") ?? null;
      const activeCardId = activeCard?.dataset.flipKey ?? null;
      const menuForExited = Boolean(
        rowMenu() && exitedIds.has(rowMenu()!.id) && rowMenuEl?.contains(activeEl),
      );
      const pendingOwned = Boolean(
        pendingFocusAction &&
        exitedIds.has(pendingFocusAction.itemId) &&
        (!activeEl ||
          activeEl === document.body ||
          !activeEl.isConnected ||
          zoneEl?.contains(activeEl) ||
          rowMenuEl?.contains(activeEl)),
      );
      const collapseOwned =
        nextItems.length <= 1 &&
        prevExpanded &&
        Boolean(collapseBtnEl && activeEl === collapseBtnEl);
      if (
        (activeCardId && exitedIds.has(activeCardId)) ||
        menuForExited ||
        pendingOwned ||
        collapseOwned
      ) {
        const saved = pendingOwned ? pendingFocusAction : null;
        if (saved) clearPendingFocusAction();
        const lostId = menuForExited ? rowMenu()!.id : (saved?.itemId ?? activeCardId);
        const prevIds = saved?.prevIds ?? prevItems.map((entry) => entry.id);
        const targetId = lostId
          ? pickNeighbor(prevIds, prevIds.indexOf(lostId))
          : (nextItems[0]?.id ?? null);
        const actionKind = menuForExited
          ? "menu"
          : (saved?.actionKind ??
            activeEl?.closest<HTMLElement>("[data-queue-action]")?.dataset.queueAction ??
            null);
        if (rowMenuBlink.isBlinking() && rowMenu()?.id === lostId) {
          deferredMenuHandoff = { targetId, actionKind };
        } else {
          handOffQueueFocus(targetId, actionKind);
        }
      }
      const reduced = prefersReducedMotion();
      const canAnimate = !reduced && (hadVisibleItems || animateIn);
      const fanOutFromDeck = !prevExpanded && effectiveExpanded && prevItems.length > 1;
      const captured = !reduced && deckMotion.capture(barEl, listEl, prevExpanded);
      if (effectiveExpanded) {
        if (!prevExpanded && zoneEl) {
          const h = zoneEl.getBoundingClientRect().height || zoneEl.offsetHeight;
          setLockedHeight(h > 0 ? h : null);
        }
      } else if (lockedHeight() !== null) {
        setLockedHeight(null);
      }
      const willSpawnGhost =
        captured && exited.some((entry) => deckMotion.hasCapturedCard(entry.id));

      if (willSpawnGhost) setHasGhosts(true);
      if (nextItems.length > 0) hadVisibleItems = true;
      else if (animateIn) hadVisibleItems = false;

      prevItems = nextItems;
      prevExpanded = effectiveExpanded;
      pendingCommit = {
        enteredIds,
        exited,
        animateEnter: canAnimate,
        fanOutFromDeck,
        skip: reduced,
      };
      if (nextItems.length <= 1 && nextExpanded) {
        setExpanded(false);
      }
    });
  });

  createEffect(
    on(
      [scope, () => props.queue.items(), expanded],
      () => {
        const commit = pendingCommit;
        pendingCommit = null;
        if (!commit || commit.skip) {
          if (commit?.skip) deckMotion.reset();
          if (deckMotion.ghostCount() === 0 && untrack(hasGhosts)) setHasGhosts(false);
          return;
        }
        deckMotion.commit({
          zoneEl: barEl,
          listEl,
          ghostLayerEl,
          enteredIds: commit.enteredIds,
          exited: commit.exited,
          animateEnter: commit.animateEnter,
          fanOutFromDeck: commit.fanOutFromDeck,
          ghostClass: styles.ghost,
        });
        if (deckMotion.ghostCount() === 0 && untrack(hasGhosts)) setHasGhosts(false);
        scrollFadeHandle?.refresh();
      },
      { defer: false },
    ),
  );

  createEffect(() => {
    const el = listNode();
    if (!el || !deck().expanded) {
      scrollFadeHandle = undefined;
      return;
    }
    const fade = attachScrollFade(el, { size: SCROLL_FADE_SM });
    scrollFadeHandle = fade;
    onCleanup(() => {
      fade.stop();
      if (scrollFadeHandle === fade) scrollFadeHandle = undefined;
    });
  });

  onCleanup(() => {
    clearPendingFocusAction();
    deferredMenuHandoff = null;
    deckMotion.reset();
    setLockedHeight(null);
  });

  const removal = createArmConfirm({
    targetKey: () => props.threadId,
    onConfirm: (messageId) => {
      const actionKind = rowMenuEl?.contains(document.activeElement) ? "menu" : "remove";
      armFocusAction(messageId, actionKind);
      void props.queue
        .withdraw(messageId)
        .catch(() => {
          if (pendingFocusAction?.itemId !== messageId) return;
          clearPendingFocusAction();
          queueMicrotask(() => {
            if (!isFocusLost(zoneEl)) return;
            const surviving = listEl?.querySelector<HTMLElement>(
              `[data-flip-key="${CSS.escape(messageId)}"]:not([inert]) [data-queue-action="${actionKind}"]`,
            );
            focusFirstAvailable([surviving], { reveal: true });
          });
        })
        .finally(() => {
          if (pendingFocusAction?.itemId === messageId) clearPendingFocusAction();
        });
    },
  });

  const expandDeck = (moveFocus: boolean) => {
    if (!deck().collapsed || locked()) return;
    setExpanded(true);
    if (moveFocus) queueMicrotask(() => collapseBtnEl?.focus());
  };

  const collapseDeck = (returnFocus: boolean) => {
    if (!expanded()) return;
    setExpanded(false);
    if (returnFocus) queueMicrotask(() => deckHitEl?.focus());
  };

  const onZoneKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || !expanded()) return;
    e.preventDefault();
    e.stopPropagation();
    collapseDeck(true);
  };

  const onCardClick = (e: MouseEvent, isInteractiveFront: boolean) => {
    if (!isInteractiveFront) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, [data-zoomable='true']")) return;
    expandDeck(false);
  };

  const mounted = createMemo(() => props.queue.items().length > 0 || hasGhosts());
  const [rowMenu, setRowMenu] = createSignal<QueueRowMenuState | null>(null);
  const rowMenuBlink = createMenuSelectionBlink();
  const moveInRowMenu = createRovingFocus({ items: MENU_ITEMS });
  let rowMenuEl: HTMLDivElement | undefined;
  useArmAnnouncement(
    () => Boolean(rowMenu() && removal.isArmed(rowMenu()!.id)),
    () => "Confirm remove",
  );
  const closeRowMenu = () => {
    const deferred = deferredMenuHandoff;
    deferredMenuHandoff = null;
    rowMenuBlink.clear();
    setRowMenu(null);
    if (deferred) handOffQueueFocus(deferred.targetId, deferred.actionKind);
  };
  const rowMenuItem = createMemo<RenAgentQueueItem | null>((prev) => {
    const id = rowMenu()?.id;
    if (!id) return null;
    const found = props.queue.items().find((entry) => entry.id === id);
    if (found) return found;
    return rowMenuBlink.isBlinking() && prev?.id === id ? prev : null;
  }, null);
  const rowMenuFocus = createMemo(() => (rowMenu()?.byKeyboard ? MENU_ITEM_FIRST : undefined));
  const rowMenuMotion = createMemo<"none" | undefined>((prev) => {
    const cur = rowMenu();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });
  createEffect(() => {
    if (rowMenu() && !rowMenuItem()) setRowMenu(null);
  });

  return (
    <>
      <Show when={mounted()}>
        <div
          ref={(el) => {
            zoneEl = el;
            onCleanup(() => {
              if (zoneEl === el) zoneEl = undefined;
            });
          }}
          class={`${styles.zone} ${props.queue.items().length === 0 ? styles.zoneEmpty : ""}`}
          style={{
            height: deck().expanded && lockedHeight() !== null ? `${lockedHeight()}px` : undefined,
          }}
          data-peek-count={deck().peekCount > 0 ? String(deck().peekCount) : undefined}
          data-expanded={deck().expanded ? "true" : undefined}
          data-locked={locked() ? "true" : undefined}
          onKeyDown={onZoneKeyDown}
        >
          <div
            ref={(el) => {
              barEl = el;
              onCleanup(() => {
                if (barEl === el) barEl = undefined;
              });
            }}
            class={styles.surface}
          >
            <div
              ref={(el) => {
                ghostLayerEl = el;
                onCleanup(() => {
                  if (ghostLayerEl === el) ghostLayerEl = undefined;
                });
              }}
              class={styles.ghostLayer}
              aria-hidden="true"
            />
            <Show when={deck().expanded}>
              <div class={styles.deckBar}>
                <Button
                  ref={(el) => {
                    collapseBtnEl = el;
                    glassSheen(el);
                    onCleanup(() => {
                      if (collapseBtnEl === el) collapseBtnEl = undefined;
                    });
                  }}
                  size="sm"
                  variant="ghost"
                  class={styles.deckToggle}
                  aria-expanded="true"
                  onClick={(e) => collapseDeck(isKeyboardActivation(e))}
                >
                  {`Collapse stack (${deck().total})`}
                </Button>
              </div>
            </Show>
            <div
              ref={(el) => {
                listEl = el;
                setListNode(el);
                const onScroll = () => deckMotion.cancelLive();
                el.addEventListener("scroll", onScroll, { passive: true });
                onCleanup(() => {
                  el.removeEventListener("scroll", onScroll);
                  if (listEl === el) listEl = undefined;
                  setListNode((current) => (current === el ? undefined : current));
                  deckMotion.cancelLive();
                });
              }}
              class={`${styles.list} ${deck().expanded ? styles.listExpanded : ""}`}
            >
              <Keyed each={deck().cards} by={(entry) => entry.item.id}>
                {(entry) => {
                  const item = () => entry().item;
                  const depth = () => entry().depth;
                  const isPeek = () => entry().isPeek;
                  const isFront = () => entry().isFront;
                  const isInteractiveFront = () => deck().collapsed && isFront();
                  const displayText = () => stripMentionIdsForDisplay(item().text, props.threads);
                  const busy = () =>
                    isOffline() ||
                    rowAction() !== null ||
                    isDispatching(item()) ||
                    props.queue.isPending(item().id);
                  const threadMessage = createMemo(() =>
                    queuedThreadMessage(item(), hostIdFromKey(props.threadId), primaryHostId()),
                  );
                  const removeArmed = () => removal.isArmed(item().id);
                  const rowAction = () => props.queue.actionFor(item().id);
                  const removePending = () => rowAction() === "remove";
                  const rowSlow = createDelayedPending(() => rowAction() !== null);
                  const prWake = createMemo(() => parseWakeMessageId(item().id) !== null);
                  const switchTarget = createMemo(() => {
                    const sw = item().providerSwitch;
                    if (!sw) return null;
                    const catalog = props.harnessCatalog ?? [];
                    const accounts = props.alternateAccounts;
                    return resolveTargetDisplay({
                      harnessId: sw.provider,
                      modelId: sw.model,
                      catalog,
                      alternateAccounts: accounts,
                      disabledBaseHarnesses:
                        accounts && props.harnessCatalog
                          ? catalogDisabledBaseHarnesses(catalog, accounts)
                          : undefined,
                    });
                  });
                  const editable = () => !threadMessage() && !prWake() && canRoundTripEdit(item());
                  const canSendNow = () => item().id === leadId() && !isDispatching(item());
                  const hasText = () => item().text.trim().length > 0;
                  const attachments = createMemo(() => keyQueueAttachments(item().attachments));
                  return (
                    <div
                      class={`${styles.card} ${isInteractiveFront() ? styles.cardInteractive : ""}`}
                      data-flip-key={item().id}
                      data-front={deck().collapsed && isFront() ? "true" : undefined}
                      data-peek={isPeek() ? String(depth()) : undefined}
                      aria-hidden={isPeek() ? "true" : undefined}
                      inert={isPeek()}
                      onClick={(e) => onCardClick(e, isInteractiveFront())}
                    >
                      <span class={styles.glass} aria-hidden="true" />
                      <span
                        ref={(el) => glassSheen(el)}
                        class={styles.cardRim}
                        aria-hidden="true"
                      />
                      <Show when={isInteractiveFront() && !locked()}>
                        <button
                          ref={(el) => {
                            deckHitEl = el;
                            onCleanup(() => {
                              if (deckHitEl === el) deckHitEl = undefined;
                            });
                          }}
                          type="button"
                          class={styles.deckHit}
                          aria-expanded="false"
                          aria-label={`Show all ${deck().total} queued messages`}
                          onClick={(e) => {
                            e.stopPropagation();
                            expandDeck(isKeyboardActivation(e));
                          }}
                        />
                      </Show>
                      <div
                        class={`${styles.row} ${threadMessage() ? styles.rowThreadMessage : ""}`}
                      >
                        <Clock
                          size={13}
                          strokeWidth={1.85}
                          class={styles.cueIcon}
                          aria-hidden="true"
                        />
                        <span class={styles.cue}>{queueCue(item())}</span>
                        <div class={styles.content}>
                          <Show when={isInteractiveFront()}>
                            <Pill size="sm" tone="accent" aria-hidden="true">
                              {deck().total}
                            </Pill>
                          </Show>
                          <Show when={threadMessage()}>
                            {(message) => (
                              <QueuedThreadMessage
                                message={message()}
                                client={props.client}
                                threads={props.threads}
                                catalog={props.harnessCatalog ?? []}
                              />
                            )}
                          </Show>
                          <Show when={prWake()}>
                            <ErrorBoundary fallback={null}>
                              <Suspense>
                                <QueuedPrWake
                                  messageId={item().id}
                                  hostId={hostIdFromKey(props.threadId)}
                                />
                              </Suspense>
                            </ErrorBoundary>
                          </Show>
                          <Show when={!threadMessage() && switchTarget()}>
                            {(target) => (
                              <Pill
                                size="sm"
                                tone="neutral"
                                class={styles.switchTag}
                                data-queued-switch=""
                              >
                                <HarnessIcon
                                  brand={target().harnessBrand}
                                  label={target().harnessLabel}
                                  size={12}
                                  class={styles.switchIcon}
                                />
                                <span class={styles.switchLabel}>
                                  {formatTargetDisplayText(
                                    { ...target(), accountTag: null },
                                    { harness: "always" },
                                  )}
                                </span>
                                <AccountTag label={target().accountTag} />
                              </Pill>
                            )}
                          </Show>
                          <Show when={attachments().length > 0}>
                            <div class={styles.attachments} data-lightbox-gallery="true">
                              <Keyed each={attachments()} by={(att) => att.key}>
                                {(att) => {
                                  const meta = createMemo(() =>
                                    describeQueueAttachment(
                                      att().attachment,
                                      isRemoteHostKey(props.threadId),
                                    ),
                                  );
                                  const brokenKey = () => `${item().id}:${att().key}`;
                                  const showThumb = createMemo(
                                    () =>
                                      meta().kind === "image" &&
                                      Boolean(meta().imageSrc) &&
                                      !brokenImages()[brokenKey()],
                                  );
                                  const showVideo = createMemo(
                                    () => meta().kind === "video" && Boolean(meta().videoSrc),
                                  );
                                  const localVideoPath = createMemo(() => {
                                    const raw = att().attachment;
                                    return !isRemoteHostKey(props.threadId) &&
                                      raw.type === "uploaded_file" &&
                                      isAbsoluteFsPath(raw.path)
                                      ? raw.path
                                      : undefined;
                                  });
                                  const thumb = createMemo(() =>
                                    showThumb() ? (
                                      <img
                                        src={meta().imageSrc}
                                        alt={meta().label}
                                        data-zoomable="true"
                                        decoding="async"
                                        onError={() =>
                                          setBrokenImages((prev) => ({
                                            ...prev,
                                            [brokenKey()]: true,
                                          }))
                                        }
                                      />
                                    ) : undefined,
                                  );
                                  const videoThumb = createMemo(() =>
                                    showVideo() ? (
                                      <span class={styles.videoThumb} aria-hidden="true">
                                        <Play
                                          size={9}
                                          fill="currentColor"
                                          strokeWidth={0}
                                          class={styles.videoThumbIcon}
                                        />
                                      </span>
                                    ) : undefined,
                                  );
                                  const tooltipOverflow = createMemo(() =>
                                    meta().title === meta().label ? "true" : undefined,
                                  );
                                  return (
                                    <Show
                                      when={showThumb()}
                                      fallback={
                                        <Show
                                          when={showVideo()}
                                          fallback={
                                            <FileChip
                                              size="sm"
                                              class={styles.attachmentChip}
                                              kind={meta().kind}
                                              label={meta().label}
                                              data-tooltip={meta().title}
                                              data-tooltip-overflow={tooltipOverflow()}
                                            />
                                          }
                                        >
                                          <FileChip
                                            interactive
                                            size="sm"
                                            class={styles.attachmentChip}
                                            kind="video"
                                            label={meta().label}
                                            thumb={videoThumb()}
                                            aria-label={videoPlayLabel(meta().label)}
                                            data-lightbox-video-src={meta().videoSrc}
                                            data-lightbox-video-label={meta().label}
                                            data-lightbox-video-path={localVideoPath()}
                                            data-tooltip={meta().title}
                                            data-tooltip-overflow={tooltipOverflow()}
                                          />
                                        </Show>
                                      }
                                    >
                                      <FileChip
                                        interactive
                                        size="sm"
                                        class={styles.attachmentChip}
                                        kind={meta().kind}
                                        label={meta().label}
                                        thumb={thumb()}
                                        aria-label={imageZoomLabel(meta().label)}
                                        data-zoom-trigger="true"
                                        data-tooltip={meta().title}
                                        data-tooltip-overflow={tooltipOverflow()}
                                      />
                                    </Show>
                                  );
                                }}
                              </Keyed>
                            </div>
                          </Show>
                          <Show when={!threadMessage() && !prWake() && hasText()}>
                            <span
                              class={styles.text}
                              data-tooltip={displayText()}
                              data-tooltip-overflow="true"
                            >
                              {displayText()}
                            </span>
                          </Show>
                        </div>
                        <div class={styles.actions} onClick={(e) => e.stopPropagation()}>
                          <Show when={editable()}>
                            <Button
                              icon
                              size="xs"
                              data-queue-action="edit"
                              class={`${styles.action} ${styles.wideOnly}`}
                              disabled={busy()}
                              pending={rowSlow() && rowAction() === "edit"}
                              onClick={(e) => {
                                e.stopPropagation();
                                void props.queue.editItem(item());
                              }}
                              aria-label="Edit queued message"
                              data-tooltip="Edit"
                            >
                              <Pencil size={13} strokeWidth={1.85} />
                            </Button>
                          </Show>
                          <Show when={canSendNow()}>
                            <Button
                              icon
                              size="xs"
                              data-queue-action="send-now"
                              class={styles.action}
                              disabled={busy()}
                              onKeyDown={(e) => {
                                blockRepeatedEnter(e);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
                                const target = item();
                                armFocusAction(target.id, "send-now");
                                void props.queue
                                  .sendNow(target)
                                  .catch(() => {})
                                  .finally(() => {
                                    if (pendingFocusAction?.itemId === target.id) {
                                      clearPendingFocusAction();
                                    }
                                  });
                              }}
                              aria-label="Send now"
                              data-tooltip="Send now"
                            >
                              <ArrowUp size={14} strokeWidth={1.85} />
                            </Button>
                          </Show>
                          <ArmedButton
                            confirm={removal}
                            armKey={item().id}
                            data-queue-action="remove"
                            icon={<X size={14} strokeWidth={1.85} />}
                            label="Remove"
                            confirmLabel="Confirm remove"
                            aria-label="Remove from queue"
                            disabled={busy() && !removePending()}
                            aria-disabled={removePending() ? "true" : undefined}
                            acting={removePending()}
                            pending={rowSlow() && removePending()}
                            class={`${styles.removeBtn} ${removeArmed() || removePending() ? "" : styles.action} ${editable() ? styles.wideOnly : ""}`}
                          />
                          <Show when={editable()}>
                            <Button
                              icon
                              size="xs"
                              data-queue-action="menu"
                              class={`${styles.action} ${styles.narrowOnly}`}
                              disabled={busy()}
                              pending={rowSlow() && rowAction() !== "sendNow"}
                              aria-haspopup="menu"
                              aria-expanded={rowMenu()?.id === item().id}
                              aria-label="Queued message actions"
                              data-tooltip="Message actions"
                              onClick={(e) => {
                                e.stopPropagation();
                                const id = item().id;
                                const trigger = e.currentTarget;
                                let lastRect = trigger.getBoundingClientRect();
                                const next: QueueRowMenuState = {
                                  id,
                                  anchor: {
                                    element: trigger,
                                    rect: () => {
                                      if (trigger.isConnected) {
                                        lastRect = trigger.getBoundingClientRect();
                                      }
                                      return lastRect;
                                    },
                                  },
                                  byKeyboard: isKeyboardActivation(e),
                                };
                                if (rowMenuBlink.isBlinking()) {
                                  rowMenuBlink.clear();
                                  setRowMenu(next);
                                  return;
                                }
                                setRowMenu((cur) => (cur?.id === id ? null : next));
                              }}
                            >
                              <Ellipsis size={14} strokeWidth={1.85} />
                            </Button>
                          </Show>
                        </div>
                      </div>
                    </div>
                  );
                }}
              </Keyed>
            </div>
          </div>
          <LinkPreview root={() => barEl} />
        </div>
      </Show>
      <Popover
        when={rowMenuItem()}
        anchor={() => rowMenu()?.anchor}
        place={placeMenu}
        portal
        motion={rowMenuMotion()}
        byKeyboard={Boolean(rowMenu()?.byKeyboard)}
        instantOpen
        initialFocus={rowMenuFocus()}
        onClose={closeRowMenu}
        class={styles.menu}
        data-blinking={rowMenuBlink.isBlinking() ? "true" : undefined}
        role="menu"
        aria-label="Queued message actions"
        onKeyDown={moveInRowMenu}
      >
        {(target) => {
          const confirming = () =>
            removal.isArmed(target().id) || rowMenuBlink.blinkingKey() === "remove";
          return (
            <div
              ref={(el) => {
                rowMenuEl = el;
                attachMenuGlide(el);
                attachRovingTabIndex(el, { items: MENU_ITEMS });
              }}
              class={rows.scroll}
            >
              <button
                type="button"
                role="menuitem"
                class={rows.row}
                onClick={() => {
                  const chosen = target();
                  closeRowMenu();
                  void props.queue.editItem(chosen);
                }}
              >
                <span class={rows.rowLeft}>
                  <Pencil size={15} strokeWidth={1.85} class={rows.rowIcon} aria-hidden="true" />
                  <span class={rows.rowLabel}>Edit</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-arm={target().id}
                data-selected-blink={rowMenuBlink.blinkingKey() === "remove" ? "true" : undefined}
                class={`${rows.row} ${confirming() ? rows.rowDanger : ""}`}
                onKeyDown={(e) => {
                  blockRepeatedEnter(e);
                }}
                onClick={(e) => {
                  if (rowMenuBlink.isBlinking()) return;
                  const id = target().id;
                  if (removal.isArmed(id)) {
                    if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
                    rowMenuBlink.trigger(
                      "remove",
                      () => removal.press(id),
                      closeRowMenu,
                      rowMenuEl,
                    );
                    return;
                  }
                  removal.press(id);
                }}
                onBlur={removal.blur}
              >
                <span class={rows.rowLeft}>
                  <X
                    size={15}
                    strokeWidth={1.85}
                    class={confirming() ? undefined : rows.rowIcon}
                    aria-hidden="true"
                  />
                  <span class={rows.rowLabel}>{confirming() ? "Confirm remove" : "Remove"}</span>
                </span>
              </button>
            </div>
          );
        }}
      </Popover>
    </>
  );
}
