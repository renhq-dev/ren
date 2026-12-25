import fsp from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "../src/lib/i18n/locales.ts";
import {
  checkNativePlistFiles,
  escapeStringsValue,
  IOS_INFO_PLIST_KEYS,
  IOS_LPROJ_ROOT_REL,
  MACOS_INFO_PLIST_KEYS,
  MACOS_LPROJ_ROOT_REL,
  NATIVE_INFO_PLIST_SOURCE_REL,
  parseStringsFile,
  renderStringsFile,
} from "./i18n/nativePlist.mjs";

const repo = path.resolve(import.meta.dirname, "..");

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

function parseYamlInlineArray(raw: string): PlistValue[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map((item) => parseYamlScalar(item.trim()));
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
      props[key] =
        rest.startsWith("[") && rest.endsWith("]")
          ? parseYamlInlineArray(rest)
          : parseYamlScalar(rest);
      continue;
    }
    const children: { indent: number; text: string }[] = [];
    while (i + 1 < lines.length && (lines[i + 1]?.indent ?? -1) > baseIndent) {
      const child = lines[++i];
      if (child) children.push(child);
    }
    const firstChild = children[0];
    if (firstChild?.text.startsWith("- ")) {
      props[key] = children
        .filter((child) => child.indent === firstChild.indent && child.text.startsWith("- "))
        .map((child) => parseYamlScalar(child.text.slice(2).trim()));
      continue;
    }
    const nested: Record<string, PlistValue> = {};
    for (const child of children) {
      const childColon = child.text.indexOf(":");
      if (child.text.startsWith("- ") || childColon <= 0) continue;
      const childRest = child.text.slice(childColon + 1).trim();
      if (childRest.length > 0) {
        nested[child.text.slice(0, childColon).trim()] = parseYamlScalar(childRest);
      }
    }
    props[key] = nested;
  }
  return props;
}

function parsePbxVariantGroup(pbxproj: string): {
  groupId: string | null;
  locales: string[];
  inResourcesPhase: boolean;
  knownRegions: string[];
  fileRefs: Map<string, string>;
} {
  const variantMatch =
    /([A-F0-9]+)\s*\/\*\s*InfoPlist\.strings\s*\*\/\s*=\s*\{\s*isa = PBXVariantGroup;\s*children = \(([\s\S]*?)\);\s*name = InfoPlist\.strings;/.exec(
      pbxproj,
    );
  const groupId = variantMatch?.[1] ?? null;
  const childEntries = variantMatch?.[2]
    ? [...variantMatch[2].matchAll(/([A-F0-9]+)\s*\/\*\s*([^*]+?)\s*\*\//g)].map((m) => ({
        id: m[1] ?? "",
        name: (m[2] ?? "").trim(),
      }))
    : [];

  const fileRefs = new Map<string, string>();
  for (const child of childEntries) {
    const refRe = new RegExp(
      `${child.id}\\s*/\\*[^*]*\\*/\\s*=\\s*\\{[^}]*path\\s*=\\s*"?([^";\\n]+)"?;`,
    );
    const refMatch = refRe.exec(pbxproj);
    if (refMatch?.[1]) {
      fileRefs.set(child.name, refMatch[1].trim());
    }
  }

  const buildFileMatch = groupId
    ? new RegExp(
        `([A-F0-9]+)\\s*/\\*\\s*InfoPlist\\.strings in Resources\\s*\\*/\\s*=\\s*\\{[^}]*fileRef\\s*=\\s*${groupId}\\b`,
      ).exec(pbxproj)
    : null;
  const buildFileId = buildFileMatch?.[1] ?? null;
  const resourcesPhaseMatch = /isa = PBXResourcesBuildPhase;[\s\S]*?files = \(([\s\S]*?)\);/.exec(
    pbxproj,
  );
  const inResourcesPhase =
    buildFileId !== null && Boolean(resourcesPhaseMatch?.[1]?.includes(buildFileId));

  const regionsMatch = /knownRegions = \(([\s\S]*?)\);/.exec(pbxproj);
  const knownRegions = regionsMatch?.[1]
    ? regionsMatch[1]
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/,$/, "").replace(/^"|"$/g, ""))
        .filter(Boolean)
    : [];

  return {
    groupId,
    locales: childEntries.map((child) => child.name).sort((a, b) => a.localeCompare(b)),
    inResourcesPhase,
    knownRegions,
    fileRefs,
  };
}

