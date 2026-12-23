import type { PluginServerContext } from "@ren/plugin/server";
import { modelFamily } from "@ren/protocol/ren/model-family";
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

  server.handle(getRpc, () => readInstructions(file));
  server.handle(updateRpc, (change) => update(change));
  server.handle(appliedRpc, ({ threadId }) => readAppliedOpen(threadId, appliedFile));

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
