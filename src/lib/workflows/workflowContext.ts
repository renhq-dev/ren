import { createContext, type Accessor } from "solid-js";
import type { WorkflowStore } from "./workflowStore";

export const WorkflowContext = createContext<{
  store: Accessor<WorkflowStore | null>;
  reveal: (thread: string, id: string) => void;
  target: Accessor<{ thread: string; id: string } | null>;
  clear: () => void;
}>({ store: () => null, reveal: () => {}, target: () => null, clear: () => {} });
