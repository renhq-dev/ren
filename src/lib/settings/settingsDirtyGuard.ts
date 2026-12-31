import { createSignal, onSettled } from "solid-js";
import { t } from "../i18n/runtime";
import type { DialogFooterConfirm } from "../interaction/dialog";

export type SettingsCloseGuard = (reason: "escape" | "close", departing?: boolean) => boolean;
export type RegisterCloseGuard = (guard: SettingsCloseGuard | null) => void;

export function useCloseGuard(register: RegisterCloseGuard, guard: SettingsCloseGuard) {
  onSettled(() => {
    register(guard);
    return () => register(null);
  });
}

export function usePageCloseGuard(
  register: RegisterCloseGuard,
  page: { isNested: () => boolean; back: () => void },
): RegisterCloseGuard {
  let child: SettingsCloseGuard | null = null;
  useCloseGuard(register, (reason, departing) => {
    if (!page.isNested()) return false;
    if (child?.(reason, departing)) return true;
    if (reason !== "escape") return false;
    page.back();
    return true;
  });
  return (guard) => {
    child = guard;
  };
}

export interface DirtyGuardInput {
  saving: () => boolean;
  dirty: () => boolean;
  back: () => void;
  close: () => void;
}

export function createDirtyGuard(input: DirtyGuardInput) {
  const [held, setHeldSignal] = createSignal<{ leave: () => void } | null>(null);
  let latestHeld: { leave: () => void } | null = null;
  const setHeld = (next: { leave: () => void } | null) => {
    latestHeld = next;
    setHeldSignal(next);
  };
  const keep = () => {
    setHeld(null);
  };

  const hold = (leave: () => void): boolean => {
    if (input.saving()) return true;
    if (!input.dirty()) return false;
    setHeld({ leave });
    return true;
  };

  const back = () => {
    if (!hold(input.back)) input.back();
  };

  const guard: SettingsCloseGuard = (reason) => {
    if (reason === "close") return hold(input.close);
    if (latestHeld && !input.saving()) keep();
    else back();
    return true;
  };

  const confirm = (): DialogFooterConfirm | null => {
    const pending = held();
    return pending
      ? discardChangesConfirm(keep, () => {
          keep();
          pending.leave();
        })
      : null;
  };

  return { back, guard, hold, keep, confirming: () => held() !== null, confirm };
}

export function discardChangesConfirm(
  onKeep: () => void,
  onConfirm: () => void,
): DialogFooterConfirm {
  return {
    prompt: t("settings.dirtyGuard.prompt"),
    keepLabel: t("settings.dirtyGuard.keepEditing"),
    confirmLabel: t("settings.dirtyGuard.discard"),
    onKeep,
    onConfirm,
  };
}
