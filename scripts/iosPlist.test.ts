import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const repo = path.resolve(import.meta.dirname, "..");
const exec = promisify(execFile);

const USAGE_KEYS = [
  "NSCameraUsageDescription",
  "NSMicrophoneUsageDescription",
  "NSPhotoLibraryAddUsageDescription",
  "NSLocalNetworkUsageDescription",
] as const;

interface YamlLine {
  indent: number;
  text: string;
}

type YamlValue = string | boolean | string[] | Record<string, unknown>;

async function readXmlPlist(relativePath: string): Promise<Record<string, unknown>> {
  const fullPath = path.join(repo, relativePath);
  const { stdout } = await exec("python3", [
    "-I",
    "-B",
    "-c",
    "import json, plistlib, sys; print(json.dumps(plistlib.loads(open(sys.argv[1], 'rb').read())))",
    fullPath,
  ]);
  return JSON.parse(stdout) as Record<string, unknown>;
}

function toYamlLines(source: string): YamlLine[] {
  const result: YamlLine[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    result.push({ indent, text: trimmed });
  }
  return result;
}

function findYamlBlock(lines: YamlLine[], key: string): YamlLine[] {
  const first = lines[0];
  if (!first) throw new Error(`Missing YAML block: ${key}`);
  const baseIndent = first.indent;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.indent !== baseIndent) continue;
    if (line.text !== `${key}:`) continue;
    const block: YamlLine[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j];
      if (!next || next.indent <= baseIndent) break;
      block.push(next);
    }
    return block;
  }
  throw new Error(`Missing YAML block: ${key}`);
}

function parseYamlScalar(raw: string): string | boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw.startsWith('"') && raw.endsWith('"')) return JSON.parse(raw) as string;
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replaceAll("''", "'");
  const commentIndex = raw.indexOf(" #");
  return (commentIndex >= 0 ? raw.slice(0, commentIndex) : raw).trim();
}

function parseYamlMapping(lines: YamlLine[]): Record<string, YamlValue> {
  const record: Record<string, YamlValue> = {};
  const first = lines[0];
  if (!first) return record;
  const baseIndent = first.indent;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.indent !== baseIndent) continue;
    const colon = line.text.indexOf(":");
    if (colon <= 0) throw new Error(`Expected YAML mapping entry: ${line.text}`);
    const key = line.text.slice(0, colon).trim();
    if (Object.hasOwn(record, key)) throw new Error(`Duplicate YAML key: ${key}`);
    const rest = line.text.slice(colon + 1).trim();
    if (rest.length > 0) {
      record[key] = parseYamlScalar(rest);
      continue;
    }
    const nested: YamlLine[] = [];
    while (i + 1 < lines.length) {
      const next = lines[i + 1];
      if (!next || next.indent <= baseIndent) break;
      i += 1;
      nested.push(next);
    }
    const firstNested = nested[0];
    if (!firstNested) {
      record[key] = "";
    } else if (firstNested.text.startsWith("- ")) {
      record[key] = nested.map((entry) => entry.text);
    } else {
      record[key] = parseYamlMapping(nested);
    }
  }
  return record;
}

async function readProjectProperties(): Promise<Record<string, YamlValue>> {
  const source = await fsp.readFile(path.join(repo, "src-tauri/gen/apple/project.yml"), "utf8");
  const lines = toYamlLines(source);
  const targets = findYamlBlock(lines, "targets");
  const iosTarget = findYamlBlock(targets, "ren_iOS");
  const info = findYamlBlock(iosTarget, "info");
  const properties = findYamlBlock(info, "properties");
  return parseYamlMapping(properties);
}

describe("iOS Info.plist contract", () => {
  it("keeps all required privacy usage descriptions present, non-empty, and synced across all three iOS plist sources", async () => {
    const [iosOverlay, generatedPlist, projectProps] = await Promise.all([
      readXmlPlist("src-tauri/Info.ios.plist"),
      readXmlPlist("src-tauri/gen/apple/ren_iOS/Info.plist"),
      readProjectProperties(),
    ]);

    for (const key of USAGE_KEYS) {
      const overlayVal = iosOverlay[key];
      const generatedVal = generatedPlist[key];
      const projectVal = projectProps[key];

      expect(typeof overlayVal, `Info.ios.plist ${key}`).toBe("string");
      expect(
        (overlayVal as string).trim().length,
        `Info.ios.plist ${key} non-empty`,
      ).toBeGreaterThan(0);
      expect(generatedVal, `ren_iOS/Info.plist ${key} matches Info.ios.plist`).toBe(overlayVal);
      expect(projectVal, `project.yml ${key} matches Info.ios.plist`).toBe(overlayVal);
    }
  });

  it("keeps ITSAppUsesNonExemptEncryption and NSAppTransportSecurity synced across all three iOS plist sources", async () => {
    const [iosOverlay, generatedPlist, projectProps] = await Promise.all([
      readXmlPlist("src-tauri/Info.ios.plist"),
      readXmlPlist("src-tauri/gen/apple/ren_iOS/Info.plist"),
      readProjectProperties(),
    ]);

    for (const [label, source] of [
      ["Info.ios.plist", iosOverlay],
      ["ren_iOS/Info.plist", generatedPlist],
      ["project.yml", projectProps],
    ] as const) {
      expect(source.ITSAppUsesNonExemptEncryption, `${label} ITSAppUsesNonExemptEncryption`).toBe(
        false,
      );
      expect(source.NSAppTransportSecurity, `${label} NSAppTransportSecurity`).toEqual({
        NSAllowsLocalNetworking: true,
      });
    }
  });
});
