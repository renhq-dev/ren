import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId } from "solid-js";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { escapeStepsBack } from "../../lib/interaction/overlay";
import { SLIDE_DOWN, type Place } from "../../lib/interaction/placement";
import { Button } from "../ui/Button";
import { Popover } from "../ui/Popover";
import styles from "./TopBarPopover.module.css";

interface TopBarPopoverProps {
  open: boolean;
  motion?: "none" | undefined;
  byKeyboard?: boolean;
  returnFocus?: () => HTMLElement | null | undefined;
  onOpenChange: (open: boolean, byKeyboard?: boolean) => void;
  onTriggerClick?: ((e: MouseEvent) => void) | undefined;
  expanded?: boolean | undefined;
  escapeStep?: () => (() => boolean) | null;
  initialFocus?: readonly string[] | undefined;
  instantOpen?: boolean;
  align: "center" | "right";
  label: string;
  triggerLabel: string;
  triggerTooltip: string;
  triggerTooltipDetail?: string | undefined;
  triggerTooltipTone?: "warn" | "danger" | undefined;
  triggerTooltipOverflow?: boolean;
  triggerIcon?: boolean;
  triggerClass?: string | undefined;
  triggerFocusKey?: string;
  triggerRef?: (el: HTMLButtonElement) => void;
  leading?: JSX.Element;
  groupClass?: string | undefined;
  groupRef?: (el: HTMLDivElement) => void;
  trigger: JSX.Element;
  children: JSX.Element;
}

const placeBarPopover: Place = ({ anchor, panel }) => ({
  shift: SLIDE_DOWN,
  origin: `${Math.round(anchor.left + anchor.width / 2 - panel.left)}px top`,
});

const ALIGN = {
  center: styles.alignCenter,
  right: styles.alignRight,
};

export function TopBarPopover(props: TopBarPopoverProps) {
  const popoverId = createUniqueId();
  let triggerEl: HTMLButtonElement | undefined;
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const effectiveByKeyboard = createMemo(() => Boolean(props.byKeyboard) || openedByKeyboard());
  const popoverMotion = createMemo<"none" | undefined>(() =>
    props.motion === "none" || effectiveByKeyboard() ? "none" : undefined,
  );

  return (
    <div ref={(el) => props.groupRef?.(el)} class={`${styles.wrap} ${props.groupClass ?? ""}`}>
      {props.leading}
      <Button
        ref={(el) => {
          triggerEl = el;
          props.triggerRef?.(el);
        }}
        size="lg"
        icon={props.triggerIcon}
        class={`${styles.trigger} ${props.triggerClass ?? ""}`}
        data-focus-key={props.triggerFocusKey}
        onClick={(e) => {
          if (props.onTriggerClick) props.onTriggerClick(e);
          else {
            const next = !props.open;
            const byKeyboard = isKeyboardActivation(e);
            if (next) setOpenedByKeyboard(byKeyboard);
            props.onOpenChange(next, byKeyboard);
          }
        }}
        aria-haspopup={props.onTriggerClick ? undefined : "dialog"}
        aria-expanded={(props.expanded ?? props.open) ? "true" : "false"}
        aria-controls={props.open ? popoverId : undefined}
        aria-label={props.triggerLabel}
        data-tooltip={props.triggerTooltip}
        data-tooltip-detail={props.triggerTooltipDetail}
        data-tooltip-tone={props.triggerTooltipTone}
        data-tooltip-overflow={props.triggerTooltipOverflow ? "true" : undefined}
      >
        {props.trigger}
      </Button>
      <Popover
        id={popoverId}
        when={props.open}
        anchor={() => triggerEl}
        place={placeBarPopover}
        motion={popoverMotion()}
        byKeyboard={effectiveByKeyboard()}
        returnFocus={props.returnFocus}
        instantOpen={props.instantOpen}
        initialFocus={props.initialFocus}
        tabindex={-1}
        onClose={(reason) => {
          if (!escapeStepsBack(reason, props.escapeStep?.() ?? null)) props.onOpenChange(false);
        }}
        class={`${styles.popover} ${ALIGN[props.align]}`}
        data-tauri-drag-region="false"
        role="dialog"
        aria-label={props.label}
      >
        {() => props.children}
      </Popover>
    </div>
  );
}
