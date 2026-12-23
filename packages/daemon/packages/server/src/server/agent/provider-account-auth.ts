import { stat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProviderAuthStatus } from "@ren/protocol/agent-types";
import { execCommand } from "../../utils/spawn.js";
import { isWrapperLaunch } from "@ren/plugin/server/usage";
import {
  buildProviderUsageLaunch,
  createProviderEnv,
  createProviderEnvSpec,
  type ProviderRuntimeSettings,
} from "./provider-launch-config.js";

const AUTH_STATUS_TIMEOUT_MS = 10_000;

const CLAUDE_ISOLATING_FLAGS = ["--settings", "--setting-sources", "--bare"] as const;

const CODEX_ISOLATING_FLAGS = [
  "-c",
  "--config",
  "-p",
  "--profile",
  "--oss",
  "--local-provider",
  "--remote",
  "--remote-auth-token-env",
  "--startup-sign-out",
] as const;

function hasNonEmpty(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function isEnabledFlag(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes";
}

function targetsForeignAccountEndpoint(
  baseProvider: string,
  env: Readonly<Record<string, string | undefined>>,
  launch: { command: string; args: string[] },
): boolean {
  if (baseProvider === "claude") {
    if (isWrapperLaunch({ launch, expectedBinary: "claude", isolatingFlags: CLAUDE_ISOLATING_FLAGS }))
      return true;
    if (
      hasNonEmpty(env.CLAUDE_CODE_OAUTH_TOKEN) ||
      hasNonEmpty(env.ANTHROPIC_API_KEY) ||
      hasNonEmpty(env.ANTHROPIC_AUTH_TOKEN)
    )
      return true;
    const baseUrl = env.ANTHROPIC_BASE_URL?.trim().replace(/\/+$/, "").toLowerCase();
    return (
      isEnabledFlag(env.CLAUDE_CODE_USE_BEDROCK) ||
      isEnabledFlag(env.CLAUDE_CODE_USE_VERTEX) ||
      isEnabledFlag(env.CLAUDE_CODE_USE_FOUNDRY) ||
      (Boolean(baseUrl) && baseUrl !== "https://api.anthropic.com")
    );
  }
  if (baseProvider === "codex") {
    if (isWrapperLaunch({ launch, expectedBinary: "codex", isolatingFlags: CODEX_ISOLATING_FLAGS }))
      return true;
    return (
      hasNonEmpty(env.CODEX_API_KEY) ||
      hasNonEmpty(env.CODEX_ACCESS_TOKEN) ||
      hasNonEmpty(env.OPENAI_BASE_URL)
    );
  }
  return false;
}

interface AccountAuthProbe {
  /** The variable that gives an extra account its own login directory. */
  homeKey: string;
  args: readonly string[];
  /** Whether a login cannot exist in the directory, known without running the CLI. */
  isMissingLogin?(home: string): Promise<boolean>;
  /** Whether the directory is set up to work without the login the CLI reports on. */
  worksWithoutLogin?(home: string): Promise<boolean>;
  parse(output: string): ProviderAuthStatus | undefined;
}

const probes: Readonly<Record<string, AccountAuthProbe>> = {
  claude: {
    homeKey: "CLAUDE_CONFIG_DIR",
    args: ["auth", "status"],
    parse: (output) => {
      const loggedIn = /"loggedIn"\s*:\s*(true|false)/.exec(output)?.[1];
      if (loggedIn === undefined) return undefined;
      return loggedIn === "true" ? "ready" : "not_signed_in";
    },
  },
  codex: {
    homeKey: "CODEX_HOME",
    args: ["login", "status"],
    // Codex refuses to start with a directory that does not exist, so nothing can be signed in there.
    isMissingLogin: async (home) =>
      !(await stat(home).then(
        (entry) => entry.isDirectory(),
        (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
      )),
    worksWithoutLogin: async (home) => {
      const config = await readFile(join(home, "config.toml"), "utf8").catch(() => "");
      return /^\s*(model_provider|oss_provider)\s*=/m.test(config);
    },
    parse: (output) => {
      if (/^\s*not logged in\b/im.test(output)) return "not_signed_in";
      return /^\s*logged in\b/im.test(output) ? "ready" : undefined;
    },
  },
};

async function readCommandOutput(
  command: string,
  args: readonly string[],
  options: { runtimeSettings: ProviderRuntimeSettings; signal?: AbortSignal },
): Promise<string> {
  try {
    const { stdout, stderr } = await execCommand(command, [...args], {
      ...createProviderEnvSpec({ runtimeSettings: options.runtimeSettings }),
      timeout: AUTH_STATUS_TIMEOUT_MS,
      signal: options.signal,
    });
    return `${stdout}\n${stderr}`;
  } catch (error) {
    // Both CLIs exit with 1 when signed out and still print the answer.
    const { stdout, stderr } = error as { stdout?: unknown; stderr?: unknown };
    return [stdout, stderr].filter((text) => typeof text === "string").join("\n");
  }
}

/**
 * Whether an extra Claude or Codex account is signed in, as its own CLI reports it. Undefined for
 * every other provider, for one that authenticates another way, and when the CLI gives no answer.
 */
export async function readProviderAccountAuth(options: {
  baseProvider: string;
  runtimeSettings: ProviderRuntimeSettings | undefined;
  signal?: AbortSignal;
}): Promise<ProviderAuthStatus | undefined> {
  const { baseProvider, runtimeSettings, signal } = options;
  const probe = Object.hasOwn(probes, baseProvider) ? probes[baseProvider] : undefined;
  const home = probe && runtimeSettings?.env?.[probe.homeKey]?.trim();
  if (!probe || !runtimeSettings || !home) return undefined;
  const env = createProviderEnv({ baseEnv: process.env, runtimeSettings });
  const { command, args } = buildProviderUsageLaunch(baseProvider, runtimeSettings, env);
  if (targetsForeignAccountEndpoint(baseProvider, env, { command, args })) return undefined;
  if (await probe.isMissingLogin?.(home)) return "not_signed_in";
  const status = probe.parse(
    await readCommandOutput(command, [...args, ...probe.args], { runtimeSettings, signal }),
  );
  if (status === "not_signed_in" && (await probe.worksWithoutLogin?.(home))) return undefined;
  return status;
}
