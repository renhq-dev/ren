import { focusFirstAvailable, pickNeighbor } from "../interaction/focusHandoff";
import { createAnimationFrames } from "../platform/clock";
import {
  createDirtyGuard,
  useCloseGuard,
  type RegisterCloseGuard,
  type SettingsCloseGuard,
} from "./settingsDirtyGuard";

export function createSettingsListFocus() {
  const frames = createAnimationFrames();
  let listScrollTop = 0;
  let editNeighborId: string | null = null;

  const saveScroll = (scrollEl: HTMLElement | undefined) => {
    listScrollTop = scrollEl?.scrollTop ?? 0;
  };

  const rememberNeighbor = (ids: readonly string[], id: string) => {
    editNeighborId = pickNeighbor(ids, ids.indexOf(id));
  };

  const takeNeighbor = (): string | null => {
    const neighbor = editNeighborId;
    editNeighborId = null;
    return neighbor;
  };

  const clearNeighbor = () => {
    editNeighborId = null;
  };

  const restoreFocus = (
    getScrollEl: () => HTMLElement | undefined,
    getTargets: () => readonly (HTMLElement | null | undefined)[],
  ) => {
    frames.replace(() => {
      const scrollEl = getScrollEl();
      if (scrollEl) scrollEl.scrollTop = listScrollTop;
      focusFirstAvailable(getTargets(), { reveal: true });
    });
  };

  return {
    frames,
    saveScroll,
    rememberNeighbor,
    takeNeighbor,
    clearNeighbor,
    restoreFocus,
  };
}

interface SettingsDirtyFormOptions {
  dirty: () => boolean;
  saving: () => boolean;
  back: () => void;
  close: () => void;
  registerCloseGuard: RegisterCloseGuard;
  onHold?: () => void;
}

export function createSettingsDirtyForm(options: SettingsDirtyFormOptions) {
  const leaving = createDirtyGuard({
    dirty: options.dirty,
    saving: options.saving,
    back: options.back,
    close: options.close,
  });

  let childGuard: SettingsCloseGuard | null = null;
  useCloseGuard(options.registerCloseGuard, (reason, departing) => {
    if (childGuard?.(reason, departing)) return true;
    const held = leaving.guard(reason, departing);
    if (held) options.onHold?.();
    return held;
  });

  const registerChildGuard: RegisterCloseGuard = (guard) => {
    childGuard = guard;
  };

  return {
    leaving,
    registerChildGuard,
  };
}
