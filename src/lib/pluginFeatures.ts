import type { HostKey } from "./daemon/hostRef";
import { createContext, type Accessor } from "solid-js";
import type { PrWatchStore } from "./prWatch/prWatchStore";
import type { InstructionsStore } from "./settings/instructionsStore";
import type { SwarmStore } from "./swarm/swarmStore";
import type { InvokedSubagents } from "./threads/invokedSubagentContext";
import type { WorkflowStore } from "./workflows/workflowStore";

interface PluginFeatures {
  swarms: SwarmStore | null;
  workflows: {
    store: Accessor<WorkflowStore | null>;
    reveal: (thread: string, id: HostKey) => void;
    target: Accessor<{ thread: string; id: string } | null>;
    clear: () => void;
  };
  prWatch: Accessor<PrWatchStore | null>;
  instructions: InstructionsStore | null;
  invokedSubagents: InvokedSubagents | null;
}

export const defaultPluginFeatures: PluginFeatures = {
  swarms: null,
  workflows: { store: () => null, reveal: () => {}, target: () => null, clear: () => {} },
  prWatch: () => null,
  instructions: null,
  invokedSubagents: null,
};

export const PluginFeaturesContext = createContext(defaultPluginFeatures);
