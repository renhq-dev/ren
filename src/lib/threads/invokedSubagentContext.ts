import { createContext, type Accessor } from "solid-js";
import type { HarnessSubagentInfo } from "../daemon/daemon";
import type { HostId } from "../daemon/hostRef";
import type { HarnessScope } from "../harnesses/harnessScopeContext";

export interface InvokedSubagents extends Partial<HarnessScope> {
  catalogForHost?: (hostId: HostId | null) => ReturnType<HarnessScope["catalog"]>;
  forThread: (threadId: string) => readonly HarnessSubagentInfo[];
  open: (
    subagentId: string,
    returnFocusEl: HTMLElement,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
}

export function invokedSubagentsForStage(app: {
  presentedId: Accessor<string | null>;
  presentedScope: Required<HarnessScope>;
  peek: { threadId: Accessor<string | null> };
  harnessSubagents: Pick<InvokedSubagents, "forThread">;
  rightSidebarActions: { onOpenSubagent: InvokedSubagents["open"] };
}): InvokedSubagents {
  return {
    forThread: (threadId) =>
      threadId === app.presentedId() || threadId === app.peek.threadId()
        ? app.harnessSubagents.forThread(threadId)
        : [],
    open: app.rightSidebarActions.onOpenSubagent,
    catalog: app.presentedScope.catalog,
    alternateAccounts: app.presentedScope.alternateAccounts,
  };
}

export const InvokedSubagentContext = createContext<InvokedSubagents | null>(null);
