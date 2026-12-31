import { createStore } from "solid-js";

interface StepsGroupOpenState {
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
}

export function createStepsGroupOpenState(): StepsGroupOpenState {
  const [opened, setOpened] = createStore<Record<string, boolean | undefined>>({});
  return {
    isOpen: (key) => Boolean(opened[key]),
    toggle: (key) =>
      setOpened((draft) => {
        draft[key] = !draft[key];
      }),
  };
}

export const stepsGroupOpen = createStepsGroupOpenState();
