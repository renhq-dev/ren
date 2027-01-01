import { parseSync } from "vite";
import { isNode, walk, type AstNode } from "../../ast";

export function findVersionMismatches(
  expected: string,
  files: {
    cargoLock: string;
    projectYml: string;
    infoPlist: string;
    homebrewCask: string;
  },
): string[] {
  const problems: string[] = [];
  const check = (label: string, actual: string | undefined) => {
    if (actual !== expected)
      problems.push(`${label}: expected ${expected}, found ${actual ?? "missing"}`);
  };
  check(
    "src-tauri/Cargo.lock",
    /\[\[package\]\]\r?\nname = "ren"\r?\nversion = "([^"]+)"/.exec(files.cargoLock)?.[1],
  );
  check(
    "src-tauri/gen/apple/project.yml CFBundleShortVersionString",
    /^\s*CFBundleShortVersionString:\s*"?([^\s"]+)"?/m.exec(files.projectYml)?.[1],
  );
  check(
    "src-tauri/gen/apple/project.yml CFBundleVersion",
    /^\s*CFBundleVersion:\s*"?([^\s"]+)"?/m.exec(files.projectYml)?.[1],
  );
  check(
    "src-tauri/gen/apple/ren_iOS/Info.plist CFBundleShortVersionString",
    /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(files.infoPlist)?.[1],
  );
  check(
    "src-tauri/gen/apple/ren_iOS/Info.plist CFBundleVersion",
    /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(files.infoPlist)?.[1],
  );
  check("packaging/homebrew/ren.rb", /^\s*version\s+"([^"]+)"/m.exec(files.homebrewCask)?.[1]);
  return problems;
}

interface BootColorFiles {
  tokensCss: string;
  indexHtml: string;
  manifest: string;
  themeColorTs: string;
  tauriConf: string;
  tauriLibRs: string;
  launchStoryboard: string;
}

