import fsp from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repo = path.resolve(import.meta.dirname, "..");

const USAGE_KEYS = [
  "NSCameraUsageDescription",
  "NSMicrophoneUsageDescription",
  "NSPhotoLibraryAddUsageDescription",
  "NSLocalNetworkUsageDescription",
] as const;

type PlistValue = string | boolean | PlistValue[] | { [key: string]: PlistValue };

const unescapeXml = (value: string) =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

function parsePlistXml(xml: string): Record<string, PlistValue> {
  const stripped = xml.replace(/<!--[\s\S]*?-->/g, "");
  if (stripped.includes("<!--")) throw new Error("Unterminated XML comment");
  const tokens = [
    ...stripped.matchAll(/<(\/?)(dict|array|key|string|true|false)\s*(\/?)>([^<]*)/g),
  ].map((m) => ({
    close: m[1] === "/",
    tag: m[2] ?? "",
    selfClose: m[3] === "/",
    text: m[4] ?? "",
  }));
  let cursor = 0;

  const readValue = (): PlistValue => {
    const token = tokens[cursor++];
    if (!token || token.close) throw new Error("Unexpected XML plist token");
    if (token.tag === "true") return true;
    if (token.tag === "false") return false;
    if (token.tag === "string") {
      if (token.selfClose) return "";
      const close = tokens[cursor++];
      if (!close?.close || close.tag !== "string") throw new Error("Expected </string>");
      return unescapeXml(token.text);
    }
    if (token.tag === "array") {
      const items: PlistValue[] = [];
      while (!token.selfClose && cursor < tokens.length) {
        const next = tokens[cursor];
        if (next?.close && next.tag === "array") return (cursor++, items);
        items.push(readValue());
      }
      return items;
    }
    if (token.tag === "dict") {
      const dict: Record<string, PlistValue> = {};
      while (!token.selfClose && cursor < tokens.length) {
        const next = tokens[cursor++];
        if (!next || (next.close && next.tag === "dict")) return dict;
        const closeKey = tokens[cursor++];
        if (next.close || next.tag !== "key" || !closeKey?.close || closeKey.tag !== "key") {
          throw new Error(`Expected <key>...</key>, got ${next.tag}`);
        }
        const key = unescapeXml(next.text);
        if (Object.hasOwn(dict, key)) throw new Error(`Duplicate plist key: ${key}`);
        dict[key] = readValue();
      }
      return dict;
    }
    throw new Error(`Unsupported XML plist tag: ${token.tag}`);
  };

  const root = readValue();
  if (typeof root !== "object" || root === null || Array.isArray(root)) {
    throw new Error("Expected root <dict> in plist");
  }
  return root;
}

function parseYamlScalar(raw: string): string | boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw.startsWith('"') && raw.endsWith('"')) return JSON.parse(raw) as string;
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replaceAll("''", "'");
  const commentIndex = raw.indexOf(" #");
  return (commentIndex >= 0 ? raw.slice(0, commentIndex) : raw).trim();
}

async function readXmlPlist(relativePath: string): Promise<Record<string, PlistValue>> {
  return parsePlistXml(await fsp.readFile(path.join(repo, relativePath), "utf8"));
}

async function readProjectProperties(): Promise<Record<string, PlistValue>> {
  const source = await fsp.readFile(path.join(repo, "src-tauri/gen/apple/project.yml"), "utf8");
  let lines = source
    .split(/\r?\n/)
    .map((line) => ({ indent: line.length - line.trimStart().length, text: line.trim() }))
    .filter((line) => line.text.length > 0 && !line.text.startsWith("#"));

  for (const key of ["targets", "ren_iOS", "info", "properties"]) {
    const baseIndent = lines[0]?.indent;
    const start = lines.findIndex((line) => line.indent === baseIndent && line.text === `${key}:`);
    if (start < 0 || baseIndent === undefined) throw new Error(`Missing YAML block: ${key}`);
    let end = start + 1;
    while (end < lines.length && (lines[end]?.indent ?? -1) > baseIndent) end += 1;
    lines = lines.slice(start + 1, end);
  }

  const baseIndent = lines[0]?.indent;
  const props: Record<string, PlistValue> = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.indent !== baseIndent) continue;
    const colon = line.text.indexOf(":");
    if (colon <= 0) continue;
    const key = line.text.slice(0, colon).trim();
    if (Object.hasOwn(props, key)) throw new Error(`Duplicate YAML key: ${key}`);
    const rest = line.text.slice(colon + 1).trim();
    if (rest.length > 0) {
      props[key] = parseYamlScalar(rest);
      continue;
    }
    const nested: Record<string, PlistValue> = {};
    while (i + 1 < lines.length && (lines[i + 1]?.indent ?? -1) > baseIndent) {
      const child = lines[++i];
      const childColon = child?.text.indexOf(":") ?? -1;
      if (!child || child.text.startsWith("- ") || childColon <= 0) continue;
      const childRest = child.text.slice(childColon + 1).trim();
      if (childRest.length > 0) {
        nested[child.text.slice(0, childColon).trim()] = parseYamlScalar(childRest);
      }
    }
    props[key] = nested;
  }
  return props;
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
      expect(typeof overlayVal, `Info.ios.plist ${key}`).toBe("string");
      expect(
        (overlayVal as string).trim().length,
        `Info.ios.plist ${key} non-empty`,
      ).toBeGreaterThan(0);
      expect(generatedPlist[key], `ren_iOS/Info.plist ${key} matches Info.ios.plist`).toBe(
        overlayVal,
      );
      expect(projectProps[key], `project.yml ${key} matches Info.ios.plist`).toBe(overlayVal);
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

  it("ignores XML comments in plists and rejects unclosed comments", () => {
    const parsed = parsePlistXml(
      `<plist><dict><!-- <key>NSCameraUsageDescription</key><string>ignored</string> --><key>ITSAppUsesNonExemptEncryption</key><false/></dict></plist>`,
    );
    expect(parsed).toEqual({ ITSAppUsesNonExemptEncryption: false });
    expect(() => parsePlistXml("<plist><dict><!-- unclosed</dict></plist>")).toThrow(
      /Unterminated XML comment/,
    );
  });
});
