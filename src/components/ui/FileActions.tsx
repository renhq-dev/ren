import {
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  Show,
  splitProps,
  untrack,
} from "solid-js";
import Ellipsis from "lucide-solid/icons/ellipsis";
import ExternalLink from "lucide-solid/icons/external-link";
import FolderOpen from "lucide-solid/icons/folder-open";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { t } from "../../lib/i18n/runtime";
import { isImeKeyEvent, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { createMenuSelectionBlink } from "../../lib/interaction/menuBlink";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { placeClippedMenu, type Place } from "../../lib/interaction/placement";
import { MENU_ITEMS } from "../../lib/interaction/rovingFocus";
import { formatHomePath, openLocalPath } from "../../lib/links";
import type { LocalFileRef } from "../../lib/media/filePreview";
import { BaseButton } from "./BaseButton";
import { Button, type IconButtonProps } from "./Button";
import { CopyIcon } from "./CopyIcon";
import { MiddleTruncate } from "./MiddleTruncate";
import rows from "./MenuRows.module.css";
import { MenuPopover } from "./MenuPopover";
import styles from "./FileActions.module.css";

export function CopyPathButton(props: { path: string }) {
  const feedback = createCopyFeedback();
  const copied = () => feedback.isCopied();
  const displayPath = () => formatHomePath(props.path);
  return (
    <BaseButton
      class={`${styles.pathButton} ${copied() ? styles.pathCopied : ""}`}
      data-tooltip={copied() ? t("common.actions.copied") : t("ui.fileActions.copyPath")}
      data-tooltip-overflow-text={copied() ? undefined : displayPath()}
      aria-label={
        copied()
          ? t("ui.fileActions.copiedPath")
          : t("ui.fileActions.copyPathAria", { path: props.path })
      }
      onClick={() => void feedback.copy(props.path, undefined, t("common.actions.copied"))}
    >
      <MiddleTruncate text={displayPath()} class={styles.pathText} />
      <CopyIcon copied={copied()} size={12} />
    </BaseButton>
  );
}

interface FileActionsMenuProps extends Pick<IconButtonProps, "class" | "style"> {
  size?: "xs" | "lg";
  variant?: "ghost" | "secondary";
  file: LocalFileRef;
  directory?: boolean;
  iconSize?: number;
  place?: Place;
  triggerRef?: (el: HTMLButtonElement) => void;
  onError: (message: string | null) => void;
}

const MENU_ITEM_LAST = ['button[role="menuitem"]:last-of-type', ...MENU_ITEM_FIRST];

export function FileActionsMenu(props: FileActionsMenuProps) {
  const [button] = splitProps(props, ["size", "variant", "style"]);
  const popoverId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [openEdge, setOpenEdge] = createSignal<"first" | "last">("first");
  const initialFocus = createMemo(() => {
    if (!openedByKeyboard()) return undefined;
    return openEdge() === "first" ? MENU_ITEM_FIRST : MENU_ITEM_LAST;
  });
  const popoverMotion = createMemo<"none" | undefined>(() =>
    openedByKeyboard() ? "none" : undefined,
  );
  const file = createMemo(() => props.file);
  const onError = createMemo(() => props.onError);
  const feedback = createCopyFeedback();
  const blink = createMenuSelectionBlink();
  let triggerEl: HTMLButtonElement | undefined;
  let menuEl: HTMLDivElement | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const closeMenu = () => {
    blink.clear();
    setOpen(false);
  };

  const triggerOpenPath = (reveal: boolean) => {
    const target = file();
    const reportError = onError();
    blink.trigger(
      reveal ? "reveal" : "open",
      () => {
        reportError(null);
        void openLocalPath(target, reveal).catch((err) => {
          if (disposed || untrack(file).path !== target.path) return;
          reportError(err instanceof Error ? err.message : t("ui.fileActions.openFailed"));
        });
      },
      closeMenu,
      menuEl,
    );
  };

  const focusMenuEdge = (edge: "first" | "last") => {
    const items = [...(menuEl?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? [])];
    (edge === "last" ? items.at(-1) : items[0])?.focus({ preventScroll: true });
  };

  const enterMenu = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
      return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const edge = e.key === "ArrowUp" ? "last" : "first";
    if (!open()) {
      feedback.reset();
      blink.clear();
      setOpenedByKeyboard(true);
      setOpenEdge(edge);
      setOpen(true);
      return;
    }
    focusMenuEdge(edge);
  };

  return (
    <>
      <Button
        icon
        {...button}
        class={`${styles.menuButton} ${props.class ?? ""}`}
        ref={(el) => {
          triggerEl = el;
          props.triggerRef?.(el);
        }}
        aria-label={t("ui.fileActions.menuLabel")}
        data-tooltip={t("ui.fileActions.menuLabel")}
        aria-haspopup="menu"
        aria-expanded={open()}
        aria-controls={open() ? popoverId : undefined}
        onClick={(e) => {
          feedback.reset();
          if (blink.isBlinking()) {
            blink.clear();
            setOpenedByKeyboard(isKeyboardActivation(e));
            setOpenEdge("first");
            setOpen(true);
            return;
          }
          setOpen((current) => {
            const next = !current;
            if (next) {
              setOpenedByKeyboard(isKeyboardActivation(e));
              setOpenEdge("first");
            }
            return next;
          });
        }}
        onKeyDown={enterMenu}
      >
        <Ellipsis size={props.iconSize ?? 16} strokeWidth={props.iconSize === 18 ? 2 : 1.85} />
      </Button>
      <MenuPopover
        id={popoverId}
        when={open()}
        anchor={() => triggerEl}
        place={props.place ?? placeClippedMenu}
        portal="dialog"
        motion={popoverMotion()}
        byKeyboard={openedByKeyboard()}
        initialFocus={initialFocus()}
        onClose={closeMenu}
        class={styles.menu}
        data-blinking={blink.isBlinking() ? "true" : undefined}
        aria-label={t("ui.fileActions.menuLabel")}
        listRef={(el) => {
          menuEl = el;
        }}
      >
        {() => (
          <>
            <button
              type="button"
              role="menuitem"
              class={rows.row}
              onClick={() => void feedback.copy(file().path, undefined, t("common.actions.copied"))}
            >
              <span class={rows.rowLeft}>
                <span class={`${rows.rowIcon} ${styles.menuIcon}`}>
                  <CopyIcon copied={feedback.isCopied()} size={15} checkClass={styles.copyDone} />
                </span>
                <span class={rows.rowLabel}>
                  {feedback.isCopied()
                    ? t("ui.fileActions.copiedPath")
                    : t("ui.fileActions.copyPath")}
                </span>
              </span>
            </button>
            <div class={rows.divider} role="separator" />
            <button
              type="button"
              role="menuitem"
              data-selected-blink={blink.blinkingKey() === "reveal" ? "true" : undefined}
              class={rows.row}
              onClick={() => triggerOpenPath(true)}
            >
              <span class={rows.rowLeft}>
                <FolderOpen
                  size={15}
                  strokeWidth={1.85}
                  class={rows.rowIcon ?? ""}
                  aria-hidden="true"
                />
                <span class={rows.rowLabel}>{t("ui.fileActions.revealInFinder")}</span>
              </span>
            </button>
            <Show when={!props.directory}>
              <button
                type="button"
                role="menuitem"
                data-selected-blink={blink.blinkingKey() === "open" ? "true" : undefined}
                class={rows.row}
                onClick={() => triggerOpenPath(false)}
              >
                <span class={rows.rowLeft}>
                  <ExternalLink
                    size={15}
                    strokeWidth={1.85}
                    class={rows.rowIcon ?? ""}
                    aria-hidden="true"
                  />
                  <span class={rows.rowLabel}>{t("ui.fileActions.openInDefaultApp")}</span>
                </span>
              </button>
            </Show>
          </>
        )}
      </MenuPopover>
    </>
  );
}
