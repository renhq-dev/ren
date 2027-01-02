import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId } from "solid-js";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { escapeStepsBack } from "../../lib/interaction/overlay";
import { SLIDE_DOWN, type Place } from "../../lib/interaction/placement";
import { clamp } from "../../lib/math";
import { Button, type ButtonProps } from "../ui/Button";
import { Popover, type PopoverBackdrop } from "../ui/Popover";
import styles from "./TopBarPopover.module.css";

interface TopBarPopoverProps {
  open: boolean;
  motion?: "none" | undefined;
  backdrop?: PopoverBackdrop | undefined;
  byKeyboard?: boolean | undefined;
  returnFocus?: () => HTMLElement | null | undefined;
  onOpenChange: (open: boolean, byKeyboard?: boolean) => void;
  onTriggerClick?: ((e: MouseEvent) => void) | undefined;
  expanded?: boolean | undefined;
  escapeStep?: () => (() => boolean) | null;
  initialFocus?: readonly string[] | undefined;
  instantOpen?: boolean;
  align: "left" | "right";
  label: string;
  triggerLabel: string;
  triggerDescription?: string | undefined;
  triggerTooltip: string;
  triggerTooltipDetail?: string | undefined;
  triggerTooltipTone?: "warn" | "danger" | undefined;
  triggerTooltipOverflow?: boolean;
  triggerIcon?: boolean;
  triggerVariant?: ButtonProps["variant"] | undefined;
  triggerSize?: ButtonProps["size"] | undefined;
  triggerClass?: string | undefined;
  triggerFocusKey?: string;
  triggerDataTone?: "warn" | "danger" | undefined;
  triggerDataEnter?: "true" | undefined;
  triggerRef?: (el: HTMLButtonElement) => void;
  popoverClass?: string | undefined;
  leading?: JSX.Element;
  trailing?: JSX.Element;
  groupClass?: string | undefined;
  groupTrack?: boolean | undefined;
  groupInert?: boolean | undefined;
  groupRef?: (el: HTMLDivElement) => void;
  trigger: JSX.Element;
  children: JSX.Element;
}

const VIEWPORT_INSET = 8;

function placeBarPopover(
  align: "left" | "right",
  { anchor, panel, viewport, main }: Parameters<Place>[0],
  clearanceBottom?: number,
) {
  const idealLeft = align === "right" ? anchor.left + anchor.width - panel.width : anchor.left;
  const frameLeft = main ? Math.max(viewport.left, main.left) : viewport.left;
  const frameRight = main
    ? Math.min(viewport.left + viewport.width, main.left + main.width)
    : viewport.left + viewport.width;
  const hasFrame = frameRight > frameLeft;
  const minLeft = (hasFrame ? frameLeft : viewport.left) + VIEWPORT_INSET;
  const maxLeft = Math.max(
    minLeft,
    (hasFrame ? frameRight : viewport.left + viewport.width) - VIEWPORT_INSET - panel.width,
  );
  const left = Math.round(clamp(idealLeft, minLeft, maxLeft));
  const anchorBottom = anchor.top + anchor.height;
  const top = Math.round(Math.max(anchorBottom, clearanceBottom ?? anchorBottom) + VIEWPORT_INSET);
  const originInset = Math.min(16, panel.width / 2);
  const originX = Math.round(
    clamp(anchor.left + anchor.width / 2 - left, originInset, panel.width - originInset),
  );
  return {
    left,
    top,
    shift: SLIDE_DOWN,
    origin: `${originX}px top`,
  };
}

export function TopBarPopover(props: TopBarPopoverProps) {
  const popoverId = createUniqueId();
  let wrapEl: HTMLDivElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const effectiveByKeyboard = createMemo(() =>
    props.byKeyboard !== undefined ? props.byKeyboard : openedByKeyboard(),
  );
  const popoverMotion = createMemo<"none" | undefined>(() =>
    props.motion === "none" || effectiveByKeyboard() ? "none" : undefined,
  );
  const place = createMemo<Place>(() => {
    const align = props.align;
    return (metrics) => {
      let wrapBottom: number | undefined;
      if (wrapEl && triggerEl) {
        const wrapRect = wrapEl.getBoundingClientRect();
        if (wrapRect.height > 0) {
          const triggerRect = triggerEl.getBoundingClientRect();
          const frameTop =
            triggerRect.top +
            triggerRect.height / 2 -
            (metrics.anchor.top + metrics.anchor.height / 2);
          if (Number.isFinite(frameTop)) wrapBottom = wrapRect.bottom - frameTop;
        }
      }
      return placeBarPopover(align, metrics, wrapBottom);
    };
  });

  return (
    <div
      ref={(el) => {
        wrapEl = el;
        props.groupRef?.(el);
      }}
      class={`${styles.wrap} ${props.groupClass ?? ""}`}
      data-top-bar-edge-track={props.groupTrack ? "" : undefined}
      inert={props.groupInert}
    >
      {props.leading}
      <Button
        ref={(el) => {
          triggerEl = el;
          props.triggerRef?.(el);
        }}
        variant={props.triggerVariant}
        size={props.triggerSize ?? "lg"}
        icon={props.triggerIcon}
        class={`${styles.trigger} ${props.triggerClass ?? ""}`}
        data-chrome-button=""
        data-focus-key={props.triggerFocusKey}
        data-tone={props.triggerDataTone}
        data-enter={props.triggerDataEnter}
        onMouseDown={(e) => {
          if (props.open && !props.onTriggerClick) e.preventDefault();
        }}
        onClick={(e) => {
          if (props.onTriggerClick) props.onTriggerClick(e);
          else {
            const next = !props.open;
            const byKeyboard = isKeyboardActivation(e);
            setOpenedByKeyboard(next ? byKeyboard : false);
            props.onOpenChange(next, byKeyboard);
          }
        }}
        aria-haspopup={props.onTriggerClick ? undefined : "dialog"}
        aria-expanded={(props.expanded ?? props.open) ? "true" : "false"}
        aria-controls={props.open ? popoverId : undefined}
        aria-label={props.triggerLabel}
        aria-description={props.triggerDescription}
        data-tooltip={props.triggerTooltip}
        data-tooltip-detail={props.triggerTooltipDetail}
        data-tooltip-tone={props.triggerTooltipTone}
        data-tooltip-overflow={props.triggerTooltipOverflow ? "true" : undefined}
      >
        {props.trigger}
      </Button>
      {props.trailing}
      <Popover
        id={popoverId}
        when={props.open}
        anchor={() => triggerEl}
        place={place()}
        portal
        backdrop={props.backdrop}
        motion={popoverMotion()}
        byKeyboard={effectiveByKeyboard()}
        returnFocus={props.returnFocus}
        instantOpen={props.instantOpen}
        initialFocus={props.initialFocus}
        tabindex={-1}
        onClose={(reason) => {
          if (!escapeStepsBack(reason, props.escapeStep?.() ?? null)) {
            setOpenedByKeyboard(false);
            props.onOpenChange(false);
          }
        }}
        class={`${styles.popover} ${props.popoverClass ?? ""}`}
        data-tauri-drag-region="false"
        role="dialog"
        aria-label={props.label}
      >
        {() => props.children}
      </Popover>
    </div>
  );
}
