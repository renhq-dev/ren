import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import { haptic } from "../platform/platform";
import { isImeKeyEvent } from "./inputGuards";
import { closedTooltip } from "./tooltip";

export const DEFAULT_ARM_TIMEOUT_MS = 4000;

const cancelledArmEscapes = new WeakSet<KeyboardEvent>();

interface ArmConfirmOptions {
  targetKey?: Accessor<string | null>;
  onConfirm: (key: string) => void | Promise<void>;
  onCancel?: (key: string) => void;
  timeoutMs?: number;
}

export type ArmConfirm = ReturnType<typeof createArmConfirm>;

export function createArmConfirm(options: ArmConfirmOptions) {
  let currentArmedKey: string | null = null;
  const [armedKey, setArmedKey] = createSignal<string | null>(null);
  const currentTarget = createMemo(() => options.targetKey?.() ?? null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pressingArmed = false;

  const updateArmedKey = (next: string | null) => {
    currentArmedKey = next;
    setArmedKey(next);
  };

  const releasePress = () => {
    pressingArmed = false;
    document.removeEventListener("pointerup", releasePress, true);
    document.removeEventListener("pointercancel", releasePress, true);
  };
  const onPointerDown = (e: PointerEvent) => {
    const pressed = (e.target as Element | null)?.closest<HTMLElement>("[data-arm]");
    pressingArmed = pressed?.dataset.arm === currentArmedKey;
    if (!pressingArmed) {
      disarm();
      return;
    }
    document.addEventListener("pointerup", releasePress, true);
    document.addEventListener("pointercancel", releasePress, true);
  };
  const isArmedTarget = (node: EventTarget | null, key: string | null) =>
    key !== null &&
    typeof (node as Element | null)?.closest === "function" &&
    (node as Element).closest<HTMLElement>("[data-arm]")?.dataset.arm === key;
  const onKeyDown = (e: KeyboardEvent) => {
    if (isImeKeyEvent(e)) return;
    if (e.key === "Enter") {
      if (!e.repeat) return;
      const key = currentArmedKey;
      const target = e.target as Element | null;
      if (
        typeof target?.closest !== "function" ||
        isArmedTarget(target, key) ||
        isArmedTarget(document.activeElement, key)
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    if (
      e.key !== "Escape" ||
      (e.defaultPrevented && !cancelledArmEscapes.has(e)) ||
      e.repeat ||
      closedTooltip(e)
    )
      return;
    cancelledArmEscapes.add(e);
    e.preventDefault();
    cancel();
  };
  const cancel = () => {
    const key = currentArmedKey;
    const focusedArmed = isArmedTarget(document.activeElement, key);
    disarm();
    if (key !== null && focusedArmed) options.onCancel?.(key);
  };
  const clearListeners = () => {
    clearTimeout(timer);
    releasePress();
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    currentArmedKey = null;
  };
  const disarm = () => {
    clearListeners();
    setArmedKey(null);
  };

  createEffect(
    currentTarget,
    (next) => {
      if (next !== currentArmedKey) disarm();
    },
    { defer: true },
  );
  onCleanup(clearListeners);

  const arm = (key: string) => {
    disarm();
    updateArmedKey(key);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    timer = setTimeout(cancel, options.timeoutMs ?? DEFAULT_ARM_TIMEOUT_MS);
  };

  return {
    armedKey,
    isArmed: (key = currentTarget()) => key !== null && armedKey() === key,
    press: (key = currentTarget()) => {
      if (key === null) return;
      if (currentArmedKey !== key) {
        haptic("select");
        arm(key);
        return;
      }
      disarm();
      haptic("confirm");
      void options.onConfirm(key);
    },
    arm,
    disarm,
    blur: (e?: FocusEvent) => {
      if (pressingArmed) return;
      const key = currentArmedKey;
      const next = e?.relatedTarget as Element | null | undefined;
      if (
        key !== null &&
        typeof next?.closest === "function" &&
        next.closest<HTMLElement>("[data-arm]")?.dataset.arm === key
      ) {
        return;
      }
      disarm();
    },
  };
}
