import {
  INSTRUCTIONS_PLUGIN_ID,
  MAX_INSTRUCTIONS,
  parseAppliedOpens,
  parseInstructionsFile,
  type AppliedOpen,
  type InstructionsChange,
  type InstructionsFile,
} from "@ren/protocol/ren/instructions";
import type {
  RenPluginRpcInput,
  RenPluginRpcMethod,
  RenPluginRpcOutput,
} from "@ren/protocol/ren/plugin-rpc";
import { invokeRenRpc, type DaemonRpcClient } from "../daemon/daemonRpc";

export interface InstructionsApi {
  load: () => Promise<InstructionsFile>;
  save: (change: InstructionsChange) => Promise<InstructionsFile>;
  applied: (threadId: string) => Promise<AppliedOpen | null>;
}

export function createInstructionsApi(client: () => DaemonRpcClient | null): InstructionsApi {
  const invoke = async <M extends RenPluginRpcMethod<typeof INSTRUCTIONS_PLUGIN_ID>>(
    method: M,
    input: RenPluginRpcInput<typeof INSTRUCTIONS_PLUGIN_ID, M>,
  ): Promise<RenPluginRpcOutput<typeof INSTRUCTIONS_PLUGIN_ID, M>> => {
    const host = client();
    if (!host) throw new Error("Not connected to this host.");
    return invokeRenRpc(host, INSTRUCTIONS_PLUGIN_ID, method, input);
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
