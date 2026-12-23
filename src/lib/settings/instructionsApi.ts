import {
  MAX_INSTRUCTIONS,
  parseAppliedOpens,
  parseInstructionsFile,
  type AppliedOpen,
  type InstructionsChange,
  type InstructionsFile,
} from "@ren/protocol/ren/instructions";
import type { DaemonRpcClient } from "../daemon/daemonRpc";

const PLUGIN_ID = "ren-instructions";

export interface InstructionsApi {
  load: () => Promise<InstructionsFile>;
  save: (change: InstructionsChange) => Promise<InstructionsFile>;
  applied: (threadId: string) => Promise<AppliedOpen | null>;
}

export function createInstructionsApi(client: () => DaemonRpcClient | null): InstructionsApi {
  const invoke = async (method: string, input: unknown): Promise<unknown> => {
    const host = client();
    if (!host) throw new Error("Not connected to this host.");
    return host.invokePluginRpc(PLUGIN_ID, method, input);
  };

  return {
    load: async () => parseInstructionsFile(await invoke("get", {})),
    save: async (change) => {
      if ("text" in change && change.text.length > MAX_INSTRUCTIONS) {
        throw new Error(
          `Keep instructions under ${MAX_INSTRUCTIONS.toLocaleString("en-US")} characters.`,
        );
      }
      return parseInstructionsFile(await invoke("update", change));
    },
    applied: async (threadId) => {
      const applied = await invoke("applied", { threadId });
      return applied ? (parseAppliedOpens({ [threadId]: applied })[threadId] ?? null) : null;
    },
  };
}
