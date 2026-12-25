import { createStore } from "solid-js/store";

interface StepsGroupOpenState {
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
}

export function createStepsGroupOpenState(): StepsGroupOpenState {
  const [opened, setOpened] = createStore<Record<string, boolean | undefined>>({});
  return {
    isOpen: (key) => Boolean(opened[key]),
    toggle: (key) => setOpened(key, (prev) => !prev),
  };
}

export const stepsGroupOpen = createStepsGroupOpenState();
