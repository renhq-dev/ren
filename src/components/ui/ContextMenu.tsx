import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  type Component,
} from "solid-js";
import { Portal } from "solid-js/web";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import Copy from "lucide-solid/icons/copy";
import Download from "lucide-solid/icons/download";
import Eye from "lucide-solid/icons/eye";
import FolderOpen from "lucide-solid/icons/folder-open";
import Maximize2 from "lucide-solid/icons/maximize-2";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import Split from "lucide-solid/icons/split";
import { reportActionFailure } from "../../lib/actionFailure";
import type { ZeroParamKey } from "./Localized";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { copyText } from "../../lib/platform/clipboard";
import {
  codeMenuItems,
  CONTEXT_SCOPE,
  fileMenuItems,
  imageMenuItems,
  resolveContextTarget,
  setContextMenuOpener,
  threadMenuItems,
  type ContextMenuAction,
  type ContextMenuItem,
  type ContextMenuProvider,
} from "../../lib/interaction/contextMenu";
import { createDeferredClose } from "../../lib/interaction/dialog";
import { createMenuSelectionBlink } from "../../lib/interaction/menuBlink";
import { focusOverlayFallback, isFocusableTarget } from "../../lib/interaction/focusHandoff";
import { nearestFocusable } from "../../lib/interaction/overlay";
import { isMacDesktop, openLocalPath } from "../../lib/links";
import { fileOriginFromDom, type LocalFileRef } from "../../lib/media/filePreview";
import { stripImageRetryParam } from "../../lib/platform/edgeContract";
import { followThreadLink, threadLinkId, threadLinkSource } from "../../lib/threads/threadLinks";
import { FIRST_MENU_ITEM } from "../../lib/interaction/menuKeys";
import { placeMenu } from "../../lib/interaction/placement";
import { BaseButton } from "./BaseButton";
import { MenuPopover } from "./MenuPopover";
import rows from "./MenuRows.module.css";
import type { VirtualAnchor } from "./Popover";
import styles from "./ContextMenu.module.css";

interface OpenContextMenu {
  anchor: VirtualAnchor;
  items: readonly ContextMenuItem[];
  source: Element;
  returnTo: HTMLElement | undefined;
  byKeyboard: boolean;
}

interface ActionInfo {
  labelKey: ZeroParamKey;
  icon: Component<{ size: number; strokeWidth: number; class: string }>;
  defersClose?: boolean;
  opensSurface?: boolean;
}

const ACTIONS: Record<ContextMenuAction, ActionInfo> = {
  "copy-message": { labelKey: "ui.contextMenu.copyMessage", icon: Copy },
  fork: { labelKey: "ui.contextMenu.fork", icon: Split },
  rewind: { labelKey: "ui.contextMenu.rewind", icon: RotateCcw, opensSurface: true },
  "copy-code": { labelKey: "ui.contextMenu.copyCode", icon: Copy },
  "open-preview": { labelKey: "ui.contextMenu.openPreview", icon: Maximize2, opensSurface: true },
  "save-image": { labelKey: "ui.contextMenu.saveImage", icon: Download },
  "copy-path": { labelKey: "ui.contextMenu.copyPath", icon: Copy },
  reveal: { labelKey: "ui.contextMenu.revealInFinder", icon: FolderOpen },
  "peek-thread": { labelKey: "ui.contextMenu.peekThread", icon: Eye, defersClose: true },
  "open-thread": { labelKey: "ui.contextMenu.openThread", icon: ArrowUpRight, defersClose: true },
  "copy-thread-id": { labelKey: "ui.contextMenu.copyThreadId", icon: Copy },
};

const providers = new WeakMap<Element, ContextMenuProvider>();

export function provideContextMenu(el: Element, provider: ContextMenuProvider): void {
  providers.set(el, provider);
}

const copy = (text: string, announcement = t("common.actions.copied")) =>
  void copyText(text).then(
    (copied) => {
      if (copied) announcePolite(announcement);
      else reportActionFailure(t("ui.contextMenu.copyFailed"));
    },
    () => reportActionFailure(t("ui.contextMenu.copyFailed")),
  );

