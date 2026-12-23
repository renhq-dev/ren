import { createContext, type Accessor } from "solid-js";
import type { PrWatchStore } from "./prWatchStore";

export const PrWatchContext = createContext<Accessor<PrWatchStore | null>>(() => null);
