import type { RenApi } from "@ren/client";
import type { PluginSessionOpenRequest } from "@ren/plugin/server";
import {
  resolveLayers,
  type AppliedOpen,
  type InstructionsFile,
  type ModelFamilyRef,
} from "@ren/protocol/ren/instructions";
import { withTimeout } from "../../../utils/promise-timeout.js";

export const LOG_PREFIX = "[ren-instructions]";
const LOOKUP_TIMEOUT_MS = 1500;

export interface OpenDeps {
  readInstructions: () => Promise<InstructionsFile>;
  recordOpen: (threadId: string, open: AppliedOpen) => Promise<void>;
  parentHarness?: (provider: string) => string;
  extraNudges?: ReadonlyArray<(request: PluginSessionOpenRequest) => string | null>;
  familyOf: (model: string) => ModelFamilyRef | null;
  now: () => string;
  log?: (message: string, error?: unknown) => void;
}

async function defaultModel(ren: RenApi, provider: string, cwd: string): Promise<string | null> {
  try {
    const snapshot = await withTimeout(
      ren.providers.snapshot({ cwd }),
      LOOKUP_TIMEOUT_MS,
      "Timed out",
    );
    const models = snapshot.entries.find((entry) => entry.provider === provider)?.models ?? [];
    return (models.find((model) => model.isDefault) ?? models.at(0))?.id ?? null;
  } catch {
    return null;
  }
}

export function createOpenHook(deps: OpenDeps) {
  return async (
    { request }: { request: PluginSessionOpenRequest },
    { ren }: { ren: RenApi },
  ): Promise<PluginSessionOpenRequest | undefined> => {
    const appended: string[] = [];

    if (
      !request.background &&
      !request.internal &&
      request.purpose === "interactive" &&
      request.capabilities.appendSystemPrompt
    ) {
      try {
        const at = deps.now();
        const harness = deps.parentHarness
          ? deps.parentHarness(request.provider)
          : request.provider;
        const [file, model] = await Promise.all([
          deps.readInstructions(),
          request.model ?? defaultModel(ren, request.provider, request.cwd),
        ]);
        await deps
          .recordOpen(request.agentId, { provider: request.provider, at })
          .catch((error: unknown) =>
            deps.log?.(`Couldn't record the open of ${request.agentId}`, error),
          );
        for (const layer of resolveLayers(file, harness, model, deps.familyOf)) {
          appended.push(layer.text);
        }
      } catch (error) {
        deps.log?.(`Skipped instructions for ${request.agentId}`, error);
      }
    }

    for (const nudge of deps.extraNudges ?? []) {
      const text = nudge(request);
      if (text) appended.push(text);
    }

    if (appended.length === 0) return undefined;
    return {
      ...request,
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...appended],
    };
  };
}
