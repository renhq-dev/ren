import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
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
import { diffQueueItems, resolveQueueDeck } from "./queueRows";
import { ownedRef } from "../ownedRef";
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

interface QueueRowMenuState {
  id: string;
  anchor: QueueRowMenuAnchor;
  byKeyboard: boolean;
}

type PendingCommit =
  | "reset"
  | (ReturnType<typeof diffQueueItems> & {
      animateEnter: boolean;
      fanOutFromDeck: boolean;
    });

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
  const elements: Partial<
    Record<"bar" | "zone" | "ghostLayer" | "collapse" | "deckHit", HTMLElement>
  > = {};
  const ref = (key: keyof typeof elements, bind?: (el: HTMLElement) => () => void) =>
    ownedRef<HTMLElement>((el) => {
      elements[key] = el;
      const cleanup = bind?.(el);
      return () => {
        cleanup?.();
        if (elements[key] === el) delete elements[key];
      };
    });
  let listEl: HTMLDivElement | undefined;
  let rowMenuEl: HTMLDivElement | undefined;

  const [brokenImages, setBrokenImages] = createSignal<Record<string, boolean>>({});
  const [rawExpanded, setExpanded] = createSignal(false, { ownedWrite: true });
  const [lockedHeight, setLockedHeight] = createSignal<number | null>(null, { ownedWrite: true });
  const [hasGhosts, setHasGhosts] = createSignal(false, { ownedWrite: true });
  const [listNode, setListNode] = createSignal<HTMLDivElement | undefined>(undefined);
  const [rowMenu, setRowMenu] = createSignal<QueueRowMenuState | null>(null, { ownedWrite: true });

  const locked = createMemo(() => options.locked());
  const expanded = createMemo(() => !locked() && rawExpanded());
  createEffect(locked, (isLocked) => {
    if (isLocked && untrack(rawExpanded)) setExpanded(false);
  });

  const deckMotion = createQueueDeckMotion({
    reducedMotion: prefersReducedMotion,
    onGhostsChange: (count) => setHasGhosts(count > 0),
    onRest: () => scrollFadeHandle?.refresh(),
  });

  createEffect(
    () =>
      [options.client(), options.clientEpoch(), options.threadId(), options.connState()] as const,
    () => {
      setBrokenImages({});
    },
  );

  const isOffline = () => options.connState() !== "connected";
  const scope = createMemo(() => `${options.clientEpoch()}:${options.threadId() ?? ""}`);
  const busy = (item: RenAgentQueueItem) =>
    isOffline() ||
    item.state === "dispatching" ||
    options.queue().actionFor(item.id) !== null ||
    options.queue().isPending(item.id);
  const deck = createMemo(() => resolveQueueDeck(options.queue().items(), expanded()));
  const mounted = createMemo(() => options.queue().items().length > 0 || hasGhosts());

  const ownsFocus = (el: Node) => elements.zone?.contains(el) || rowMenuEl?.contains(el);

  const handOffQueueFocus = (
    exited: ReturnType<typeof diffQueueItems>["exited"],
    next: readonly RenAgentQueueItem[],
  ) => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const exitedIds = new Set(exited.map((entry) => entry.id));
    const card = active?.closest<HTMLElement>("[data-flip-key]")?.dataset.flipKey;
    const menu = untrack(rowMenu);
    const menuId = menu && exitedIds.has(menu.id) && rowMenuEl?.contains(active) ? menu.id : null;
    const saved =
      pendingFocusAction &&
      exitedIds.has(pendingFocusAction.itemId) &&
      (!active || active === document.body || !active.isConnected || ownsFocus(active))
        ? pendingFocusAction
        : null;
    const collapsing = next.length <= 1 && prevExpanded && active === elements.collapse;
    if (!saved && !menuId && !collapsing && !(card && exitedIds.has(card))) return;
    if (saved) clearPendingFocusAction();
    const lostId = menuId ?? saved?.itemId ?? card;
    const prevIds = saved?.prevIds ?? prevItems.map((entry) => entry.id);
    const targetId = lostId ? pickNeighbor(prevIds, prevIds.indexOf(lostId)) : next[0]?.id;
    const actionKind = menuId
      ? "menu"
      : (saved?.actionKind ??
        active?.closest<HTMLElement>("[data-queue-action]")?.dataset.queueAction);
    const scopeEl = elements.zone;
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
      const firstRowControl = focusablesInScope(targetCard)[0];
      const firstAnyControl = focusablesInScope(listEl)[0];
      focusFirstAvailable(
        [
          matchingAction,
          firstRowControl,
          elements.deckHit,
          firstAnyControl,
          findComposerInput(scopeEl),
        ],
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

  const onPendingFocusMove = (e: FocusEvent) => {
    if (pendingFocusAction && e.target instanceof Node && !ownsFocus(e.target))
      clearPendingFocusAction();
  };

  const clearPendingFocusAction = () => {
    pendingFocusAction = null;
    document.removeEventListener("focusin", onPendingFocusMove, true);
  };

  const armFocusAction = (itemId: string, actionKind: string | null) => {
    const active = document.activeElement;
    if (!active || !ownsFocus(active)) return;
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

  createRenderEffect(
    () => {
      const queue = options.queue();
      return {
        currentScope: scope(),
        queue,
        nextItems: queue.items(),
        nextExpanded: expanded(),
        animateIn: queue.animateIn(),
      };
    },
    ({ currentScope, queue, nextItems, nextExpanded, animateIn }) => {
      if (currentScope !== prevScope) {
        const isInitial = typeof prevScope === "symbol";
        prevScope = currentScope;
        prevItems = nextItems;
        hadVisibleItems = nextItems.length > 0;
        prevExpanded = false;
        queue.intents.clear();
        if (!isInitial) {
          clearPendingFocusAction();
          setRowMenu(null);
          deckMotion.reset();
          setHasGhosts(false);
          setLockedHeight(null);
          if (nextExpanded) setExpanded(false);
        }
        pendingCommit = "reset";
        return;
      }

      const effectiveExpanded = nextItems.length > 1 && nextExpanded;
      if (nextExpanded && !effectiveExpanded) setExpanded(false);
      if (nextItems === prevItems && effectiveExpanded === prevExpanded) return;

      const changes = diffQueueItems(prevItems, nextItems, queue.intents);
      handOffQueueFocus(changes.exited, nextItems);
      const reduced = prefersReducedMotion();
      const captured = !reduced && deckMotion.capture(elements.bar, listEl, prevExpanded);
      if (captured && changes.exited.some(({ id }) => deckMotion.hasCapturedCard(id))) {
        setHasGhosts(true);
      }
      if (effectiveExpanded && !prevExpanded && elements.zone) {
        const height = elements.zone.getBoundingClientRect().height || elements.zone.offsetHeight;
        setLockedHeight(height > 0 ? height : null);
      } else if (!effectiveExpanded && untrack(lockedHeight) !== null) {
        setLockedHeight(null);
      }
      pendingCommit = reduced
        ? "reset"
        : {
            ...changes,
            animateEnter: hadVisibleItems || animateIn,
            fanOutFromDeck: !prevExpanded && effectiveExpanded && prevItems.length > 1,
          };
      if (nextItems.length > 0 || animateIn) hadVisibleItems = nextItems.length > 0;
      prevItems = nextItems;
      prevExpanded = effectiveExpanded;
    },
  );

  createEffect(
    () => [scope(), options.queue().items(), expanded()] as const,
    () => {
      const commit = pendingCommit;
      pendingCommit = null;
      if (commit === "reset") deckMotion.reset();
      else if (commit) {
        deckMotion.commit({
          ...commit,
          zoneEl: elements.bar,
          listEl,
          ghostLayerEl: elements.ghostLayer,
          ghostClass: options.ghostClass,
        });
        scrollFadeHandle?.refresh();
      }
      if (!deckMotion.ghostCount() && untrack(hasGhosts)) setHasGhosts(false);
    },
  );

  createEffect(
    () => (deck().mode === "expanded" ? listNode() : undefined),
    (el) => {
      if (!el) {
        scrollFadeHandle = undefined;
        return undefined;
      }
      const fade = attachScrollFade(el, { size: SCROLL_FADE_SM });
      scrollFadeHandle = fade;
      return () => {
        fade.stop();
        if (scrollFadeHandle === fade) scrollFadeHandle = undefined;
      };
    },
  );

  createEffect(listNode, (el) => {
    if (!el) return undefined;
    const onScroll = () => deckMotion.cancelLive();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (listEl === el) listEl = undefined;
      deckMotion.cancelLive();
    };
  });

  onCleanup(() => {
    prevScope = Symbol();
    clearPendingFocusAction();
    deckMotion.reset();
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
    if (deck().mode !== "collapsed" || locked()) return;
    if (moveFocus) ignoreHeldKey("Enter");
    setExpanded(true);
    if (moveFocus) queueMicrotask(() => elements.collapse?.focus());
  };

  const collapseDeck = (returnFocus: boolean) => {
    if (!expanded()) return;
    if (returnFocus) ignoreHeldKey("Enter");
    setExpanded(false);
    if (returnFocus) queueMicrotask(() => elements.deckHit?.focus());
  };

  const onZoneKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || isImeKeyEvent(e) || !expanded()) return;
    e.preventDefault();
    e.stopPropagation();
    collapseDeck(true);
  };

  const onCardClick = (e: MouseEvent, isInteractiveFront: boolean) => {
    if (!isInteractiveFront) return;
    if (e.target instanceof Element && e.target.closest("button, a, [data-zoomable='true']"))
      return;
    expandDeck(false);
  };

  const closeRowMenu = () => setRowMenu(null);

  const rowMenuItem = createMemo<RenAgentQueueItem | null>(() => {
    const id = rowMenu()?.id;
    if (!id) return null;
    const found = options
      .queue()
      .items()
      .find((entry) => entry.id === id);
    return found && canRoundTripEdit(found) && !busy(found) ? found : null;
  });
  const rowMenuFocus = createMemo(() => (rowMenu()?.byKeyboard ? MENU_ITEM_FIRST : undefined));
  const rowMenuMotion = createMemo<"none" | undefined>((prev) => {
    const cur = rowMenu();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });

  createEffect(
    () => {
      const clearMenu = Boolean(rowMenu() && !rowMenuItem());
      const armed = removal.armedKey();
      const disarm = Boolean(
        armed &&
        !options
          .queue()
          .items()
          .some((item) => item.id === armed && !busy(item)),
      );
      return { clearMenu, disarm };
    },
    ({ clearMenu, disarm }) => {
      if (clearMenu) setRowMenu(null);
      if (disarm) removal.disarm();
    },
  );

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
    setRowMenu((cur) => (cur?.id === itemId ? null : next));
  };

  const pressMenuRemove = (id: string, e: MouseEvent) => {
    const confirming = removal.isArmed(id);
    if (confirming && isKeyboardActivation(e)) ignoreHeldKey("Enter");
    removal.press(id);
    if (confirming) closeRowMenu();
  };

  const markBrokenImage = (key: string) => setBrokenImages((prev) => ({ ...prev, [key]: true }));

  const bindListEl = (el: HTMLDivElement) => {
    listEl = el;
    setListNode(el);
    return () => {
      if (listEl === el) listEl = undefined;
      setListNode((prev) => (prev === el ? undefined : prev));
    };
  };

  return {
    brokenImages,
    markBrokenImage,
    locked,
    lockedHeight,
    busy,
    deck,
    mounted,
    removal,
    rowMenu,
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
    ref,
    bindListEl,
    setRowMenuEl: (el: HTMLDivElement | undefined) => {
      rowMenuEl = el;
    },
  };
}
