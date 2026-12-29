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
  const sanitized = mergeProcessEnv(baseEnv, overlays);
  for (const key of RUNTIME_CONTROL_ENV_KEYS) {
    delete sanitized[key];
  }
  for (const [key, value] of Object.entries(sanitized)) {
    if (value === undefined) {
      delete sanitized[key];
    }
  }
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
): {
  command: string;
  args: string[];
  env: ExternalProcessEnv;
} {
  const env = buildExternalProcessEnv(baseEnv, []);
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
