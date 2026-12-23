import { createSignal } from "solid-js";

interface StepsGroupOpenState {
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
}

export function createStepsGroupOpenState(): StepsGroupOpenState {
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  return {
    isOpen: (key) => opened().has(key),
    toggle: (key) =>
      setOpened((prev) => {
        const next = new Set(prev);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  };
}

export const stepsGroupOpen = createStepsGroupOpenState();
