import { createContext, createSignal, Show, splitProps, useContext, type JSX } from "solid-js";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { SELECTED_OPTION_FIRST } from "../../lib/interaction/menuKeys";
import { ACTION_PENDING_DELAY_MS, createDelayedPending } from "../../lib/pending";
import { createAnchoredPlacer, type Place } from "../../lib/interaction/placement";
import { Button, type ButtonProps } from "../ui/Button";
import { Popover } from "../ui/Popover";
import { Spinner } from "../ui/Spinner";
import styles from "./Picker.module.css";

export const ComposerPopoverContext = createContext<
  (() => HTMLElement | null | undefined) | undefined
>(undefined);

export interface ComposerPopoverProps extends Pick<
  ButtonProps,
  | "variant"
  | "tone"
  | "size"
  | "icon"
  | "class"
  | "disabled"
  | "pending"
  | "aria-busy"
  | "aria-label"
> {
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

const placePicker = createAnchoredPlacer({ side: "above", maxHeight: 480 });

export function ComposerPopover(props: ComposerPopoverProps) {
  const [local, button] = splitProps(props, [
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
  ]);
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
          local.triggerRef?.(el);
        }}
        class={`${styles.focusGhost} ${local.class ?? ""}`}
        onMouseDown={(e) => {
          if (local.open) e.preventDefault();
        }}
        onClick={(e) => {
          if (!local.open) setOpenedByKeyboard(isKeyboardActivation(e));
          local.onOpenChange(!local.open);
        }}
        aria-expanded={local.open}
        aria-haspopup={local.haspopup ?? "dialog"}
        data-picker-trigger={local.triggerName}
      >
        {local.trigger}
      </Button>

      <Popover
        when={local.open}
        anchor={() => triggerEl}
        returnFocus={returnFocus ? () => returnFocus() ?? triggerEl : undefined}
        place={local.place ?? placePicker}
        byKeyboard={openedByKeyboard()}
        motion={openedByKeyboard() ? "none" : undefined}
        instantOpen={local.instantOpen}
        onClose={() => local.onOpenChange(false)}
        initialFocus={local.initialFocus}
        class={local.popoverClass}
        role={local.popoverRole}
        aria-label={local.popoverLabel}
        data-picker-popover={local.popoverName}
      >
        {() => local.children}
      </Popover>
    </>
  );
}

interface PickerProps extends Pick<
  ButtonProps,
  "variant" | "tone" | "icon" | "class" | "disabled"
> {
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
  const [local, button] = splitProps(props, [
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
  ]);
  const applyingSlow = createDelayedPending(() => Boolean(local.applying), ACTION_PENDING_DELAY_MS);

  return (
    <ComposerPopover
      {...button}
      popoverName={local.name}
      triggerName={local.name}
      haspopup={local.haspopup ?? "listbox"}
      popoverRole={local.popoverRole}
      popoverLabel={local.popoverLabel}
      open={local.open}
      onOpenChange={local.onOpenChange}
      triggerRef={local.triggerRef}
      class={`${local.class ?? ""} ${applyingSlow() ? styles.triggerApplying : ""}`}
      aria-busy={applyingSlow() || undefined}
      aria-label={applyingSlow() ? local.applyingLabel : local.label}
      data-tooltip={applyingSlow() ? local.applyingTooltip : local.tooltip}
      data-tooltip-detail={local.applying ? undefined : local["data-tooltip-detail"]}
      data-tooltip-tone={local.applying ? undefined : local["data-tooltip-tone"]}
      data-tooltip-overflow={applyingSlow() ? undefined : local["data-tooltip-overflow"]}
      data-tooltip-overflow-text={local.applying ? undefined : local["data-tooltip-overflow-text"]}
      data-tooltip-overflow-detail={
        local.applying ? undefined : local["data-tooltip-overflow-detail"]
      }
      place={local.place}
      instantOpen
      initialFocus={SELECTED_OPTION_FIRST}
      popoverClass={local.popoverClass}
      trigger={
        <>
          <Show when={applyingSlow()} fallback={local.glyph}>
            <span class={styles.spinnerSlot}>
              <Spinner fade size={local.spinnerSize ?? 15} />
            </span>
          </Show>
          {local.trigger}
        </>
      }
    >
      {local.children}
    </ComposerPopover>
  );
}
