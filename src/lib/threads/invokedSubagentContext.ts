import { createContext } from "solid-js";
import type { HarnessSubagentInfo } from "../daemon/daemon";

export interface InvokedSubagents {
  forThread: (threadId: string) => readonly HarnessSubagentInfo[];
  open: (subagentId: string, returnFocusEl: HTMLElement) => void;
}

export const InvokedSubagentContext = createContext<InvokedSubagents | null>(null);
