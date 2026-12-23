import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { resolveRenHome } from "./ren-home.js";
describe("resolveRenHome", () => {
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
