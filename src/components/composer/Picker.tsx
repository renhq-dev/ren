import type { JSX } from "@solidjs/web";
import { createContext, createSignal, omit, Show, useContext } from "solid-js";
import { handleComposerPopoverMouseDown } from "../../lib/composer/composerCardInteraction";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { SELECTED_OPTION_FIRST } from "../../lib/interaction/menuKeys";
import { ACTION_PENDING_DELAY_MS, createDelayedPending } from "../../lib/pending";
import { createAnchoredPlacer, type Place } from "../../lib/interaction/placement";
import { Button, type ButtonProps } from "../ui/Button";
import { Popover } from "../ui/Popover";
import { Spinner } from "../ui/Spinner";
import styles from "./Picker.module.css";

export const ComposerPopoverContext = createContext<(() => HTMLElement | null | undefined) | null>(
  null,
);

export interface ComposerPopoverProps extends Pick<
  ButtonProps,
  "variant" | "tone" | "size" | "icon" | "disabled" | "pending" | "aria-busy" | "aria-label"
> {
  class?: string | undefined;
  popoverName: string;
  triggerName?: string | undefined;
  haspopup?: "listbox" | "dialog" | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef?: ((el: HTMLButtonElement) => void) | undefined;
  "data-tone"?: string | undefined;
  "data-enter"?: string | undefined;
  "data-labeled"?: string | undefined;
  "data-tooltip"?: string | undefined;
  "data-tooltip-detail"?: string | undefined;
  "data-tooltip-tone"?: string | undefined;
  "data-tooltip-overflow"?: string | undefined;
  "data-tooltip-overflow-text"?: string | undefined;
  "data-tooltip-overflow-detail"?: string | undefined;
  trigger: JSX.Element;
  place?: Place | undefined;
  instantOpen?: boolean | undefined;
  initialFocus?: readonly string[] | undefined;
  popoverClass?: string | undefined;
  popoverRole?: "dialog" | undefined;
  popoverLabel?: string | undefined;
  children: JSX.Element;
}

const placePicker = createAnchoredPlacer({ kind: "above", maxHeight: 480 });

export function ComposerPopover(props: ComposerPopoverProps) {
  const button = omit(
    props,
    "class",
    "popoverName",
    "triggerName",
    "haspopup",
    "open",
    "onOpenChange",
    "triggerRef",
    "trigger",
    "place",
    "instantOpen",
    "initialFocus",
    "popoverClass",
    "popoverRole",
    "popoverLabel",
    "children",
  );
  const returnFocus = useContext(ComposerPopoverContext);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  let triggerEl: HTMLButtonElement | undefined;

  return (
    <>
      <Button
        {...button}
        type="button"
        ref={(el) => {
          triggerEl = el;
          props.triggerRef?.(el);
        }}
        class={`${styles.focusGhost} ${props.class ?? ""}`}
        onMouseDown={(e) => {
          if (props.open) e.preventDefault();
        }}
        onClick={(e) => {
          if (!props.open) setOpenedByKeyboard(isKeyboardActivation(e));
          props.onOpenChange(!props.open);
        }}
        aria-expanded={props.open ? "true" : "false"}
        aria-haspopup={props.haspopup ?? "dialog"}
        data-picker-trigger={props.triggerName}
      >
        {props.trigger}
      </Button>

      <Popover
        when={props.open}
        anchor={() => triggerEl}
        returnFocus={returnFocus ? () => returnFocus() ?? triggerEl : undefined}
        place={props.place ?? placePicker}
        portal
        byKeyboard={openedByKeyboard()}
        motion={openedByKeyboard() ? "none" : undefined}
        instantOpen={props.instantOpen}
        onMouseDown={handleComposerPopoverMouseDown}
        onClose={() => props.onOpenChange(false)}
        initialFocus={props.initialFocus}
        class={props.popoverClass}
        role={props.popoverRole}
        aria-label={props.popoverLabel}
        data-picker-popover={props.popoverName}
      >
        {() => props.children}
      </Popover>
    </>
  );
}

interface PickerProps extends Pick<ButtonProps, "variant" | "tone" | "icon" | "disabled"> {
  class?: string | undefined;
  name: "model" | "reasoning" | "permissions";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef?: ((el: HTMLButtonElement) => void) | undefined;
  label: string;
  tooltip?: string | undefined;
  "data-tooltip-detail"?: string | undefined;
  "data-tooltip-tone"?: string | undefined;
  "data-tooltip-overflow"?: string | undefined;
  "data-tooltip-overflow-text"?: string | undefined;
  "data-tooltip-overflow-detail"?: string | undefined;
  applying?: boolean | undefined;
  applyingLabel: string;
  applyingTooltip: string;
  glyph: JSX.Element;
  spinnerSize?: number | undefined;
  trigger: JSX.Element;
  place?: Place | undefined;
  haspopup?: "listbox" | "dialog" | undefined;
  popoverRole?: "dialog" | undefined;
  popoverLabel?: string | undefined;
  popoverClass?: string | undefined;
  children: JSX.Element;
}

export function Picker(props: PickerProps) {
  const button = omit(
    props,
    "class",
    "name",
    "open",
    "onOpenChange",
    "triggerRef",
    "label",
    "tooltip",
    "data-tooltip-detail",
    "data-tooltip-tone",
    "data-tooltip-overflow",
    "data-tooltip-overflow-text",
    "data-tooltip-overflow-detail",
    "applying",
    "applyingLabel",
    "applyingTooltip",
    "glyph",
    "spinnerSize",
    "trigger",
    "place",
    "haspopup",
    "popoverRole",
    "popoverLabel",
    "popoverClass",
    "children",
  );
  const applyingSlow = createDelayedPending(() => Boolean(props.applying), ACTION_PENDING_DELAY_MS);

  return (
    <ComposerPopover
      {...button}
      popoverName={props.name}
      triggerName={props.name}
      haspopup={props.haspopup ?? "listbox"}
      popoverRole={props.popoverRole}
      popoverLabel={props.popoverLabel}
      open={props.open}
      onOpenChange={props.onOpenChange}
      triggerRef={props.triggerRef}
      class={`${props.class ?? ""} ${applyingSlow() ? styles.triggerApplying : ""}`}
      aria-busy={applyingSlow() ? "true" : undefined}
      aria-label={applyingSlow() ? props.applyingLabel : props.label}
      data-tooltip={applyingSlow() ? props.applyingTooltip : props.tooltip}
      data-tooltip-detail={applyingSlow() ? undefined : props["data-tooltip-detail"]}
      data-tooltip-tone={applyingSlow() ? undefined : props["data-tooltip-tone"]}
      data-tooltip-overflow={applyingSlow() ? undefined : props["data-tooltip-overflow"]}
      data-tooltip-overflow-text={applyingSlow() ? undefined : props["data-tooltip-overflow-text"]}
      data-tooltip-overflow-detail={
        applyingSlow() ? undefined : props["data-tooltip-overflow-detail"]
      }
      place={props.place}
      instantOpen
      initialFocus={SELECTED_OPTION_FIRST}
      popoverClass={props.popoverClass}
      trigger={
        <>
          <Show when={applyingSlow()} fallback={props.glyph}>
            <span class={styles.spinnerSlot}>
              <Spinner fade size={props.spinnerSize ?? 15} />
            </span>
          </Show>
          {props.trigger}
        </>
      }
    >
      {props.children}
    </ComposerPopover>
  );
}
