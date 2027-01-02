import { createContext } from "solid-js";

export const SettingsOfflinePaneContext = createContext<(() => () => void) | null>(null);
