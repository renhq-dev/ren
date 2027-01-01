import { createContext, type Accessor } from "solid-js";
import type { PrWatchStore } from "./prWatchStore";

export const DEFAULT_PR_WATCH: Accessor<PrWatchStore | null> = () => null;
export const PrWatchContext = createContext<Accessor<PrWatchStore | null>>(DEFAULT_PR_WATCH);
