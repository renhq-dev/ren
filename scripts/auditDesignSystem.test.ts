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

it("reports missing, moved and stale UI exports and rejects name collisions", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ren-audit-"));
  try {
    const file = "src/components/ui/Marks.tsx";
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    mkdirSync(path.join(root, "docs"));
    writeFileSync(
      path.join(root, file),
      "export function Mark() {} export const Badge = () => null; export function Icon() {}",
    );
    writeFileSync(
      path.join(root, "docs/FEATURE_MAP.json"),
      JSON.stringify({ uiPrimitives: { Mark: file, Icon: "old.tsx", Removed: file } }),
    );
    expect(auditDesignSystem(root).primitiveCatalog).toEqual({
      uncataloged: [
        { name: "Badge", file },
        { name: "Icon", file },
      ],
      stale: ["Removed"],
    });
    writeFileSync(path.join(root, "src/components/ui/Other.tsx"), "export function Mark() {}");
    expect(() => auditDesignSystem(root)).toThrow(/Mark.*Marks.tsx.*Other.tsx/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
