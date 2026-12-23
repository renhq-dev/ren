import { describe, expect, test } from "vitest";
import { daemonLaunchEnvironment } from "./config-environment.js";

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
});
