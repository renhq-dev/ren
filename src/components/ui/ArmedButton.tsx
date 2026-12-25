import {
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  splitProps,
  type Accessor,
  type JSX,
} from "solid-js";
import type { ArmConfirm } from "../../lib/interaction/confirm";
import { createEnterPhase } from "../../lib/interaction/dialog";
import { blockRepeatedEnter } from "../../lib/interaction/keyGuards";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import { Button, type ButtonProps } from "./Button";
import buttonStyles from "./Button.module.css";
import { Spinner } from "./Spinner";
import styles from "./ArmedButton.module.css";

let liveRegion: { el: HTMLSpanElement; refs: number; owner: symbol | null } | null = null;

function acquireArmLiveRegion(): () => void {
  if (typeof document === "undefined") return () => {};
  if (!liveRegion) {
    const el = document.createElement("span");
    el.className = styles.srOnly;
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    el.setAttribute("data-arm-live", "");
    document.body.append(el);
    liveRegion = { el, refs: 0, owner: null };
  } else if (!liveRegion.el.isConnected) {
    document.body.append(liveRegion.el);
  }
  liveRegion.refs += 1;
  return () => {
    if (!liveRegion) return;
    liveRegion.refs -= 1;
    if (liveRegion.refs <= 0) {
      liveRegion.el.remove();
      liveRegion = null;
    }
  };
}

function announceArm(owner: symbol, message: string): void {
  if (!liveRegion) return;
  if (!liveRegion.el.isConnected && typeof document !== "undefined") {
    document.body.append(liveRegion.el);
  }
  liveRegion.owner = owner;
  liveRegion.el.textContent = message;
}

function clearArmAnnouncement(owner: symbol): void {
  if (!liveRegion || liveRegion.owner !== owner) return;
  liveRegion.owner = null;
  liveRegion.el.textContent = "";
}

export function useArmAnnouncement(armed: Accessor<boolean>, label: Accessor<string>): void {
  const announcementOwner = Symbol();
  onMount(() => {
    const release = acquireArmLiveRegion();
    onCleanup(() => {
      clearArmAnnouncement(announcementOwner);
      release();
    });
  });
  createEffect(
    on(
      armed,
      (isNowArmed, wasArmed) => {
        if (isNowArmed && !wasArmed) {
          const message = label();
          if (message) announceArm(announcementOwner, message);
        } else if (!isNowArmed && wasArmed) {
          clearArmAnnouncement(announcementOwner);
        }
      },
      { defer: true },
    ),
  );
}

function forwardKeyDown(
  handler: JSX.EventHandlerUnion<HTMLButtonElement, KeyboardEvent> | undefined,
  e: KeyboardEvent & { currentTarget: HTMLButtonElement; target: Element },
): void {
  if (typeof handler === "function") handler(e);
  else if (Array.isArray(handler)) handler[0](handler[1], e);
}

function SwapText(props: { animate: boolean; children: JSX.Element }) {
  const entered = createEnterPhase({
    mounted: () => true,
    visible: () => true,
    immediate: () => !props.animate,
  });
  return (
    <span
      class={`${styles.swapContent} ${props.animate ? styles.swap : ""}`}
      data-entered={entered() ? "true" : undefined}
    >
      {props.children}
    </span>
  );
}

export interface CompactArmedButtonProps extends Omit<BaseButtonProps, "children"> {
  armed: boolean;
  pending?: boolean;
  busy?: boolean;
  announce?: boolean;
  icon: JSX.Element;
  confirmLabel: string;
  spinnerSize?: number;
}

