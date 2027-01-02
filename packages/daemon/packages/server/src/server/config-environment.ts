
import { stripScopedProcessEnv } from "./ren-env.js";

// Daemon configuration inputs. General provider credentials and executable/runtime
// controls remain available to managed launches and their agent processes.
export const DAEMON_SETTING_ENV_KEYS = [
  "MCP_DEBUG",
  "REN_DAEMON_CORS_ORIGINS",
  "REN_DAEMON_DICTATION_ENABLED",
  "REN_DAEMON_DICTATION_LOCAL_STT_MODEL",
  "REN_DAEMON_GIT_MAX_PROCESSES_PER_SECOND",
  "REN_DAEMON_GIT_MAX_PROCESS_CONCURRENCY",
  "REN_DAEMON_HOSTNAMES",
  "REN_DAEMON_LISTEN",
  "REN_DAEMON_LOCAL_MODELS_DIR",
  "REN_DAEMON_LOG_CONSOLE_FORMAT",
  "REN_DAEMON_LOG_CONSOLE_LEVEL",
  "REN_DAEMON_LOG_FILE_LEVEL",
  "REN_DAEMON_LOG_FILE_PATH",
  "REN_DAEMON_LOG_FILE_ROTATE_COUNT",
  "REN_DAEMON_LOG_FILE_ROTATE_SIZE",
  "REN_DAEMON_LOG_FORMAT",
  "REN_DAEMON_LOG_LEVEL",
  "REN_DAEMON_LOG_ROTATE_COUNT",
  "REN_DAEMON_LOG_ROTATE_SIZE",
  "REN_DAEMON_PASSWORD",
  "REN_DAEMON_PLUGIN_REGISTRY",
  "REN_DAEMON_TRUSTED_PROXIES",
  "PORT",
] as const;

const CONFIG_CONTEXT_ENV_KEYS = ["REN_DAEMON_NODE_ENV"] as const;

export function configurationEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    [...DAEMON_SETTING_ENV_KEYS, ...CONFIG_CONTEXT_ENV_KEYS].map((key) => [key, env[key]]),
  );
}

export function daemonLaunchEnvironment(input: {
  env: NodeJS.ProcessEnv;
  home: string;
  mode: "managed" | "deployment";
}): NodeJS.ProcessEnv {
  const env = stripScopedProcessEnv(input.env);
  if (input.mode === "managed") {
    for (const key of DAEMON_SETTING_ENV_KEYS) delete env[key];
  }
  delete env.REN_DAEMON_HOST;
  env.REN_DAEMON_HOME = input.home;
  return env;
}
