import { rm } from "node:fs/promises";
import { createIsolatedTestDaemonEnv } from "../../../server/src/test-utils/isolated-daemon-env.mjs";

/** What every test daemon runs with: no relay, and speech off unless the shell turns it on. */
export const TEST_DAEMON_ENV_DEFAULTS: Record<string, string> = {
  REN_DAEMON_DICTATION_ENABLED: process.env.REN_DAEMON_DICTATION_ENABLED ?? "0",
};

/** `base` without inherited daemon settings, so a child only gets what a test passes. */
export function envWithoutRen(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(base).filter(([key]) => !key.startsWith("REN_DAEMON_")));
}

/** Environment for a daemon process that owns `renHome`. */
export function isolatedDaemonEnv(input: { renHome: string; listen: string }): NodeJS.ProcessEnv {
  return {
    ...createIsolatedTestDaemonEnv(envWithoutRen(), input.renHome),
    ...TEST_DAEMON_ENV_DEFAULTS,
    REN_DAEMON_HOME: input.renHome,
    REN_DAEMON_LISTEN: input.listen,
    CI: "true",
  };
}

/**
 * Removes a daemon's home. A provider CLI probed by that daemon can still be unpacking into it
 * after the daemon exits, so a directory that refills is retried.
 */
export async function removeDaemonHome(renHome: string): Promise<void> {
  await rm(renHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
