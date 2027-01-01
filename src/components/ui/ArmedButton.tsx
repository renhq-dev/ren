import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, omit, onSettled, Show, untrack, type Accessor } from "solid-js";
import type { ArmConfirm } from "../../lib/interaction/confirm";
import {
  announcePolite,
  clearPoliteAnnouncement,
  primePoliteAnnouncement,
} from "../../lib/interaction/liveAnnouncement";
import { createEnterPhase } from "../../lib/motion/presence";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { createSwapState } from "../../lib/motion/copyIcon";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import { Button, type ButtonProps } from "./Button";
import buttonStyles from "./Button.module.css";
import { Spinner } from "./Spinner";
import styles from "./ArmedButton.module.css";

export function useArmAnnouncement(armed: Accessor<boolean>, label: Accessor<string>): void {
  const announcementOwner = Symbol();
  onSettled(() => {
    primePoliteAnnouncement();
    return () => clearPoliteAnnouncement(announcementOwner);
  });
  let wasArmed = untrack(armed);
  createEffect(
    armed,
    (isNowArmed) => {
      const prev = wasArmed;
      wasArmed = isNowArmed;
      if (isNowArmed && !prev) {
        const message = untrack(label);
        if (message) announcePolite(message, announcementOwner);
      } else if (!isNowArmed && prev) {
        clearPoliteAnnouncement(announcementOwner);
      }
    },
    { defer: true },
  );
}

function forwardKeyDown(
  handler: JSX.EventHandlerUnion<HTMLButtonElement, KeyboardEvent> | undefined,
  e: KeyboardEvent & { currentTarget: HTMLButtonElement; target: Element },
): void {
  if (typeof handler === "function") handler(e);
  else if (Array.isArray(handler)) handler[0](handler[1], e);
}

function SwapGhost(props: { text: string; leaving: boolean }) {
  const started = createEnterPhase({
    mounted: () => true,
    visible: () => props.leaving,
    immediate: () => false,
  });
  return (
    <span
      class={styles.swapGhost}
      data-prev={props.text}
      data-leaving={started() ? "true" : "false"}
      aria-hidden="true"
    />
  );
}

export interface CompactArmedButtonProps extends Omit<BaseButtonProps, "children"> {
  "data-tooltip"?: string | undefined;
  armed: boolean;
  pending?: boolean | undefined;
  busy?: boolean;
  announce?: boolean;
  icon: JSX.Element;
  confirmLabel: string;
  spinnerSize?: number;
}

export function CompactArmedButton(props: CompactArmedButtonProps) {
  const rest = omit(
    props,
    "armed",
    "pending",
    "busy",
    "announce",
    "icon",
    "confirmLabel",
    "spinnerSize",
    "class",
    "aria-busy",
    "data-tooltip",
    "data-tooltip-detail",
    "data-tooltip-tone",
    "onKeyDown",
  );
  const isArmed = () => props.armed;
  const isPending = () => Boolean(props.pending);
  const busy = () => Boolean(props.busy) || isPending() || props["aria-busy"] === "true";
  const hideTooltip = createMemo(() => isArmed() || busy());
  const armedState = createSwapState(isArmed);
  const unarmedState = createSwapState(() => !isArmed());
  const pendingState = createSwapState(isPending);
  const swapping = () => isArmed() && unarmedState.engaged();

  useArmAnnouncement(
    () => props.announce !== false && isArmed() && !busy(),
    () => props.confirmLabel,
  );

  return (
    <BaseButton
      {...rest}
      data-tooltip={hideTooltip() ? undefined : props["data-tooltip"]}
      data-tooltip-detail={hideTooltip() ? undefined : props["data-tooltip-detail"]}
      data-tooltip-tone={hideTooltip() ? undefined : props["data-tooltip-tone"]}
      aria-busy={busy() ? "true" : props["aria-busy"]}
      class={[
        styles.compact,
        isArmed() && styles.armed,
        isPending() && buttonStyles.covered,
        props.class,
      ]}
      onKeyDown={(e) => {
        if (blockRepeatedEnter(e)) return;
        forwardKeyDown(props.onKeyDown, e);
      }}
    >
      <span class={`${buttonStyles.label} ${styles.swapWrap}`}>
        <Show when={!isArmed() || unarmedState.engaged()}>
          <span
            class={`${styles.swapLayer} ${isArmed() ? styles.swapOverlay : ""}`}
            data-engaged={isArmed() ? "true" : undefined}
            data-shown={isArmed() ? "false" : "true"}
            aria-hidden={isArmed() ? "true" : undefined}
          >
            {props.icon}
          </span>
        </Show>
        <Show when={isArmed()}>
          <span
            class={styles.swapLayer}
            data-engaged={swapping() || !armedState.shown() ? "true" : undefined}
            data-shown={armedState.shown() ? "true" : "false"}
          >
            {props.confirmLabel}
          </span>
        </Show>
      </span>
      <Show when={pendingState.engaged()}>
        <span
          class={buttonStyles.overlay}
          data-status={isPending() ? "pending" : undefined}
          data-shown={pendingState.shown() ? "true" : "false"}
          aria-hidden="true"
        >
          <Spinner size={props.spinnerSize ?? 11} inheritColor />
        </span>
      </Show>
    </BaseButton>
  );
}