function returnTarget(focused: HTMLElement | null, source: Element): HTMLElement | undefined {
  if (isFocusableTarget(focused)) return focused;
  return (
    nearestFocusable(source, CONTEXT_SCOPE) ??
    source.closest<HTMLElement>('[role="dialog"]') ??
    undefined
  );
}

const saveImage = async (src: string) => {
  try {
    const { saveMedia } = await import("../../lib/media/saveMedia");
    await saveMedia(src, "image");
  } catch {
    reportActionFailure(t("ui.contextMenu.saveImageFailed"));
  }
};

const reveal = (file: LocalFileRef) =>
  void openLocalPath(file, true).catch(() => reportActionFailure(t("ui.contextMenu.revealFailed")));

function itemsFor(target: Element): { el: Element; items: readonly ContextMenuItem[] } | null {
  const found = resolveContextTarget(target, (el) => providers.get(el));
  if (!found) return null;
  const open = () => (found.el as HTMLElement).click();
  if (found.kind === "thread") {
    const { threadRef } = found;
    const threadSource = threadLinkSource(found.el);
    return {
      el: found.el,
      items: threadMenuItems({
        peek: () => followThreadLink(threadRef, "peek", threadSource),
        open: () => followThreadLink(threadRef, "open", threadSource),
        copyId: () =>
          copy(threadLinkId(threadRef, threadSource), t("ui.contextMenu.copiedThreadId")),
      }),
    };
  }
  if (found.kind === "file") {
    const { path } = found;
    const origin = fileOriginFromDom(found.el);
    const localFile: LocalFileRef | null = origin.kind === "local" ? { path, origin } : null;
    return {
      el: found.el,
      items: fileMenuItems({
        path,
        open,
        copy: (value) => copy(value, t("ui.contextMenu.copiedPath")),
        reveal: isMacDesktop() && localFile ? () => reveal(localFile) : undefined,
      }),
    };
  }
  if (found.kind === "code") {
    return {
      el: found.el,
      items: codeMenuItems(found.code, (value) => copy(value, t("ui.contextMenu.copiedCode"))),
    };
  }
  if (found.kind === "image") {
    const src = stripImageRetryParam((found.el as HTMLImageElement).src || found.src);
    return { el: found.el, items: imageMenuItems(open, () => void saveImage(src)) };
  }
  return found;
}

