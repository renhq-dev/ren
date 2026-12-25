import { createContext } from "solid-js";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import type { RegisteredAlternateAccount } from "../harnesses/accountRegistry";
import type { HarnessCatalogEntry } from "../harnesses/models";

export interface InvokedSubagents {
  forThread: (threadId: string) => readonly HarnessSubagentInfo[];
  open: (
    subagentId: string,
    returnFocusEl: HTMLElement,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  catalog?: () => readonly HarnessCatalogEntry[];
  alternateAccounts?: () => readonly RegisteredAlternateAccount[];
}

export const InvokedSubagentContext = createContext<InvokedSubagents | null>(null);