function normalizeHex6(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function hexToRgbBytes(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function rgbBytesToHex(r: number, g: number, b: number): string {
  const byte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function parseRustFloatExpr(expr: string): number | null {
  const trimmed = expr.trim();
  const ratio = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (ratio) {
    const num = Number(ratio[1]);
    const den = Number(ratio[2]);
    return Number.isFinite(num) && Number.isFinite(den) && den > 0 ? num / den : null;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

function parseRustRgbTuple(body: string): [number, number, number] | null {
  const match = /\(\s*([^,()]+)\s*,\s*([^,()]+)\s*,\s*([^,()]+)\s*,?\s*\)/.exec(body);
  if (!match) return null;
  const r = parseRustFloatExpr(match[1] ?? "");
  const g = parseRustFloatExpr(match[2] ?? "");
  const b = parseRustFloatExpr(match[3] ?? "");
  if (r === null || g === null || b === null) return null;
  return [r, g, b];
}

function srgbMatchesHex(channels: readonly [number, number, number], expectedHex: string): boolean {
  const [er, eg, eb] = hexToRgbBytes(expectedHex);
  const [r, g, b] = channels;
  return (
    [
      [r, er],
      [g, eg],
      [b, eb],
    ] as const
  ).every(([channel, expected]) => {
    if (!Number.isFinite(channel) || channel < 0 || channel > 1) return false;
    return Math.abs(channel * 255 - expected) < 0.5;
  });
}

export function formatSrgbChannels(channels: readonly [number, number, number]): string {
  const rounded = rgbBytesToHex(channels[0] * 255, channels[1] * 255, channels[2] * 255);
  return `${rounded} (${channels.map((c) => Number(c.toFixed(6))).join(", ")})`;
}

function extractTsStringConst(source: string, file: string, name: string): string | undefined {
  const result = parseSync(file, source, { lang: "ts" });
  if (result.errors.length > 0) return undefined;
  let value: string | undefined;
  walk(result.program as unknown as AstNode, (node) => {
    if (
      node.type === "VariableDeclarator" &&
      isNode(node.id) &&
      node.id.type === "Identifier" &&
      node.id.name === name &&
      isNode(node.init) &&
      node.init.type === "Literal" &&
      typeof node.init.value === "string"
    ) {
      value = node.init.value;
    }
  });
  return value;
}

function parseCanonicalBootColors(tokensCss: string): { shell: string; canvas: string } | null {
  const rootBlock = /(?:^|\r?\n):root\s*\{([\s\S]*?)\r?\n\}/.exec(tokensCss)?.[1];
  const shell = normalizeHex6(
    /--bg-shell\s*:\s*(#[0-9a-fA-F]{3,6})\s*;/.exec(rootBlock ?? "")?.[1],
  );
  const canvas = normalizeHex6(
    /--bg-canvas\s*:\s*(#[0-9a-fA-F]{3,6})\s*;/.exec(rootBlock ?? "")?.[1],
  );
  return shell && canvas ? { shell, canvas } : null;
}

export const UNIFIED_BOOT_SPLASH_HEX = "#000000";

export function findBootColorMismatches(files: BootColorFiles): string[] {
  const problems: string[] = [];
  const canonical = parseCanonicalBootColors(files.tokensCss);
  if (!canonical) {
    return [
      "src/styles/tokens.css: could not parse canonical :root --bg-shell and --bg-canvas hex values",
    ];
  }
  const { shell, canvas } = canonical;

  const expectedFor = (token: "--bg-shell" | "--bg-canvas" | "unified boot splash"): string =>
    token === "--bg-shell" ? shell : token === "--bg-canvas" ? canvas : UNIFIED_BOOT_SPLASH_HEX;

  const checkHex = (
    label: string,
    token: "--bg-shell" | "--bg-canvas" | "unified boot splash",
    actual: string | undefined,
  ) => {
    const expected = expectedFor(token);
    const normalized = normalizeHex6(actual);
    if (normalized !== expected) {
      problems.push(`${label}: expected ${expected} (${token}), found ${actual ?? "missing"}`);
    }
  };

  const checkSrgb = (
    label: string,
    token: "--bg-shell" | "--bg-canvas" | "unified boot splash",
    channels: readonly [number, number, number] | null,
  ) => {
    const expected = expectedFor(token);
    if (!channels) {
      problems.push(`${label}: expected ${expected} (${token}), found missing/unparseable sRGB`);
      return;
    }
    if (!srgbMatchesHex(channels, expected)) {
      problems.push(
        `${label}: expected ${expected} (${token}), found ${formatSrgbChannels(channels)}`,
      );
    }
  };

  const themeMetaTag = /<meta\b[^>]*name=["']theme-color["'][^>]*>/i.exec(files.indexHtml)?.[0];
  checkHex(
    'index.html <meta name="theme-color">',
    "--bg-shell",
    /\bcontent=["']([^"']+)["']/i.exec(themeMetaTag ?? "")?.[1],
  );

  const headScript = /<script>([\s\S]*?)<\/script>/i.exec(files.indexHtml)?.[1] ?? "";
  const bootScriptPhoneMeta =
    /\(max-width:\s*767px\)[\s\S]*?meta\.setAttribute\(\s*["']content["']\s*,\s*["']([^"']+)["']\s*\)/.exec(
      headScript,
    )?.[1];
  checkHex("index.html phone theme-color script", "--bg-canvas", bootScriptPhoneMeta);

  const resetBlock = /@layer\s+reset\s*\{([\s\S]*?)<\/style>/i.exec(files.indexHtml)?.[1] ?? "";
  checkHex(
    "index.html @layer reset html, body background",
    "--bg-shell",
    /html\s*,\s*body\s*\{[^}]*\bbackground\s*:\s*(#[0-9a-fA-F]{3,6})\b/i.exec(resetBlock)?.[1],
  );
  const resetPhoneBody =
    /@media\s*\(\s*max-width\s*:\s*767px\s*\)\s*\{\s*html\s*,\s*body\s*\{([^}]*)\}\s*\}/i.exec(
      resetBlock,
    )?.[1] ?? "";
  checkHex(
    "index.html @layer reset phone html, body background",
    "--bg-canvas",
    /\bbackground\s*:\s*(#[0-9a-fA-F]{3,6})\b/i.exec(resetPhoneBody)?.[1],
  );

  const splashBlock = /#ren-boot-splash\s*\{([^}]*)\}/.exec(files.indexHtml)?.[1] ?? "";
  checkHex(
    "index.html #ren-boot-splash background",
    "unified boot splash",
    /\bbackground\s*:\s*(#[0-9a-fA-F]{3,6})\b/i.exec(splashBlock)?.[1],
  );

  try {
    const manifest: unknown = JSON.parse(files.manifest);
    const record =
      manifest && typeof manifest === "object" && !Array.isArray(manifest)
        ? (manifest as Record<string, unknown>)
        : {};
    checkHex(
      "public/manifest.webmanifest background_color",
      "unified boot splash",
      typeof record.background_color === "string" ? record.background_color : undefined,
    );
    checkHex(
      "public/manifest.webmanifest theme_color",
      "unified boot splash",
      typeof record.theme_color === "string" ? record.theme_color : undefined,
    );
  } catch {
    problems.push("public/manifest.webmanifest: invalid JSON");
  }

  checkHex(
    "src/lib/platform/themeColor.ts WIDE_THEME_COLOR",
    "--bg-shell",
    extractTsStringConst(files.themeColorTs, "src/lib/platform/themeColor.ts", "WIDE_THEME_COLOR"),
  );
  checkHex(
    "src/lib/platform/themeColor.ts PHONE_THEME_COLOR",
    "--bg-canvas",
    extractTsStringConst(files.themeColorTs, "src/lib/platform/themeColor.ts", "PHONE_THEME_COLOR"),
  );

  try {
    const conf: unknown = JSON.parse(files.tauriConf);
    const windows =
      conf &&
      typeof conf === "object" &&
      "app" in conf &&
      conf.app &&
      typeof conf.app === "object" &&
      "windows" in conf.app &&
      Array.isArray(conf.app.windows)
        ? conf.app.windows
        : [];
    const mainWindow = windows.find(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry) &&
        typeof entry === "object" &&
        (entry as { label?: unknown }).label === "main",
    );
    checkHex(
      "src-tauri/tauri.conf.json main window backgroundColor",
      "unified boot splash",
      typeof mainWindow?.backgroundColor === "string" ? mainWindow.backgroundColor : undefined,
    );
  } catch {
    problems.push("src-tauri/tauri.conf.json: invalid JSON");
  }

  const shellBgMatch = /const\s+SHELL_BG_RGB\s*:\s*\(f64,\s*f64,\s*f64\)\s*=\s*([^;]+);/.exec(
    files.tauriLibRs,
  );
  const shellBgRgb = shellBgMatch?.[1] ? parseRustRgbTuple(shellBgMatch[1]) : null;
  checkSrgb("src-tauri/src/lib.rs SHELL_BG_RGB", "--bg-shell", shellBgRgb);

  const launchBgMatch = /const\s+LAUNCH_BG_RGB\s*:\s*\(f64,\s*f64,\s*f64\)\s*=\s*([^;]+);/.exec(
    files.tauriLibRs,
  );
  const launchBgRgb = launchBgMatch?.[1] ? parseRustRgbTuple(launchBgMatch[1]) : null;
  checkSrgb("src-tauri/src/lib.rs LAUNCH_BG_RGB", "unified boot splash", launchBgRgb);

  const storyboardTag = /<color\b[^>]*key=["']backgroundColor["'][^>]*>/i.exec(
    files.launchStoryboard,
  )?.[0];
  const storyboardAttr = (name: string): number | null => {
    const raw = new RegExp(`\\b${name}=["']([^"']+)["']`, "i").exec(storyboardTag ?? "")?.[1];
    return raw !== undefined ? parseRustFloatExpr(raw) : null;
  };
  const sbR = storyboardAttr("red");
  const sbG = storyboardAttr("green");
  const sbB = storyboardAttr("blue");
  checkSrgb(
    "src-tauri/gen/apple/LaunchScreen.storyboard backgroundColor",
    "unified boot splash",
    sbR !== null && sbG !== null && sbB !== null ? [sbR, sbG, sbB] : null,
  );

  return problems;
}
