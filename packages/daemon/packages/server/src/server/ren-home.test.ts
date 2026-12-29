import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { resolveRenHome } from "./ren-home.js";
describe("resolveRenHome", () => {
  test.each([
    ["unset", {}],
    ["empty", { REN_DAEMON_HOME: "" }],
    ["whitespace", { REN_DAEMON_HOME: " \t\n " }],
  ])("uses the default home when REN_DAEMON_HOME is %s", (_label, env) => {
    expect(resolveRenHome(env)).toBe(path.join(homedir(), ".ren-daemon"));
  });

  test("resolves an explicit relative REN_DAEMON_HOME against the working directory", () => {
    expect(resolveRenHome({ REN_DAEMON_HOME: "." })).toBe(process.cwd());
  });

  test("resolves REN_DAEMON_HOME without creating it", () => {
    const parent = mkdtempSync(path.join(tmpdir(), "ren-home-parent-"));
    const renHome = path.join(parent, "home");
    try {
      expect(resolveRenHome({ REN_DAEMON_HOME: renHome })).toBe(renHome);
      expect(existsSync(renHome)).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
