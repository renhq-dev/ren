import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SUPPORTED_LOCALES } from "../../src/lib/i18n/locales.ts";

export const NATIVE_INFO_PLIST_SOURCE_REL = "src/lib/i18n/native/infoPlist.json";
export const IOS_LPROJ_ROOT_REL = "src-tauri/gen/apple/ren_iOS";
export const MACOS_LPROJ_ROOT_REL = "src-tauri/lproj/macos";

export const IOS_INFO_PLIST_KEYS = [
  "NSCameraUsageDescription",
  "NSMicrophoneUsageDescription",
  "NSPhotoLibraryAddUsageDescription",
  "NSLocalNetworkUsageDescription",
];

export const MACOS_INFO_PLIST_KEYS = ["NSMicrophoneUsageDescription"];

const ALLOWED_KEYS = new Set(IOS_INFO_PLIST_KEYS);
const SUPPORTED_LOCALE_SET = new Set(SUPPORTED_LOCALES);

function hasDisallowedControlChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function escapeStringsValue(value) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
}

export function renderStringsFile(entries, keys) {
  return `${keys
    .map((key) => `"${escapeStringsValue(key)}" = "${escapeStringsValue(entries[key])}";`)
    .join("\n")}\n`;
}

function validateNativeInfoPlistSource(rootDir) {
  const errors = [];
  const sourcePath = path.join(rootDir, NATIVE_INFO_PLIST_SOURCE_REL);
  if (!existsSync(sourcePath)) {
    return { errors: [`${NATIVE_INFO_PLIST_SOURCE_REL}: file is missing`], data: null };
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(sourcePath, "utf8"));
  } catch (err) {
    return {
      errors: [
        `${NATIVE_INFO_PLIST_SOURCE_REL}: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      ],
      data: null,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      errors: [`${NATIVE_INFO_PLIST_SOURCE_REL}: root must be an object keyed by locale`],
      data: null,
    };
  }

  for (const locale of Object.keys(parsed)) {
    if (!SUPPORTED_LOCALE_SET.has(locale)) {
      errors.push(`${NATIVE_INFO_PLIST_SOURCE_REL}: unsupported locale "${locale}"`);
    }
  }

  for (const locale of SUPPORTED_LOCALES) {
    const entry = parsed[locale];
    if (!isPlainObject(entry)) {
      errors.push(`${NATIVE_INFO_PLIST_SOURCE_REL}: missing locale "${locale}"`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!ALLOWED_KEYS.has(key)) {
        errors.push(`${NATIVE_INFO_PLIST_SOURCE_REL} [${locale}]: unknown key "${key}"`);
      }
    }
    for (const key of IOS_INFO_PLIST_KEYS) {
      const value = entry[key];
      if (typeof value !== "string" || value.trim().length === 0) {
        errors.push(
          `${NATIVE_INFO_PLIST_SOURCE_REL} [${locale}]: "${key}" must be a non-empty string`,
        );
      } else if (hasDisallowedControlChar(value)) {
        errors.push(
          `${NATIVE_INFO_PLIST_SOURCE_REL} [${locale}]: "${key}" contains disallowed control characters`,
        );
      }
    }
  }

  return { errors, data: errors.length === 0 ? parsed : null };
}

function generateNativePlistFiles(rootDir) {
  const { errors, data } = validateNativeInfoPlistSource(rootDir);
  const files = new Map();
  if (errors.length > 0 || !data) {
    return { errors, files };
  }

  for (const locale of SUPPORTED_LOCALES) {
    const entry = data[locale];
    files.set(
      `${IOS_LPROJ_ROOT_REL}/${locale}.lproj/InfoPlist.strings`,
      renderStringsFile(entry, IOS_INFO_PLIST_KEYS),
    );
    files.set(
      `${MACOS_LPROJ_ROOT_REL}/${locale}.lproj/InfoPlist.strings`,
      renderStringsFile(entry, MACOS_INFO_PLIST_KEYS),
    );
  }

  return { errors: [], files };
}

function listExistingLprojFiles(rootDir, baseRel) {
  const dir = path.join(rootDir, baseRel);
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith(".lproj")) continue;
    const stringsPath = path.join(dir, entry.name, "InfoPlist.strings");
    if (existsSync(stringsPath)) {
      found.push(`${baseRel}/${entry.name}/InfoPlist.strings`);
    }
  }
  return found.sort((a, b) => a.localeCompare(b));
}

export function checkNativePlistFiles(rootDir) {
  const { errors, files } = generateNativePlistFiles(rootDir);
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const drift = [];
  const existing = new Set([
    ...listExistingLprojFiles(rootDir, IOS_LPROJ_ROOT_REL),
    ...listExistingLprojFiles(rootDir, MACOS_LPROJ_ROOT_REL),
  ]);

  for (const [relPath, expected] of files) {
    const fullPath = path.join(rootDir, relPath);
    if (!existsSync(fullPath)) {
      drift.push(`missing native localization file: ${relPath}`);
      continue;
    }
    const actual = readFileSync(fullPath, "utf8");
    if (actual !== expected) {
      drift.push(`out-of-date native localization file: ${relPath}`);
    }
    existing.delete(relPath);
  }

  for (const extra of existing) {
    drift.push(`unexpected stale native localization file: ${extra}`);
  }

  return { ok: drift.length === 0, errors: drift };
}

export function writeNativePlistFiles(rootDir) {
  const { errors, files } = generateNativePlistFiles(rootDir);
  if (errors.length > 0) {
    return { ok: false, errors, written: [] };
  }

  const existing = new Set([
    ...listExistingLprojFiles(rootDir, IOS_LPROJ_ROOT_REL),
    ...listExistingLprojFiles(rootDir, MACOS_LPROJ_ROOT_REL),
  ]);
  const written = [];

  for (const [relPath, content] of files) {
    const fullPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
    written.push(relPath);
    existing.delete(relPath);
  }

  for (const stale of existing) {
    rmSync(path.join(rootDir, stale), { force: true });
  }

  return { ok: true, errors: [], written };
}
