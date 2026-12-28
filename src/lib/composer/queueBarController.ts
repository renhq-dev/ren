import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
} from "solid-js";
import type { RenAgentQueueItem } from "@ren/client";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { createArmConfirm } from "../interaction/confirm";
import {
  findComposerInput,
  focusablesInScope,
  focusFirstAvailable,
  pickNeighbor,
} from "../interaction/focusHandoff";
import { ignoreHeldKey, isImeKeyEvent, isKeyboardActivation } from "../interaction/inputGuards";
import { createMenuSelectionBlink } from "../interaction/menuBlink";
import { MENU_ITEM_FIRST } from "../interaction/menuKeys";
import { attachScrollFade, SCROLL_FADE_SM } from "../motion/scrollFade";
import { prefersReducedMotion } from "../platform/media";
import {
  catalogDisabledBaseHarnesses,
  type RegisteredAlternateAccount,
} from "../harnesses/accountRegistry";
import { resolveTargetDisplay, type HarnessCatalogEntry } from "../harnesses/models";
import { canRoundTripEdit } from "./queue";
import { createQueueDeckMotion } from "./queueDeckMotion";
import { diffQueueItems, resolveQueueDeck, type QueueItemExit } from "./queueRows";
import type { ThreadQueue } from "./threadQueue";

export function queueSwitchTarget(
  sw: RenAgentQueueItem["providerSwitch"],
  catalog: readonly HarnessCatalogEntry[] | undefined,
  accounts: readonly RegisteredAlternateAccount[] | undefined,
) {
  if (!sw) return null;
  return resolveTargetDisplay({
    harnessId: sw.provider,
    modelId: sw.model,
    catalog: catalog ?? [],
    alternateAccounts: accounts,
    disabledBaseHarnesses:
      accounts && catalog ? catalogDisabledBaseHarnesses(catalog, accounts) : undefined,
  });
}

interface QueueRowMenuAnchor {
  element: HTMLElement;
  rect: () => { left: number; top: number; width: number; height: number };
}

export interface QueueRowMenuState {
  id: string;
  anchor: QueueRowMenuAnchor;
  byKeyboard: boolean;
}

interface PendingCommit {
  enteredIds: Set<string>;
  exited: QueueItemExit<RenAgentQueueItem>[];
  animateEnter: boolean;
  fanOutFromDeck: boolean;
  skip: boolean;
}

export type QueueBarQueue = Pick<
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

interface QueueBarControllerOptions {
  client: () => RoutedRenDaemonClient | null;
  clientEpoch: () => number;
  threadId: () => string | null;
  connState: () => DaemonConnState;
  locked: () => boolean;
  queue: () => QueueBarQueue;
  ghostClass: string;
}

