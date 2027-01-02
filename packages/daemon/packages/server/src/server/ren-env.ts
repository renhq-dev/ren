const REN_DAEMON_NODE_ENV = "REN_DAEMON_NODE_ENV";
const ELECTRON_RUN_AS_NODE = "ELECTRON_RUN_AS_NODE";
const WINDOWS_NO_DEFAULT_CWD_IN_EXE_PATH = "NoDefaultCurrentDirectoryInExePath";

const RUNTIME_CONTROL_ENV_KEYS = [
  REN_DAEMON_NODE_ENV,
  "REN_DAEMON_SUPERVISED",
  ELECTRON_RUN_AS_NODE,
  "ELECTRON_NO_ATTACH_CONSOLE",
  "ESBUILD_BINARY_PATH",
] as const;

export type RenNodeEnv = "development" | "production" | "test";
export type ProcessEnvRecord = Record<string, string | undefined>;
export type ExternalProcessEnv = NodeJS.ProcessEnv & Record<string, string>;

export const AGENT_IDENTITY_ENV = {
  agentId: "REN_DAEMON_AGENT_ID",
  agentCwd: "REN_DAEMON_AGENT_CWD",
  workspaceId: "REN_DAEMON_WORKSPACE_ID",
} as const;

export const AGENT_IDENTITY_ENV_KEYS: ReadonlySet<string> = new Set(
  Object.values(AGENT_IDENTITY_ENV),
);

export const SCOPED_PROCESS_ENV_KEYS = [
  AGENT_IDENTITY_ENV.agentId,
  AGENT_IDENTITY_ENV.agentCwd,
  AGENT_IDENTITY_ENV.workspaceId,
  "REN_DAEMON_TERMINAL_ID",
  "REN_DAEMON_ZSH_ZDOTDIR",
  "REN_DAEMON_ZSH_INTEGRATION_LOADED",
  "REN_DAEMON_ZSH_COMMAND_ACTIVE",
  "REN_DAEMON_WORKTREE_PATH",
  "REN_DAEMON_BRANCH_NAME",
  "REN_DAEMON_WORKTREE_PORT",
  "REN_DAEMON_SOURCE_CHECKOUT_PATH",
  "REN_DAEMON_ROOT_PATH",
] as const;

const SCOPED_PROCESS_ENV_KEY_SET: ReadonlySet<string> = new Set(SCOPED_PROCESS_ENV_KEYS);
const SCOPED_PROCESS_ENV_LOWER_KEY_SET: ReadonlySet<string> = new Set(
  SCOPED_PROCESS_ENV_KEYS.map((key) => key.toLowerCase()),
);
const sanitizedExternalEnvs = new WeakSet<ProcessEnvRecord>();

export function stripScopedProcessEnv<T extends ProcessEnvRecord>(
  env: T,
  options?: { platform?: NodeJS.Platform },
): T {
  const caseInsensitive = (options?.platform ?? process.platform) === "win32";
  const next: ProcessEnvRecord = {};
  for (const [key, value] of Object.entries(env)) {
    const blocked = caseInsensitive
      ? SCOPED_PROCESS_ENV_LOWER_KEY_SET.has(key.toLowerCase())
      : SCOPED_PROCESS_ENV_KEY_SET.has(key);
    if (!blocked) {
      next[key] = value;
    }
  }
  return next as T;
}

/** Remove per-agent ren identity variables before sharing a launch env outside that agent. */
export function stripAgentIdentityEnv(
  env: Readonly<Record<string, string>>,
  options?: { platform?: NodeJS.Platform },
): Record<string, string> {
  const caseInsensitive = (options?.platform ?? process.platform) === "win32";
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const normalized = caseInsensitive ? key.toUpperCase() : key;
    if (!AGENT_IDENTITY_ENV_KEYS.has(normalized)) {
      next[key] = value;
    }
  }
  return next;
}

/**
 * Set `NoDefaultCurrentDirectoryInExePath=1` on Windows unless the environment
 * already defines it (under any case).
 */
export function applyWindowsNoDefaultCurrentDirectoryInExePath(
  env: ProcessEnvRecord,
  options?: { platform?: NodeJS.Platform },
): void {
  if ((options?.platform ?? process.platform) !== "win32") return;
  const hasExplicitValue = Object.keys(env).some(
    (key) =>
      key.toLowerCase() === WINDOWS_NO_DEFAULT_CWD_IN_EXE_PATH.toLowerCase() &&
      env[key] !== undefined,
  );
  if (!hasExplicitValue) {
    env[WINDOWS_NO_DEFAULT_CWD_IN_EXE_PATH] = "1";
  }
}

function buildInternalProcessEnv<T extends ProcessEnvRecord>(baseEnv: T): T {
  return { ...baseEnv };
}

export function mergeProcessEnv(
  baseEnv: ProcessEnvRecord,
  overlays: readonly ProcessEnvRecord[],
  platform: NodeJS.Platform = process.platform,
): ProcessEnvRecord {
  if (platform !== "win32") {
    return Object.assign({}, baseEnv, ...overlays);
  }
  const merged: ProcessEnvRecord = {};
  const keyByLower = new Map<string, string>();
  for (const layer of [baseEnv, ...overlays]) {
    for (const [key, value] of Object.entries(layer)) {
      const lower = key.toLowerCase();
      const previousKey = keyByLower.get(lower);
      if (previousKey !== undefined && previousKey !== key) {
        delete merged[previousKey];
      }
      merged[key] = value;
      keyByLower.set(lower, key);
    }
  }
  return merged;
}

function buildExternalProcessEnv(
  baseEnv: ProcessEnvRecord,
  overlays: ProcessEnvRecord[],
): ExternalProcessEnv {
  const cleanBase = sanitizedExternalEnvs.has(baseEnv) ? baseEnv : stripScopedProcessEnv(baseEnv);
  const sanitized = mergeProcessEnv(cleanBase, overlays);
  for (const key of RUNTIME_CONTROL_ENV_KEYS) {
    delete sanitized[key];
  }
  for (const [key, value] of Object.entries(sanitized)) {
    if (value === undefined) {
      delete sanitized[key];
    }
  }
  sanitizedExternalEnvs.add(sanitized);
  return sanitized as ExternalProcessEnv;
}

export function createRenInternalEnv(baseEnv: ProcessEnvRecord): NodeJS.ProcessEnv {
  return buildInternalProcessEnv(baseEnv) as NodeJS.ProcessEnv;
}

export function createExternalProcessEnv(
  baseEnv: ProcessEnvRecord,
  ...overlays: ProcessEnvRecord[]
): ExternalProcessEnv {
  return buildExternalProcessEnv(baseEnv, overlays);
}

// `baseEnv` is the child's whole environment: keys a caller removed from it must not
// come back from the daemon's own process.env.
export function buildSelfNodeCommand(
  args: string[],
  baseEnv: ProcessEnvRecord = process.env,
  ...overlays: ProcessEnvRecord[]
): {
  command: string;
  args: string[];
  env: ExternalProcessEnv;
} {
  const env = buildExternalProcessEnv(baseEnv, overlays);
  env[ELECTRON_RUN_AS_NODE] = "1";
  return {
    command: process.execPath,
    args,
    env,
  };
}

export function resolveRenNodeEnv(env: NodeJS.ProcessEnv): RenNodeEnv | undefined {
  const value = env[REN_DAEMON_NODE_ENV];
  return value === "development" || value === "production" || value === "test" ? value : undefined;
}
