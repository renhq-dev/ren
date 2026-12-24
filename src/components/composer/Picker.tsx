import { Show, splitProps, type JSX } from "solid-js";
import { SELECTED_OPTION_FIRST } from "../../lib/interaction/menuKeys";
import { ACTION_PENDING_DELAY_MS, createDelayedPending } from "../../lib/pending";
import { placePicker, type Place } from "../../lib/interaction/placement";
import { Button, type ButtonProps } from "../ui/Button";
import { Popover } from "../ui/Popover";
import { Spinner } from "../ui/Spinner";
import styles from "./Picker.module.css";

interface PickerProps extends Pick<
  ButtonProps,
  "variant" | "tone" | "bordered" | "icon" | "class" | "disabled"
> {
  name: "model" | "reasoning" | "permissions";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  tooltip: string;
  "data-tooltip-detail"?: string;
  "data-tooltip-tone"?: string;
  applying?: boolean;
  applyingLabel: string;
  applyingTooltip: string;
  glyph: JSX.Element;
  spinnerSize?: number;
  trigger: JSX.Element;
  place?: Place;
  popoverClass: string;
  children: JSX.Element;
}

export function Picker(props: PickerProps) {
  const [local, button] = splitProps(props, [
    "class",
    "name",
    "open",
    "onOpenChange",
    "label",
    "tooltip",
    "data-tooltip-detail",
    "data-tooltip-tone",
    "applying",
    "applyingLabel",
    "applyingTooltip",
    "glyph",
    "spinnerSize",
    "trigger",
    "place",
    "popoverClass",
    "children",
  ]);
  let triggerEl: HTMLButtonElement | undefined;
  const applyingSlow = createDelayedPending(() => Boolean(local.applying), ACTION_PENDING_DELAY_MS);

  return (
    <>
      <Button
        {...button}
        ref={(el) => {
          triggerEl = el;
        }}
        class={`${local.class ?? ""} ${applyingSlow() ? styles.triggerApplying : ""} ${local.open ? styles.triggerOpen : ""}`}
        onClick={() => local.onOpenChange(!local.open)}
        aria-expanded={local.open}
        aria-haspopup="listbox"
        aria-busy={applyingSlow() || undefined}
        aria-label={applyingSlow() ? local.applyingLabel : local.label}
        data-tooltip={applyingSlow() ? local.applyingTooltip : local.tooltip}
        data-tooltip-detail={local.applying ? undefined : local["data-tooltip-detail"]}
        data-tooltip-tone={local.applying ? undefined : local["data-tooltip-tone"]}
        data-picker-trigger={local.name}
      >
        <Show when={applyingSlow()} fallback={local.glyph}>
          <span class={styles.spinnerSlot}>
            <Spinner fade size={local.spinnerSize ?? 15} />
          </span>
        </Show>
        {local.trigger}
      </Button>

      <Popover
        when={local.open}
        anchor={() => triggerEl}
        place={local.place ?? placePicker}
        onClose={() => local.onOpenChange(false)}
        initialFocus={SELECTED_OPTION_FIRST}
        class={local.popoverClass}
        data-picker-popover={local.name}
      >
        {() => local.children}
      </Popover>
    </>
  );
}
