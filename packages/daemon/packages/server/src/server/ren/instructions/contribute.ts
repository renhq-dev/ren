import type { PluginServerContext } from "@ren/plugin/server";
import { INSTRUCTIONS_PLUGIN_ID } from "@ren/protocol/ren/instructions";
import { modelFamily } from "@ren/protocol/ren/model-family";
import { handleRenRpcs, renRpc } from "../rpc.js";
import {
  appliedOpensFile,
  createInstructionsWriter,
  createOpenRecorder,
  instructionsFile,
  readAppliedOpen,
  readInstructions,
} from "./files.js";
import { createOpenHook, LOG_PREFIX } from "./open.js";
import { appliedRpc, getRpc, updateRpc } from "./rpc.js";

export function contributeInstructions(server: PluginServerContext) {
  const file = instructionsFile();
  const appliedFile = appliedOpensFile();
  const update = createInstructionsWriter(file);

  handleRenRpcs(server, INSTRUCTIONS_PLUGIN_ID, {
    get: renRpc(getRpc, () => readInstructions(file)),
    update: renRpc(updateRpc, (change) => update(change)),
    applied: renRpc(appliedRpc, ({ threadId }) => readAppliedOpen(threadId, appliedFile)),
  });

  return server.addHook(
    "agent.open.before",
    createOpenHook({
      readInstructions: () => readInstructions(file),
      recordOpen: createOpenRecorder(appliedFile),
      familyOf: modelFamily,
      now: () => new Date().toISOString(),
      log: (message, error) => console.error(`${LOG_PREFIX} ${message}:`, error),
    }),
  );
}
