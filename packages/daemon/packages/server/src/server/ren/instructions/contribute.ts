import type { PluginServerContext } from "@ren/plugin/server";
import { INSTRUCTIONS_PLUGIN_ID } from "@ren/protocol/ren/instructions";
import { modelFamily } from "@ren/protocol/ren/model-family";
import { handleRenRpcs } from "../rpc.js";
import type { SkillProviders } from "../skills/roots.js";
import { threadLinksPromptNudge } from "../thread-links/contribute.js";
import { visualsPromptNudge } from "../visuals/contribute.js";
import {
  appliedOpensFile,
  createInstructionsWriter,
  createOpenRecorder,
  instructionsFile,
  readAppliedOpen,
  readInstructions,
} from "./files.js";
import { createOpenHook, LOG_PREFIX } from "./open.js";

export interface InstructionsHost {
  providers(): SkillProviders;
  isVisualsEnabled(): boolean;
}

function resolveParentHarness(providers: SkillProviders, provider: string): string {
  const entry = Object.hasOwn(providers, provider) ? providers[provider] : undefined;
  return typeof entry?.extends === "string" && entry.extends ? entry.extends : provider;
}

export function contributeInstructions(host: InstructionsHost) {
  return (server: PluginServerContext) => {
    const file = instructionsFile();
    const appliedFile = appliedOpensFile();
    const update = createInstructionsWriter(file);

    handleRenRpcs(server, INSTRUCTIONS_PLUGIN_ID, {
      get: () => readInstructions(file),
      update: (change) => update(change),
      applied: ({ threadId }) => readAppliedOpen(threadId, appliedFile),
    });

    return server.addHook(
      "agent.open.before",
      createOpenHook({
        readInstructions: () => readInstructions(file),
        recordOpen: createOpenRecorder(appliedFile),
        parentHarness: (provider) => resolveParentHarness(host.providers(), provider),
        extraNudges: [
          threadLinksPromptNudge,
          (request) => (host.isVisualsEnabled() ? visualsPromptNudge(request) : null),
        ],
        familyOf: modelFamily,
        now: () => new Date().toISOString(),
        log: (message, error) => console.error(`${LOG_PREFIX} ${message}:`, error),
      }),
    );
  };
}