export function ContextMenuHost() {
  const [menu, setMenu] = createSignal<OpenContextMenu | null>(null);
  const blink = createMenuSelectionBlink();
  const deferredClose = createDeferredClose();
  const menuId = createUniqueId();
  let anchorEl: HTMLSpanElement | undefined;
  let anchorHome: HTMLElement | null = null;
  let committing = false;

  const placeAnchor = (source: Element) => {
    if (!anchorEl) return;
    anchorHome ??= anchorEl.parentElement;
    const home = source.closest<HTMLElement>("[role='dialog']") ?? anchorHome;
    if (home && anchorEl.parentElement !== home) home.appendChild(anchorEl);
  };

  const restoreMenuFocus = (open: OpenContextMenu) => {
    const panel = document.getElementById(menuId);
    const active = document.activeElement;
    const lost = !active || active === document.body || Boolean(panel?.contains(active));
    if (lost && open.returnTo?.isConnected) open.returnTo.focus({ preventScroll: true });
  };

  const close = () => {
    blink.clear();
    deferredClose.cancel();
    setMenu(null);
  };

  onMount(() =>
    onCleanup(
      setContextMenuOpener(({ target, x, y, restoreFocus, byKeyboard }) => {
        const found = itemsFor(target);
        const anchor = anchorEl;
        if (!found || !anchor) return false;
        blink.clear();
        deferredClose.cancel();
        const point = { left: x, top: y, width: 0, height: 0 };
        placeAnchor(found.el);
        setMenu({
          anchor: { element: anchor, rect: () => point },
          items: found.items,
          source: found.el,
          returnTo: returnTarget(restoreFocus, found.el),
          byKeyboard,
        });
        return true;
      }),
    ),
  );

  createEffect(() => {
    const open = menu();
    if (!open) return;
    const observeParents = () => {
      watch.disconnect();
      for (let el = open.source.parentElement; el; el = el.parentElement) {
        watch.observe(el, { childList: true });
      }
    };
    const watch = new MutationObserver((records) => {
      if (deferredClose.pending()) return;
      if (open.source.isConnected) {
        if (
          records.some((record) =>
            [...record.removedNodes].some((node) => node.contains(open.source)),
          )
        )
          observeParents();
        return;
      }
      const owned = document.getElementById(menuId)?.contains(document.activeElement);
      close();
      if (owned && open.byKeyboard) queueMicrotask(focusOverlayFallback);
    });
    observeParents();
    onCleanup(() => watch.disconnect());
  });

  const contextMenuItems = '[role="menuitem"]:not(:disabled)';
  const focusFirst = (panel: HTMLElement) => {
    const frame = requestAnimationFrame(() => {
      const target =
        panel.querySelector<HTMLElement>(FIRST_MENU_ITEM) ??
        panel.querySelector<HTMLElement>(contextMenuItems);
      target?.focus({ preventScroll: true });
      if (target && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
    onCleanup(() => cancelAnimationFrame(frame));
  };

  const menuMotion = createMemo<"none" | undefined>((prev) => {
    const cur = menu();
    return cur ? (cur.byKeyboard ? "none" : undefined) : prev;
  });

  return (
    <>
      <Portal>
        <span ref={(el) => (anchorEl = el)} class={styles.anchor} aria-hidden="true" />
      </Portal>
      <MenuPopover
        when={menu()}
        anchor={() => menu()?.anchor}
        place={placeMenu}
        portal="dialog"
        motion={menuMotion()}
        byKeyboard={Boolean(menu()?.byKeyboard)}
        returnFocus={() => menu()?.returnTo}
        onClose={(reason) => {
          if (reason === "dismiss" && committing) return;
          close();
        }}
        id={menuId}
        class={styles.menu}
        aria-label={t("ui.contextMenu.actionsAriaLabel")}
        data-context-menu=""
        data-blinking={blink.isBlinking() ? "true" : undefined}
        items={contextMenuItems}
        listRef={focusFirst}
      >
        {(open) => (
          <Keyed each={open().items} by={(item) => item.action}>
            {(item) => {
              const action = item().action;
              const { labelKey, icon: Icon, defersClose, opensSurface } = ACTIONS[action];
              return (
                <BaseButton
                  role="menuitem"
                  class={rows.row}
                  disabled={Boolean(item().blocked)}
                  data-tooltip={item().blocked ?? undefined}
                  data-selected-blink={blink.blinkingKey() === action ? "true" : undefined}
                  onClick={() => {
                    const entry = item();
                    if (deferredClose.pending() || blink.isBlinking()) return;
                    if (defersClose) {
                      const current = open();
                      deferredClose.handoff(() => {
                        committing = true;
                        try {
                          if (entry.action === "peek-thread") restoreMenuFocus(current);
                          entry.run();
                        } finally {
                          committing = false;
                        }
                      }, close);
                      return;
                    }
                    if (opensSurface) {
                      close();
                      entry.run();
                      return;
                    }
                    blink.trigger(
                      entry.action,
                      () => {
                        committing = true;
                        try {
                          entry.run();
                        } finally {
                          committing = false;
                        }
                      },
                      close,
                      document.getElementById(menuId),
                    );
                  }}
                >
                  <span class={rows.rowLeft}>
                    <Icon size={14} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                    <span class={rows.rowLabel}>{t(labelKey)}</span>
                  </span>
                </BaseButton>
              );
            }}
          </Keyed>
        )}
      </MenuPopover>
    </>
  );
}