export function CompactArmedButton(props: CompactArmedButtonProps) {
  const [local, rest] = splitProps(props, [
    "armed",
    "pending",
    "busy",
    "announce",
    "icon",
    "confirmLabel",
    "spinnerSize",
    "class",
    "aria-busy",
    "onKeyDown",
  ]);
  const busy = () =>
    Boolean(local.busy) ||
    Boolean(local.pending) ||
    local["aria-busy"] === true ||
    local["aria-busy"] === "true";
  let initial = true;
  const [swapped, setSwapped] = createSignal(false);
  createRenderEffect(
    on(
      () => local.armed,
      () => {
        if (initial) {
          initial = false;
          return;
        }
        setSwapped(true);
      },
    ),
  );
  const pendingEntered = createEnterPhase({
    mounted: () => Boolean(local.pending),
    visible: () => Boolean(local.pending),
    immediate: () => false,
  });

  useArmAnnouncement(
    () => local.announce !== false && local.armed && !busy(),
    () => local.confirmLabel,
  );

  return (
    <BaseButton
      {...rest}
      aria-busy={busy() ? "true" : local["aria-busy"]}
      class={`${styles.compact} ${local.armed ? styles.armed : ""} ${local.pending ? buttonStyles.covered : ""} ${local.class ?? ""}`}
      onKeyDown={(e) => {
        if (blockRepeatedEnter(e)) return;
        forwardKeyDown(local.onKeyDown, e);
      }}
    >
      <span class={buttonStyles.label}>
        <Show when={local.armed} fallback={<SwapText animate={swapped()}>{local.icon}</SwapText>}>
          <SwapText animate={swapped()}>{local.confirmLabel}</SwapText>
        </Show>
      </span>
      <Show when={local.pending}>
        <span
          class={buttonStyles.overlay}
          data-status="pending"
          data-entered={pendingEntered() ? "true" : undefined}
          aria-hidden="true"
        >
          <Spinner size={local.spinnerSize ?? 11} inheritColor />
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
  acting?: boolean;
  icon?: JSX.Element;
  onImmediate?: () => void;
}

export function ArmedButton(props: ArmedButtonProps) {
  const [local, rest] = splitProps(props, [
    "confirm",
    "armKey",
    "label",
    "confirmLabel",
    "acting",
    "icon",
    "onImmediate",
    "class",
    "pending",
    "aria-label",
    "data-tooltip",
    "onKeyDown",
  ]);
  const confirm = createMemo(() => local.confirm);
  const armKey = createMemo(() => local.armKey);
  const onImmediate = createMemo(() => local.onImmediate);
  const armed = createMemo(() => confirm().isArmed(armKey()));
  const asking = createMemo(() => armed() || Boolean(local.acting) || Boolean(local.pending));
  let initial = true;
  const [swapped, setSwapped] = createSignal(false);
  createRenderEffect(
    on(asking, () => {
      if (initial) {
        initial = false;
        return;
      }
      setSwapped(true);
    }),
  );

  useArmAnnouncement(
    () => armed() && !local.acting && !local.pending,
    () => local.confirmLabel,
  );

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
    forwardKeyDown(local.onKeyDown, e);
  };

  return (
    <Show
      when={"icon" in local}
      fallback={
        <Button
          {...rest}
          variant={asking() ? "danger" : "ghost"}
          size="sm"
          pending={local.pending}
          class={local.class}
          aria-label={local["aria-label"]}
          data-tooltip={asking() ? undefined : local["data-tooltip"]}
          data-arm={armKey()}
          data-armed={asking() ? "true" : undefined}
          onClick={handleClick}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
        >
          <Show when={asking()} fallback={<SwapText animate={swapped()}>{local.label}</SwapText>}>
            <SwapText animate={swapped()}>{local.confirmLabel}</SwapText>
          </Show>
        </Button>
      }
    >
      <CompactArmedButton
        {...rest}
        armed={asking()}
        pending={local.pending}
        announce={false}
        icon={local.icon}
        confirmLabel={local.confirmLabel}
        class={local.class}
        aria-label={asking() ? local.confirmLabel : (local["aria-label"] ?? local.label)}
        data-tooltip={asking() ? undefined : (local["data-tooltip"] ?? local.label)}
        data-arm={armKey()}
        data-armed={asking() ? "true" : undefined}
        onClick={handleClick}
        onBlur={handleBlur}
        onKeyDown={local.onKeyDown}
      />
    </Show>
  );
}
