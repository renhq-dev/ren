import { createSignal } from "solid-js";
import Minus from "lucide-solid/icons/minus";
import Plus from "lucide-solid/icons/plus";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import { isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { FIRST_MENU_ITEM } from "../../lib/interaction/menuKeys";
import { placeMenu } from "../../lib/interaction/placement";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { glassSheen } from "../../lib/motion/glassSheen";
import { BaseButton } from "../ui/BaseButton";
import { attachMenuGlide } from "../ui/menuGlide";
import rows from "../ui/MenuRows.module.css";
import { Popover, type VirtualAnchor } from "../ui/Popover";
import styles from "../../App.module.css";

const KEY_STEP_PX = 16;
const POINTER_STEP_PX = 32;
const LARGE_KEY_STEP_PX = 64;
const CLICK_SLOP_PX = 4;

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
  const [menu, setMenu] = createSignal<ResizeMenuState | null>(null);
  const move = createRovingFocus({ items: MENU_ITEMS, reveal: true });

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
            setMenu(null);
          }
        }}
        onClick={(e) => {
          const wasDragged = dragged;
          downPos = null;
          dragged = false;
          if (wasDragged || e.detail > 1) return;
          if (menu()) {
            setMenu(null);
            return;
          }
          openMenuAt(e.clientY || null, e.detail === 0);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const byKeyboard = e.clientX === 0 && e.clientY === 0;
          openMenuAt(byKeyboard ? null : e.clientY, byKeyboard);
        }}
        onDblClick={() => {
          setMenu(null);
          props.layout.resetPaneWidth(props.side, { fromDoubleClick: true });
        }}
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={`Resize ${props.side} sidebar`}
        aria-valuemin={props.min}
        aria-valuemax={props.max}
        aria-valuenow={props.width}
        onKeyDown={(e) => {
          if (e.defaultPrevented || isImeKeyEvent(e) || e.metaKey || e.ctrlKey || e.altKey) return;
          if ((e.key === "F10" && e.shiftKey) || (e.key === "ContextMenu" && !e.shiftKey)) {
            e.preventDefault();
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
          ref={(el) => glassSheen(el, { rail: true })}
          class={styles.railGlint}
          data-side={props.side}
          aria-hidden="true"
        >
          <span class={styles.railGlintBeam} />
        </span>
      </div>
      <Popover
        when={menu()}
        anchor={() => menu()?.anchor}
        place={placeMenu}
        portal
        instantOpen
        byKeyboard={Boolean(menu()?.byKeyboard)}
        motion={menu()?.byKeyboard ? "none" : undefined}
        initialFocus={[FIRST_MENU_ITEM, MENU_ITEMS]}
        returnFocus={() => separatorEl}
        onClose={() => setMenu(null)}
        role="menu"
        aria-label={props.side === "left" ? "Left sidebar width" : "Right sidebar width"}
        data-pane-resize-menu={props.side}
        onKeyDown={move}
      >
        {() => (
          <div
            ref={(el) => {
              attachMenuGlide(el);
              attachRovingTabIndex(el, { items: MENU_ITEMS });
            }}
            class={rows.scroll}
          >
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
                if (hadFocus && !canWiden()) {
                  ignoreHeldKey("Enter");
                  (canNarrow() ? narrowerBtn : resetBtn)?.focus({ preventScroll: true });
                }
              }}
            >
              <span class={rows.rowLeft}>
                <Plus size={14} strokeWidth={1.85} class={rows.rowIcon} />
                <span class={rows.rowLabel}>Wider</span>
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
                if (hadFocus && !canNarrow()) {
                  ignoreHeldKey("Enter");
                  (canWiden() ? widerBtn : resetBtn)?.focus({ preventScroll: true });
                }
              }}
            >
              <span class={rows.rowLeft}>
                <Minus size={14} strokeWidth={1.85} class={rows.rowIcon} />
                <span class={rows.rowLabel}>Narrower</span>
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
                <RotateCcw size={14} strokeWidth={1.85} class={rows.rowIcon} />
                <span class={rows.rowLabel}>Reset width</span>
              </span>
            </BaseButton>
          </div>
        )}
      </Popover>
    </>
  );
}
