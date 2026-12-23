import type { AgentOptionControl, ProviderOptions } from "@ren/protocol/agent-types";
import type { AgentDraftControls } from "../../agent/agent-sdk-types.js";

export interface ResolvedDraftControls extends AgentDraftControls {
  defaults: ProviderOptions;
}

export interface DraftOptions {
  enabled: ProviderOptions | undefined;
  disabled: ReadonlyMap<string, null | "off">;
}

export function splitDraftOptions(options: ProviderOptions | undefined): DraftOptions {
  const disabled = new Map<string, null | "off">();
  if (!options) return { enabled: undefined, disabled };
  const enabled: ProviderOptions = {};
  for (const [key, value] of Object.entries(options)) {
    if (value === null || value === "off") disabled.set(key, value);
    else enabled[key] = value;
  }
  return { enabled: Object.keys(enabled).length > 0 ? enabled : undefined, disabled };
}

function offValue(control: AgentOptionControl): boolean | string | undefined {
  if (control.type === "toggle") return false;
  const off =
    control.choices.find((choice) => choice.value === "off") ??
    control.choices.find((choice) => choice.label.trim().toLowerCase() === "off");
  return off?.value ?? control.defaultValue;
}

export function resolveDraftControls(input: {
  found: AgentDraftControls;
  draft: DraftOptions;
  hostDefaults: ProviderOptions;
}): ResolvedDraftControls {
  const { found, draft, hostDefaults } = input;
  const defaults: ProviderOptions = { ...found.options };
  for (const key of Object.keys(draft.enabled ?? {})) {
    if (key in hostDefaults) defaults[key] = hostDefaults[key];
    else delete defaults[key];
  }
  const options: ProviderOptions = { ...found.options };
  for (const [key, requested] of draft.disabled) {
    const control = found.controls.find((candidate) => candidate.key === key);
    const value = control ? offValue(control) : (requested ?? undefined);
    if (value === undefined) delete options[key];
    else options[key] = value;
  }
  return { controls: found.controls, options, defaults };
}
