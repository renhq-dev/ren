import {
  INSTRUCTIONS_PLUGIN_ID,
  MAX_INSTRUCTIONS,
  parseAppliedOpens,
  parseInstructionsFile,
  type AppliedOpen,
  type InstructionsChange,
  type InstructionsFile,
} from "@ren/protocol/ren/instructions";
import { invokeRenRpc, type DaemonRpcClient } from "../daemon/daemonRpc";

export interface InstructionsApi {
  load: () => Promise<InstructionsFile>;
  save: (change: InstructionsChange) => Promise<InstructionsFile>;
  applied: (threadId: string) => Promise<AppliedOpen | null>;
}

export function createInstructionsApi(client: () => DaemonRpcClient | null): InstructionsApi {
  const connected = () => {
    const host = client();
    if (!host) throw new Error("Not connected to the primary host.");
    return host;
  };

  return {
    load: async () =>
      parseInstructionsFile(await invokeRenRpc(connected(), INSTRUCTIONS_PLUGIN_ID, "get", {})),
    save: async (change) => {
      if ("text" in change && change.text.length > MAX_INSTRUCTIONS) {
        throw new Error(
          `Keep instructions under ${MAX_INSTRUCTIONS.toLocaleString("en-US")} characters.`,
        );
      }
      return parseInstructionsFile(
        await invokeRenRpc(connected(), INSTRUCTIONS_PLUGIN_ID, "update", change),
      );
    },
    applied: async (threadId) => {
      const applied = await invokeRenRpc(connected(), INSTRUCTIONS_PLUGIN_ID, "applied", {
        threadId,
      });
      return applied ? (parseAppliedOpens({ [threadId]: applied })[threadId] ?? null) : null;
    },
  };
}
