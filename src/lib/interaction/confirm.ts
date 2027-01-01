import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import { haptic } from "../platform/platform";
import { isImeKeyEvent } from "./inputGuards";
import { closedTooltip } from "./tooltip";

export const DEFAULT_ARM_TIMEOUT_MS = 4000;

const cancelledArmEscapes = new WeakSet<KeyboardEvent>();

interface ArmConfirmOptions<K extends string> {
  targetKey?: Accessor<K | null>;
  isValid?: (key: K) => boolean;
  resetKey?: Accessor<string | boolean | null>;
  onConfirm: (key: K) => void | Promise<void>;
  onCancel?: (key: K) => void;
  timeoutMs?: number;
}

export type ArmConfirm = ReturnType<typeof createArmConfirm>;

function hasClosest(
  target: EventTarget | null | undefined,
): target is EventTarget & Pick<Element, "closest"> {
  return !!target && "closest" in target && typeof target.closest === "function";
}

export function createArmConfirm<K extends string = string>(options: ArmConfirmOptions<K>) {
  let currentArmedKey: K | null = null;
  const currentTarget = createMemo(() => options.targetKey?.() ?? null);
  const resetKey = createMemo(options.resetKey ?? currentTarget);
  type ArmRequest = { key: K };
  const [request, setRequest] = createSignal<ArmRequest | null>((prev) => {
    const next = resetKey();
    return !options.resetKey && prev?.key === next ? prev : null;
  });
  const armState = createMemo<{ request: ArmRequest; valid: boolean } | null>((prev) => {
    const next = request();
    if (!next) return null;
    if (prev?.request === next && !prev.valid) return prev;
    return { request: next, valid: options.isValid?.(next.key) ?? true };
  });
  const armedKey = createMemo(() => {
    const state = armState();
    return state?.valid ? state.request.key : null;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pressingArmed = false;

  const isArmedTarget = (node: EventTarget | null | undefined) =>
    hasClosest(node) && node.closest<HTMLElement>("[data-arm]")?.dataset.arm === currentArmedKey;

  const releasePress = () => {
    pressingArmed = false;
    document.removeEventListener("pointerup", releasePress, true);
    document.removeEventListener("pointercancel", releasePress, true);
  };
  const onPointerDown = (e: PointerEvent) => {
    pressingArmed = isArmedTarget(e.target);
    if (!pressingArmed) {
      disarm();
      return;
    }
    document.addEventListener("pointerup", releasePress, true);
    document.addEventListener("pointercancel", releasePress, true);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (isImeKeyEvent(e)) return;
    if (e.key === "Enter") {
      if (!e.repeat) return;
      if (
        !hasClosest(e.target) ||
        isArmedTarget(e.target) ||
        isArmedTarget(document.activeElement)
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
    const focusedArmed = isArmedTarget(document.activeElement);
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
    setRequest(null);
  };

  createEffect(armState, (state) => {
    if (!state?.valid && currentArmedKey !== null) clearListeners();
  });
  onCleanup(clearListeners);

  const arm = (key: K) => {
    disarm();
    currentArmedKey = key;
    setRequest({ key });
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
      if (!pressingArmed && !isArmedTarget(e?.relatedTarget)) disarm();
    },
  };
}