export function createQueueBarController(options: QueueBarControllerOptions) {
  let zoneEl: HTMLDivElement | undefined;
  let barEl: HTMLDivElement | undefined;
  let listEl: HTMLDivElement | undefined;
  let ghostLayerEl: HTMLDivElement | undefined;
  let collapseBtnEl: HTMLButtonElement | undefined;
  let deckHitEl: HTMLButtonElement | undefined;
  let rowMenuEl: HTMLDivElement | undefined;

  const [brokenImages, setBrokenImages] = createSignal<Record<string, boolean>>({});
  const [expanded, setExpanded] = createSignal(false);
  const [lockedHeight, setLockedHeight] = createSignal<number | null>(null);
  const [hasGhosts, setHasGhosts] = createSignal(false);
  const [listNode, setListNode] = createSignal<HTMLDivElement | undefined>(undefined);
  const [rowMenu, setRowMenu] = createSignal<QueueRowMenuState | null>(null);

  const locked = createMemo(() => options.locked());
  createComputed(() => {
    if (locked()) setExpanded(false);
  });

  const deckMotion = createQueueDeckMotion({
    reducedMotion: prefersReducedMotion,
    onGhostsChange: (count) => setHasGhosts(count > 0),
    onRest: () => scrollFadeHandle?.refresh(),
  });

  createEffect(
    on([options.client, options.clientEpoch, options.threadId, options.connState], () =>
      setBrokenImages({}),
    ),
  );

  const isOffline = () => options.connState() !== "connected";
  const scope = createMemo(() => `${options.clientEpoch()}:${options.threadId() ?? ""}`);
  const busy = (item: RenAgentQueueItem) =>
    isOffline() ||
    item.state === "dispatching" ||
    options.queue().actionFor(item.id) !== null ||
    options.queue().isPending(item.id);
  const leadId = createMemo(() => options.queue().items()[0]?.id ?? null);
  const deck = createMemo(() => resolveQueueDeck(options.queue().items(), expanded()));
  const mounted = createMemo(() => options.queue().items().length > 0 || hasGhosts());

  const rowMenuBlink = createMenuSelectionBlink();

  const handOffQueueFocus = (targetId: string | null, actionKind: string | null) => {
    const scopeEl = zoneEl;
    const origin = prevScope;
    queueMicrotask(() => {
      if (prevScope !== origin) return;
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
        [matchingAction, firstRowControl, deckHitEl, firstAnyControl, findComposerInput(scopeEl)],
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
      prevIds: options
        .queue()
        .items()
        .map((entry) => entry.id),
    };
    document.addEventListener("focusin", onPendingFocusMove, true);
  };

  createComputed(() => {
    const currentScope = scope();
    const queue = options.queue();
    const nextItems = queue.items();
    const nextExpanded = expanded();
    const animateIn = queue.animateIn();

    untrack(() => {
      if (currentScope !== prevScope) {
        prevScope = currentScope;
        prevItems = nextItems;
        hadVisibleItems = nextItems.length > 0;
        prevExpanded = false;
        clearPendingFocusAction();
        deferredMenuHandoff = null;
        rowMenuBlink.clear();
        setRowMenu(null);
        queue.intents.clear();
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

      const { enteredIds, exited } = diffQueueItems(prevItems, nextItems, queue.intents.map);
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const exitedIds = new Set(exited.map((entry) => entry.id));
      const activeCard = activeEl?.closest<HTMLElement>("[data-flip-key]") ?? null;
      const activeCardId = activeCard?.dataset.flipKey ?? null;
      const openRowMenu = rowMenu();
      const menuForExited = Boolean(
        openRowMenu && exitedIds.has(openRowMenu.id) && rowMenuEl?.contains(activeEl),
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
        const lostId =
          menuForExited && openRowMenu ? openRowMenu.id : (saved?.itemId ?? activeCardId);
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
      [scope, () => options.queue().items(), expanded],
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
          ghostClass: options.ghostClass,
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
    prevScope = Symbol();
    clearPendingFocusAction();
    deferredMenuHandoff = null;
    deckMotion.reset();
    setLockedHeight(null);
  });

  const removal = createArmConfirm({
    targetKey: scope,
    onConfirm: (messageId) => {
      const actionKind = rowMenuEl?.contains(document.activeElement) ? "menu" : "remove";
      armFocusAction(messageId, actionKind);
      void options
        .queue()
        .withdraw(messageId)
        .catch(() => {})
        .finally(() => {
          if (pendingFocusAction?.itemId === messageId) clearPendingFocusAction();
        });
    },
  });

  const expandDeck = (moveFocus: boolean) => {
    if (!deck().collapsed || locked()) return;
    if (moveFocus) ignoreHeldKey("Enter");
    setExpanded(true);
    if (moveFocus) queueMicrotask(() => collapseBtnEl?.focus());
  };

  const collapseDeck = (returnFocus: boolean) => {
    if (!expanded()) return;
    if (returnFocus) ignoreHeldKey("Enter");
    setExpanded(false);
    if (returnFocus) queueMicrotask(() => deckHitEl?.focus());
  };

  const onZoneKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || isImeKeyEvent(e) || !expanded()) return;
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
    const found = options
      .queue()
      .items()
      .find((entry) => entry.id === id);
    if (found && canRoundTripEdit(found) && !busy(found)) return found;
    return rowMenuBlink.isBlinking() && prev?.id === id ? prev : null;
  }, null);
  const rowMenuFocus = createMemo(() => (rowMenu()?.byKeyboard ? MENU_ITEM_FIRST : undefined));
  const rowMenuMotion = createMemo<"none" | undefined>((prev) => {
    const cur = rowMenu();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });

  createEffect(() => {
    if (rowMenu() && !rowMenuItem()) setRowMenu(null);
    const armed = removal.armedKey();
    if (
      armed &&
      !options
        .queue()
        .items()
        .some((item) => item.id === armed && !busy(item))
    )
      removal.disarm();
  });

  const sendNow = (item: RenAgentQueueItem, byKeyboard: boolean) => {
    if (byKeyboard) ignoreHeldKey("Enter");
    armFocusAction(item.id, "send-now");
    void options
      .queue()
      .sendNow(item)
      .catch(() => {})
      .finally(() => {
        if (pendingFocusAction?.itemId === item.id) clearPendingFocusAction();
      });
  };

  const toggleRowMenu = (itemId: string, trigger: HTMLButtonElement, byKeyboard: boolean) => {
    if (byKeyboard) ignoreHeldKey("Enter");
    let lastRect = trigger.getBoundingClientRect();
    const next: QueueRowMenuState = {
      id: itemId,
      anchor: {
        element: trigger,
        rect: () => {
          if (trigger.isConnected) lastRect = trigger.getBoundingClientRect();
          return lastRect;
        },
      },
      byKeyboard,
    };
    if (rowMenuBlink.isBlinking()) {
      rowMenuBlink.clear();
      setRowMenu(next);
      return;
    }
    setRowMenu((cur) => (cur?.id === itemId ? null : next));
  };

  const pressMenuRemove = (id: string, e: MouseEvent) => {
    if (rowMenuBlink.isBlinking()) return;
    if (removal.isArmed(id)) {
      if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
      rowMenuBlink.trigger("remove", () => removal.press(id), closeRowMenu, rowMenuEl);
      return;
    }
    removal.press(id);
  };

  const markBrokenImage = (key: string) => setBrokenImages((prev) => ({ ...prev, [key]: true }));

  const bindListEl = (el: HTMLDivElement) => {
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
  };

  return {
    brokenImages,
    markBrokenImage,
    locked,
    lockedHeight,
    busy,
    leadId,
    deck,
    mounted,
    removal,
    rowMenu,
    rowMenuBlink,
    rowMenuItem,
    rowMenuFocus,
    rowMenuMotion,
    expandDeck,
    collapseDeck,
    onZoneKeyDown,
    onCardClick,
    closeRowMenu,
    sendNow,
    toggleRowMenu,
    pressMenuRemove,
    getBarEl: () => barEl,
    bindListEl,
    setZoneEl: (el: HTMLDivElement | undefined) => {
      zoneEl = el;
    },
    clearZoneEl: (el: HTMLDivElement) => {
      if (zoneEl === el) zoneEl = undefined;
    },
    setBarEl: (el: HTMLDivElement | undefined) => {
      barEl = el;
    },
    clearBarEl: (el: HTMLDivElement) => {
      if (barEl === el) barEl = undefined;
    },
    setGhostLayerEl: (el: HTMLDivElement | undefined) => {
      ghostLayerEl = el;
    },
    clearGhostLayerEl: (el: HTMLDivElement) => {
      if (ghostLayerEl === el) ghostLayerEl = undefined;
    },
    setCollapseBtnEl: (el: HTMLButtonElement | undefined) => {
      collapseBtnEl = el;
    },
    clearCollapseBtnEl: (el: HTMLButtonElement) => {
      if (collapseBtnEl === el) collapseBtnEl = undefined;
    },
    setDeckHitEl: (el: HTMLButtonElement | undefined) => {
      deckHitEl = el;
    },
    clearDeckHitEl: (el: HTMLButtonElement) => {
      if (deckHitEl === el) deckHitEl = undefined;
    },
    setRowMenuEl: (el: HTMLDivElement | undefined) => {
      rowMenuEl = el;
    },
  };
}
