import type { RenApi } from "@ren/client";
import type { PluginSessionOpenRequest } from "@ren/plugin/server";
import {
  resolveLayers,
  type AppliedOpen,
  type InstructionsFile,
  type ModelFamilyRef,
} from "@ren/protocol/ren/instructions";

export const LOG_PREFIX = "[ren-instructions]";
const LOOKUP_TIMEOUT_MS = 1500;

export interface OpenDeps {
  readInstructions: () => Promise<InstructionsFile>;
  recordOpen: (threadId: string, open: AppliedOpen) => Promise<void>;
  familyOf: (model: string) => ModelFamilyRef | null;
  now: () => string;
  log?: (message: string, error?: unknown) => void;
}

function withTimeout<T>(promise: Promise<T>, ms = LOOKUP_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Timed out")), ms);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
}

async function parentHarness(ren: RenApi, provider: string): Promise<string> {
  try {
    const { config } = await withTimeout(ren.config.get());
    const entry = (config as { providers?: Record<string, { extends?: unknown }> }).providers?.[
      provider
    ];
    return typeof entry?.extends === "string" && entry.extends ? entry.extends : provider;
  } catch {
    return provider;
  }
}

async function defaultModel(ren: RenApi, provider: string, cwd: string): Promise<string | null> {
  try {
    const snapshot = await withTimeout(ren.providers.snapshot({ cwd }));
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
    if (
      request.background ||
      request.internal ||
      request.purpose !== "interactive" ||
      !request.capabilities.appendSystemPrompt
    ) {
      return undefined;
    }
    try {
      const at = deps.now();
      const [file, harness, model] = await Promise.all([
        deps.readInstructions(),
        parentHarness(ren, request.provider),
        request.model ?? defaultModel(ren, request.provider, request.cwd),
      ]);
      await deps
        .recordOpen(request.agentId, { provider: request.provider, at })
        .catch((error: unknown) =>
          deps.log?.(`Couldn't record the open of ${request.agentId}`, error),
        );
      const layers = resolveLayers(file, harness, model, deps.familyOf);
      if (layers.length === 0) return undefined;
      return {
        ...request,
        appendSystemPrompt: [
          ...(request.appendSystemPrompt ?? []),
          ...layers.map((layer) => layer.text),
        ],
      };
    } catch (error) {
      deps.log?.(`Skipped instructions for ${request.agentId}`, error);
      return undefined;
    }
  };
}
