import type { AgentSessionConfig } from "../../agent/agent-sdk-types.js";
import { splitDraftOptions, type DraftOptions } from "./draft-options.js";

export function splitDraftConfig({ providerOptions, ...config }: AgentSessionConfig): {
  config: AgentSessionConfig;
  draft: DraftOptions;
} {
  const draft = splitDraftOptions(providerOptions);
  return {
    config: { ...config, ...(draft.enabled ? { providerOptions: draft.enabled } : {}) },
    draft,
  };
}
