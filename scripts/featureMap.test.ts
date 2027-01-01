import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildFeatureMap,
  collectUiComponents,
  checkFeatureMap,
  formatFeatureMap,
  parseFeatureMapArgs,
} from "./feature-map.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function findUnsortedKeyPaths(value: unknown, trail = "root", out: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, index) => findUnsortedKeyPaths(item, `${trail}[${index}]`, out));
    return out;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    const sorted = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (keys.some((key, index) => key !== sorted[index])) {
      out.push(trail);
    }
    for (const [key, nested] of Object.entries(value)) {
      findUnsortedKeyPaths(nested, `${trail}.${key}`, out);
    }
  }
  return out;
}

describe("scripts/feature-map.mjs", () => {
  it("parses CLI arguments and rejects unknown flags", () => {
    expect(parseFeatureMapArgs([])).toEqual({ check: false });
    expect(parseFeatureMapArgs(["--check"])).toEqual({ check: true });
    expect(() => parseFeatureMapArgs(["--write"])).toThrow(
      "usage: node scripts/feature-map.mjs [--check]",
    );
    expect(() => parseFeatureMapArgs(["--check", "extra"])).toThrow(
      "usage: node scripts/feature-map.mjs [--check]",
    );
  });

  it("produces deterministic sorted JSON with zero machine-local paths across all canonical registries", () => {
    const first = buildFeatureMap(ROOT);
    const second = buildFeatureMap(ROOT);
    expect(first).toEqual(second);

    const formatted = formatFeatureMap(first);
    expect(formatted).toBe(formatFeatureMap(second));
    expect(formatted.endsWith("\n")).toBe(true);
    expect(formatted).not.toContain(ROOT);

    expect(findUnsortedKeyPaths(JSON.parse(formatted))).toEqual([]);

    expect(first.contractTests).toEqual(
      expect.arrayContaining([
        "src/test/contracts/designSystemRatchets.test.ts",
        "src/test/contracts/edgeAndConfigParity.test.ts",
        "src/test/contracts/moduleGraph.test.ts",
        "src/test/contracts/nativeBridge.test.ts",
      ]),
    );
    expect(first.daemonPlugins.nativeIds.length).toBeGreaterThan(0);
    expect(first.daemonPlugins.reservedIds).toEqual(
      expect.arrayContaining(first.daemonPlugins.nativeIds),
    );
    expect(Object.keys(first.daemonPlugins.rpcMethods).length).toBeGreaterThan(0);
    expect(first.edgeRoutes.http.daemon).toEqual({ methods: ["GET"], path: "/api/daemon" });
    expect(first.edgeRoutes.ws.voiceLive).toEqual({ path: "/api/voice-live" });
    expect(first.folderImports.allowed["lib/platform"]).toEqual([]);
    expect(first.folderImports.excluded).toContain("components/design");
    expect(Object.keys(first.qaScenarios)).toContain("multi-host-provenance");
    expect(first.settingsPages.general).toEqual({
      group: "app",
      label: "General",
      module: "src/components/settings/GeneralSettings.tsx",
      scope: "app",
    });
    expect(first.shellCommands.web).toEqual(
      expect.arrayContaining([...first.shellCommands.desktop, ...first.shellCommands.mobile]),
    );
  });

  it("rejects missing and stale maps", () => {
    const expected = formatFeatureMap(buildFeatureMap(ROOT));
    expect(checkFeatureMap(ROOT, expected).ok).toBe(true);
    expect(checkFeatureMap(ROOT, expected + "\n").ok).toBe(false);
    expect(checkFeatureMap(ROOT, null).ok).toBe(false);
  });

  it("indexes UI exports and rejects name collisions and files without exports", ({
    onTestFinished,
  }) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ren-primitives-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const file = "src/components/ui/Marks.tsx";
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(
      path.join(root, file),
      "export function Mark() {} export const Badge = () => null;",
    );
    expect(Object.fromEntries(collectUiComponents(root))).toEqual({ Mark: file, Badge: file });
    const other = path.join(root, "src/components/ui/Other.tsx");
    writeFileSync(other, "export function Mark() {}");
    expect(() => collectUiComponents(root)).toThrow(/Mark.*Marks.tsx.*Other.tsx/);
    writeFileSync(other, "export type Name = string;");
    expect(() => collectUiComponents(root)).toThrow(/no UI export/);
  });
});
