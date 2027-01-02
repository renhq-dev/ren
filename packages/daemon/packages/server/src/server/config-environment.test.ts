import { describe, expect, test } from "vitest";
import { daemonLaunchEnvironment } from "./config-environment.js";
import { SCOPED_PROCESS_ENV_KEYS } from "./ren-env.js";

describe("daemonLaunchEnvironment", () => {
  test.each([
    ["managed", undefined],
    ["deployment", "debug"],
  ] as const)("a %s daemon gets log level %s from the environment", (mode, logLevel) => {
    const result = daemonLaunchEnvironment({
      env: { PATH: "/usr/bin", REN_DAEMON_LOG_LEVEL: "debug" },
      home: "/home/user/.ren-daemon",
      mode,
    });

    expect(result.PATH).toBe("/usr/bin");
    expect(result.REN_DAEMON_HOME).toBe("/home/user/.ren-daemon");
    expect(result.REN_DAEMON_LOG_LEVEL).toBe(logLevel);
  });

  test.each(["managed", "deployment"] as const)(
    "scrubs inherited terminal, worktree, and agent env vars in %s mode",
    (mode) => {
      const poisoned: NodeJS.ProcessEnv = {
        PATH: "/usr/bin",
        REN_DAEMON_HOST: "127.0.0.1:6768",
        REN_DAEMON_TERMINAL_ID: "trm_leaked",
        REN_DAEMON_ZSH_ZDOTDIR: "/tmp/zdot",
        REN_DAEMON_ZSH_INTEGRATION_LOADED: "1",
        REN_DAEMON_ZSH_COMMAND_ACTIVE: "1",
        REN_DAEMON_WORKTREE_PATH: "/tmp/wt",
        REN_DAEMON_BRANCH_NAME: "plant-kolibri",
        REN_DAEMON_WORKTREE_PORT: "59213",
        REN_DAEMON_SOURCE_CHECKOUT_PATH: "/tmp/repo",
        REN_DAEMON_ROOT_PATH: "/tmp/repo",
        REN_DAEMON_AGENT_ID: "agent-leaked",
        REN_DAEMON_AGENT_CWD: "/tmp/wt",
        REN_DAEMON_WORKSPACE_ID: "wks_leaked",
      };

      const result = daemonLaunchEnvironment({
        env: poisoned,
        home: "/home/user/.ren-daemon",
        mode,
      });

      expect(result.PATH).toBe("/usr/bin");
      expect(result.REN_DAEMON_HOME).toBe("/home/user/.ren-daemon");
      expect(result.REN_DAEMON_HOST).toBeUndefined();
      for (const key of SCOPED_PROCESS_ENV_KEYS) {
        expect(result[key]).toBeUndefined();
      }
    },
  );
});
