import type { PluginServerContext } from "@ren/plugin/server";
import { INSTRUCTIONS_PLUGIN_ID } from "@ren/protocol/ren/instructions";
import { modelFamily } from "@ren/protocol/ren/model-family";
import { EmptyRpcInputSchema, InstructionsFileSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { handleRenRpcs, handleStateSubscription } from "../rpc.js";
import type { SkillProviders } from "../skills/roots.js";
import { threadLinksPromptNudge } from "./thread-links.js";
import { visualsPromptNudge } from "../visuals/nudge.js";
import {
  appliedOpensFile,
  createInstructionsStore,
  createOpenRecorder,
  instructionsFile,
  readAppliedOpen,
} from "./files.js";
import { createOpenHook, LOG_PREFIX } from "./open.js";

interface InstructionsHost {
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
    const store = createInstructionsStore(file);

    handleRenRpcs(server, INSTRUCTIONS_PLUGIN_ID, {
      get: () => store.read(),
      update: (change) => store.update(change),
      applied: ({ threadId }) => readAppliedOpen(threadId, appliedFile),
    });
    handleStateSubscription(server, EmptyRpcInputSchema, InstructionsFileSchema, (_input, push) =>
      store.subscribe(push),
    );

    return server.addHook(
      "agent.open.before",
      createOpenHook({
        readInstructions: () => store.read(),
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
