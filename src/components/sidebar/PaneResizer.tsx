import { createSignal, onSettled, onCleanup } from "solid-js";
import Minus from "@lucide/solid/icons/minus";
import Plus from "@lucide/solid/icons/plus";
import RotateCcw from "@lucide/solid/icons/rotate-ccw";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import { t } from "../../lib/i18n/runtime";
import { ignoreHeldKey, isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { FIRST_MENU_ITEM } from "../../lib/interaction/menuKeys";
import { placeMenu } from "../../lib/interaction/placement";
import { MENU_ITEMS } from "../../lib/interaction/rovingFocus";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { BaseButton } from "../ui/BaseButton";
import { MenuPopover } from "../ui/MenuPopover";
import rows from "../ui/MenuRows.module.css";
import type { VirtualAnchor } from "../ui/Popover";
import styles from "../../App.module.css";

const KEY_STEP_PX = 16;
const POINTER_STEP_PX = 32;
const LARGE_KEY_STEP_PX = 64;
const CLICK_SLOP_PX = 4;
const DBLCLICK_DELAY_MS = 500;

interface PaneResizerProps {
  side: "left" | "right";
  layout: Pick<ShellLayout, "draggingPane" | "startPaneResize" | "resetPaneWidth">;
  min: number;
  max: number;
  width: number;
  onResizeBy: (delta: number) => void;
}

interface ResizeMenuState {
  anchor: VirtualAnchor;
  byKeyboard: boolean;
}

export function PaneResizer(props: PaneResizerProps) {
  let separatorEl: HTMLDivElement | undefined;
  let widerBtn: HTMLButtonElement | undefined;
  let narrowerBtn: HTMLButtonElement | undefined;
  let resetBtn: HTMLButtonElement | undefined;
  let downPos: { x: number; y: number } | null = null;
  let dragged = false;
  let clickTimer: number | undefined;
  let pendingDismiss: AbortController | null = null;
  const [menu, setMenu] = createSignal<ResizeMenuState | null>(null);

  const cancelPendingClick = () => {
    if (clickTimer !== undefined) {
      window.clearTimeout(clickTimer);
      clickTimer = undefined;
    }
    pendingDismiss?.abort();
    pendingDismiss = null;
  };
  onCleanup(cancelPendingClick);

  const openMenuAt = (y: number | null, byKeyboard: boolean) => {
    const el = separatorEl;
    if (!el) return;
    setMenu({
      anchor: {
        element: el,
        rect: () => {
          const rect = el.getBoundingClientRect();
          const anchorY = y ?? rect.top + rect.height / 2;
          return { left: rect.left + rect.width / 2, top: anchorY, width: 0, height: 0 };
        },
      },
      byKeyboard,
    });
  };

  const canWiden = () => props.width < props.max;
  const canNarrow = () => props.width > props.min;

  return (
    <>
      <div
        ref={(el) => {
          separatorEl = el;
        }}
        class={`${styles.resizer} ${props.layout.draggingPane() === props.side ? styles.resizerDragging : ""}`}
        onPointerDown={(e) => {
          cancelPendingClick();
          if (e.pointerType !== "mouse" || e.button === 0) {
            downPos = { x: e.clientX, y: e.clientY };
            dragged = false;
          }
          props.layout.startPaneResize(props.side, e);
        }}
        onPointerMove={(e) => {
          if (!downPos || dragged) return;
          if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > CLICK_SLOP_PX) {
            dragged = true;
            cancelPendingClick();
            setMenu(null);
          }
        }}
        onClick={(e) => {
          const wasDragged = dragged;
          downPos = null;
          dragged = false;
          cancelPendingClick();
          if (wasDragged || e.detail > 1) return;
          if (menu()) {
            setMenu(null);
            return;
          }
          const byKeyboard = e.detail === 0;
          const anchorY = e.clientY || null;
          if (byKeyboard) {
            openMenuAt(anchorY, true);
            return;
          }
          const dismiss = new AbortController();
          pendingDismiss = dismiss;
          window.addEventListener("pointerdown", cancelPendingClick, {
            capture: true,
            signal: dismiss.signal,
          });
          window.addEventListener("keydown", cancelPendingClick, {
            capture: true,
            signal: dismiss.signal,
          });
          window.addEventListener("blur", cancelPendingClick, { signal: dismiss.signal });
          clickTimer = window.setTimeout(() => {
            cancelPendingClick();
            openMenuAt(anchorY, false);
          }, DBLCLICK_DELAY_MS);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          cancelPendingClick();
          const byKeyboard = e.clientX === 0 && e.clientY === 0;
          openMenuAt(byKeyboard ? null : e.clientY, byKeyboard);
        }}
        onDblClick={() => {
          cancelPendingClick();
          setMenu(null);
          props.layout.resetPaneWidth(props.side, { fromDoubleClick: true });
        }}
        role="separator"
        tabindex={0}
        aria-orientation="vertical"
        aria-label={
          props.side === "left" ? t("sidebar.resizer.leftLabel") : t("sidebar.resizer.rightLabel")
        }
        aria-valuemin={props.min}
        aria-valuemax={props.max}
        aria-valuenow={props.width}
        onKeyDown={(e) => {
          if (e.defaultPrevented || isImeKeyEvent(e) || e.metaKey || e.ctrlKey || e.altKey) return;
          if ((e.key === "F10" && e.shiftKey) || (e.key === "ContextMenu" && !e.shiftKey)) {
            e.preventDefault();
            cancelPendingClick();
            openMenuAt(null, true);
            return;
          }
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            const step = e.shiftKey ? LARGE_KEY_STEP_PX : KEY_STEP_PX;
            const grows = (e.key === "ArrowRight") === (props.side === "left");
            props.onResizeBy(grows ? step : -step);
            return;
          }
          if (e.shiftKey) return;
          if (e.key === "Home") {
            e.preventDefault();
            props.onResizeBy(props.min - props.width);
          } else if (e.key === "End") {
            e.preventDefault();
            props.onResizeBy(props.max - props.width);
          } else if (e.key === "Enter" || e.key === "0") {
            e.preventDefault();
            if (!e.repeat) props.layout.resetPaneWidth(props.side);
          }
        }}
      >
        <span
          ref={glassSheenRef({ rail: true })}
          class={styles.railGlint}
          data-side={props.side}
          aria-hidden="true"
        >
          <span class={styles.railGlintBeam} />
        </span>
      </div>
      <MenuPopover
        when={menu()}
        anchor={() => menu()?.anchor}
        place={placeMenu}
        portal
        byKeyboard={Boolean(menu()?.byKeyboard)}
        motion={menu()?.byKeyboard ? "none" : undefined}
        initialFocus={[FIRST_MENU_ITEM, MENU_ITEMS]}
        returnFocus={() => separatorEl}
        onClose={() => setMenu(null)}
        aria-label={
          props.side === "left"
            ? t("sidebar.resizer.leftWidthMenu")
            : t("sidebar.resizer.rightWidthMenu")
        }
        data-pane-resize-menu={props.side}
        reveal
      >
        {() => (
          <>
            <BaseButton
              ref={(el) => {
                widerBtn = el;
              }}
              role="menuitem"
              class={rows.row}
              disabled={!canWiden()}
              onClick={() => {
                const hadFocus = document.activeElement === widerBtn;
                props.onResizeBy(POINTER_STEP_PX);
                onSettled(() => {
                  if (hadFocus && !canWiden()) {
                    ignoreHeldKey("Enter");
                    (canNarrow() ? narrowerBtn : resetBtn)?.focus({ preventScroll: true });
                  }
                });
              }}
            >
              <span class={rows.rowLeft}>
                <Plus size={14} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                <span class={rows.rowLabel}>{t("sidebar.resizer.wider")}</span>
              </span>
            </BaseButton>
            <BaseButton
              ref={(el) => {
                narrowerBtn = el;
              }}
              role="menuitem"
              class={rows.row}
              disabled={!canNarrow()}
              onClick={() => {
                const hadFocus = document.activeElement === narrowerBtn;
                props.onResizeBy(-POINTER_STEP_PX);
                onSettled(() => {
                  if (hadFocus && !canNarrow()) {
                    ignoreHeldKey("Enter");
                    (canWiden() ? widerBtn : resetBtn)?.focus({ preventScroll: true });
                  }
                });
              }}
            >
              <span class={rows.rowLeft}>
                <Minus size={14} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                <span class={rows.rowLabel}>{t("sidebar.resizer.narrower")}</span>
              </span>
            </BaseButton>
            <BaseButton
              ref={(el) => {
                resetBtn = el;
              }}
              role="menuitem"
              class={rows.row}
              onClick={() => {
                setMenu(null);
                props.layout.resetPaneWidth(props.side);
              }}
            >
              <span class={rows.rowLeft}>
                <RotateCcw size={14} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                <span class={rows.rowLabel}>{t("sidebar.resizer.resetWidth")}</span>
              </span>
            </BaseButton>
          </>
        )}
      </MenuPopover>
    </>
  );
}
