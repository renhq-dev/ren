import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { auditDesignSystem } from "./audit-design-system.mjs";

it("counts JSX buttons and asserted CSS allowlists without silently dropping indirect entries", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ren-audit-"));
  try {
    const styles = path.join(root, "src/styles/cssInvariants");
    mkdirSync(styles, { recursive: true });
    writeFileSync(path.join(root, "src/App.tsx"), "const app = < button />;");
    const lists = path.join(styles, "allowlists.ts");
    writeFileSync(lists, 'const TEST_ALLOWLIST = new Set(["a", "b"] as const);');
    const report = auditDesignSystem(root);
    expect(report.rawButtons.total).toBe(1);
    expect(report.cssInvariantAllowlists.totalEntries).toBe(2);
    writeFileSync(lists, "const TEST_ALLOWLIST = new Set([...entries]);");
    expect(() => auditDesignSystem(root)).toThrow(/cannot count TEST_ALLOWLIST/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