export interface ArmedButtonProps extends Omit<
  ButtonProps,
  "variant" | "tone" | "size" | "done" | "icon" | "type" | "children" | "onClick" | "onBlur"
> {
  confirm: ArmConfirm;
  armKey: string;
  label: string;
  confirmLabel: string;
  confirmAriaLabel?: string | undefined;
  idleVariant?: "ghost" | "secondary" | undefined;
  acting?: boolean;
  icon?: JSX.Element;
  "data-tooltip"?: string | undefined;
  onImmediate?: (() => void) | undefined;
}

export function ArmedButton(props: ArmedButtonProps) {
  const rest = omit(
    props,
    "confirm",
    "armKey",
    "label",
    "confirmLabel",
    "confirmAriaLabel",
    "idleVariant",
    "acting",
    "icon",
    "onImmediate",
    "class",
    "pending",
    "aria-label",
    "data-tooltip",
    "onKeyDown",
  );
  const confirm = createMemo(() => props.confirm);
  const armKey = createMemo(() => props.armKey);
  const onImmediate = createMemo(() => props.onImmediate);
  const armed = createMemo(() => confirm().isArmed(armKey()));
  const asking = createMemo(() => armed() || Boolean(props.acting) || Boolean(props.pending));
  const armedState = createSwapState(asking);
  const unarmedState = createSwapState(() => !asking());
  const swapping = () => asking() && unarmedState.engaged();

  const armedAriaLabel = () => props.confirmAriaLabel ?? props.confirmLabel;

  useArmAnnouncement(() => armed() && !props.acting && !props.pending, armedAriaLabel);

  const handleClick = () => {
    const immediate = onImmediate();
    if (immediate && !asking()) {
      immediate();
      return;
    }
    confirm().press(armKey());
  };
  const handleBlur = (e: FocusEvent) => confirm().blur(e);
  const handleKeyDown: JSX.EventHandler<HTMLButtonElement, KeyboardEvent> = (e) => {
    if (blockRepeatedEnter(e)) return;
    forwardKeyDown(props.onKeyDown, e);
  };

  return (
    <Show
      when={"icon" in props}
      fallback={
        <Button
          {...rest}
          variant={asking() ? "danger" : (props.idleVariant ?? "ghost")}
          size="sm"
          pending={props.pending}
          class={props.class}
          aria-label={asking() ? armedAriaLabel() : props["aria-label"]}
          data-tooltip={asking() ? undefined : props["data-tooltip"]}
          data-tooltip-detail={asking() ? undefined : props["data-tooltip-detail"]}
          data-tooltip-tone={asking() ? undefined : props["data-tooltip-tone"]}
          data-arm={armKey()}
          data-armed={asking() ? "true" : undefined}
          onClick={handleClick}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
        >
          <span class={styles.swapWrap}>
            <Show when={!asking()}>
              <span class={styles.swapLayer} data-shown="true">
                {props.label}
              </span>
            </Show>
            <Show when={asking()}>
              <span
                class={styles.swapLayer}
                data-engaged={swapping() || !armedState.shown() ? "true" : undefined}
                data-shown={armedState.shown() ? "true" : "false"}
              >
                {props.confirmLabel}
              </span>
            </Show>
            <Show when={asking() && unarmedState.engaged()}>
              <SwapGhost text={props.label} leaving={!unarmedState.shown()} />
            </Show>
          </span>
        </Button>
      }
    >
      <CompactArmedButton
        {...rest}
        armed={asking()}
        pending={props.pending}
        announce={false}
        icon={props.icon}
        confirmLabel={props.confirmLabel}
        class={props.class}
        aria-label={asking() ? armedAriaLabel() : (props["aria-label"] ?? props.label)}
        data-tooltip={props["data-tooltip"] ?? props.label}
        data-arm={armKey()}
        data-armed={asking() ? "true" : undefined}
        onClick={handleClick}
        onBlur={handleBlur}
        onKeyDown={props.onKeyDown}
      />
    </Show>
  );
}
