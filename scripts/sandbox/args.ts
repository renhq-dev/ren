import {
  ONBOARDING_STATES,
  PRESET_NAMES,
  SERVER_MODES,
  TAILSCALE_STATES,
  type StartSandboxOptions,
} from "./types.ts";

export const SANDBOX_OPTIONS = {
  preset: { type: "string" },
  built: { type: "boolean", default: false },
  state: { type: "string" },
  tailscale: { type: "string" },
  "server-mode": { type: "string" },
} as const;

export const cliArgs = (argv: readonly string[]): string[] => argv.slice(argv[0] === "--" ? 1 : 0);

export function parseChoice<T extends string>(
  flag: string,
  value: string | undefined,
  choices: readonly T[],
): T | undefined {
  if (value === undefined) return undefined;
  const choice = choices.find((candidate) => candidate === value);
  if (!choice) throw new Error(`unknown ${flag} "${value}" (expected: ${choices.join(", ")})`);
  return choice;
}

export function readSandboxOptions(values: {
  preset?: string;
  built: boolean;
  state?: string;
  tailscale?: string;
  "server-mode"?: string;
}): Partial<StartSandboxOptions> {
  const preset = parseChoice("--preset", values.preset, PRESET_NAMES);
  const state = parseChoice("--state", values.state, ONBOARDING_STATES);
  const tailscale = parseChoice("--tailscale", values.tailscale, TAILSCALE_STATES);
  const serverMode = parseChoice("--server-mode", values["server-mode"], SERVER_MODES);
  return {
    built: values.built,
    ...(preset !== undefined ? { preset } : {}),
    ...(state !== undefined ? { state } : {}),
    ...(tailscale !== undefined ? { tailscale } : {}),
    ...(serverMode !== undefined ? { serverMode } : {}),
  };
}
