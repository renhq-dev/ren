import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildFeatureMap,
  checkFeatureMap,
  formatFeatureMap,
  parseFeatureMapArgs,
} from "./feature-map.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(ROOT, "scripts/feature-map.mjs");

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

    expect(first.contractTests).toContain("src/test/contracts/repoContracts.test.ts");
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

  it("verifies docs/FEATURE_MAP.json freshness via API and --check CLI and fails on drift", () => {
    const check = checkFeatureMap(ROOT);
    expect(check.ok).toBe(true);
    expect(checkFeatureMap(ROOT, `${check.expected}\n`).ok).toBe(false);
    expect(checkFeatureMap(ROOT, null).ok).toBe(false);

    const stdout = execFileSync(process.execPath, [SCRIPT, "--check"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(stdout).toContain("docs/FEATURE_MAP.json is up to date");
  });
});