describe("iOS & macOS Info.plist and .lproj localization contract", () => {
  it("keeps all required privacy usage descriptions present, non-empty, and synced across all three iOS plist sources and canonical native source", async () => {
    const [iosOverlay, generatedPlist, projectProps, macPlist, canonicalRaw] = await Promise.all([
      readXmlPlist("src-tauri/Info.ios.plist"),
      readXmlPlist("src-tauri/gen/apple/ren_iOS/Info.plist"),
      readProjectProperties(),
      readXmlPlist("src-tauri/Info.plist"),
      fsp.readFile(path.join(repo, NATIVE_INFO_PLIST_SOURCE_REL), "utf8"),
    ]);
    const canonical = JSON.parse(canonicalRaw) as Record<string, Record<string, string>>;

    for (const key of IOS_INFO_PLIST_KEYS) {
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
      expect(canonical.en?.[key], `infoPlist.json en.${key} matches Info.ios.plist`).toBe(
        overlayVal,
      );
    }

    for (const key of MACOS_INFO_PLIST_KEYS) {
      expect(macPlist[key], `Info.plist ${key} matches canonical en`).toBe(canonical.en?.[key]);
    }
  });

  it("keeps ITSAppUsesNonExemptEncryption, NSAppTransportSecurity, and CFBundleLocalizations synced across iOS and macOS manifests", async () => {
    const [iosOverlay, generatedPlist, projectProps, macPlist] = await Promise.all([
      readXmlPlist("src-tauri/Info.ios.plist"),
      readXmlPlist("src-tauri/gen/apple/ren_iOS/Info.plist"),
      readProjectProperties(),
      readXmlPlist("src-tauri/Info.plist"),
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
      expect(source.CFBundleLocalizations, `${label} CFBundleLocalizations`).toEqual([
        ...SUPPORTED_LOCALES,
      ]);
    }

    expect(macPlist.CFBundleDevelopmentRegion).toBe("en");
    expect(macPlist.CFBundleLocalizations).toEqual([...SUPPORTED_LOCALES]);
  });

  it("keeps all 9 iOS and macOS .lproj/InfoPlist.strings files in sync with canonical source and valid .strings syntax", async () => {
    const check = checkNativePlistFiles(repo);
    expect(check.errors, 'Run "pnpm run i18n:gen" to sync native InfoPlist.strings').toEqual([]);
    expect(check.ok).toBe(true);

    const canonical = JSON.parse(
      await fsp.readFile(path.join(repo, NATIVE_INFO_PLIST_SOURCE_REL), "utf8"),
    ) as Record<string, Record<string, string>>;

    for (const locale of SUPPORTED_LOCALES) {
      const iosRaw = await fsp.readFile(
        path.join(repo, IOS_LPROJ_ROOT_REL, `${locale}.lproj/InfoPlist.strings`),
        "utf8",
      );
      const iosParsed: Record<string, string> = parseStringsFile(iosRaw);
      expect(Object.keys(iosParsed)).toEqual([...IOS_INFO_PLIST_KEYS]);
      for (const key of IOS_INFO_PLIST_KEYS) {
        expect(iosParsed[key], `iOS ${locale} ${key}`).toBe(canonical[locale]?.[key]);
      }

      const macRaw = await fsp.readFile(
        path.join(repo, MACOS_LPROJ_ROOT_REL, `${locale}.lproj/InfoPlist.strings`),
        "utf8",
      );
      const macParsed: Record<string, string> = parseStringsFile(macRaw);
      expect(Object.keys(macParsed)).toEqual([...MACOS_INFO_PLIST_KEYS]);
      for (const key of MACOS_INFO_PLIST_KEYS) {
        expect(macParsed[key], `macOS ${locale} ${key}`).toBe(canonical[locale]?.[key]);
      }
    }

    const roundTrip = renderStringsFile(
      { NSMicrophoneUsageDescription: 'Say "hi" \\ now\nnext\tline' },
      ["NSMicrophoneUsageDescription"],
    );
    expect(parseStringsFile(roundTrip)).toEqual({
      NSMicrophoneUsageDescription: 'Say "hi" \\ now\nnext\tline',
    });
    expect(escapeStringsValue('a"b\\c\nd')).toBe('a\\"b\\\\c\\nd');
    expect(() => parseStringsFile('"KEY" = "unterminated')).toThrow(/Unterminated/);
    expect(() => parseStringsFile('"KEY" = "a";\n"KEY" = "b";\n')).toThrow(/Duplicate key/);
  });

  it("wires macOS bundle.macOS.files without shared bundle.resources and registers all 9 locales in project.pbxproj", async () => {
    const [tauriConfRaw, pbxproj] = await Promise.all([
      fsp.readFile(path.join(repo, "src-tauri/tauri.conf.json"), "utf8"),
      fsp.readFile(path.join(repo, "src-tauri/gen/apple/ren.xcodeproj/project.pbxproj"), "utf8"),
    ]);

    const tauriConf = JSON.parse(tauriConfRaw) as {
      bundle?: { resources?: unknown; macOS?: { files?: Record<string, string> } };
    };
    expect(tauriConf.bundle?.resources).toBeUndefined();
    const expectedMacFiles = Object.fromEntries(
      SUPPORTED_LOCALES.map((locale) => [
        `Resources/${locale}.lproj/InfoPlist.strings`,
        `lproj/macos/${locale}.lproj/InfoPlist.strings`,
      ]),
    );
    expect(tauriConf.bundle?.macOS?.files).toEqual(expectedMacFiles);

    const variant = parsePbxVariantGroup(pbxproj);
    const expectedSorted = [...SUPPORTED_LOCALES].sort((a, b) => a.localeCompare(b));
    expect(variant.groupId).not.toBeNull();
    expect(variant.locales).toEqual(expectedSorted);
    expect(variant.inResourcesPhase).toBe(true);
    for (const locale of SUPPORTED_LOCALES) {
      expect(variant.knownRegions, `knownRegions includes ${locale}`).toContain(locale);
      expect(variant.fileRefs.get(locale), `PBXFileReference for ${locale}`).toBe(
        `${locale}.lproj/InfoPlist.strings`,
      );
    }
    expect(pbxproj).not.toContain("libapp.a in Resources");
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
