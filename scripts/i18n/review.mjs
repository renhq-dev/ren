import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { SUPPORTED_LOCALES } from "../../src/lib/i18n/locales.ts";
import { NATIVE_INFO_PLIST_SOURCE_REL } from "./nativePlist.mjs";
import { parseEnglishWhatsNew } from "./whats-new.mjs";

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function canonicalizeJson(value) {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalizeJson(value[key])]),
    );
  }
  return value;
}

export function sha256Canonical(value) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalizeJson(value)))
    .digest("hex");
}

function normalizeCatalogEntry(raw) {
  if (typeof raw === "string") return raw;
  if ("plural" in raw) {
    return {
      plural: raw.plural,
      ...(raw.allowMissingCount === true ? { allowMissingCount: true } : {}),
    };
  }
  return raw.rich === true ? { rich: true, message: raw.message } : raw.message;
}

export function domainDigest(file) {
  const entries = Object.entries(readJson(file));
  return sha256Canonical(
    Object.fromEntries(entries.map(([key, raw]) => [key, normalizeCatalogEntry(raw)])),
  );
}

export function reviewUpdates(rootDir, reviewedLocale) {
  const locales = SUPPORTED_LOCALES.filter((locale) => locale !== "en");
  if (reviewedLocale !== undefined && !locales.includes(reviewedLocale)) {
    throw new Error(`Expected a translation locale from ${locales.join(", ")}`);
  }
  const root = path.join(rootDir, "src/lib/i18n");
  const { version } = readJson(path.join(rootDir, "package.json"));
  const changelog = readFileSync(path.join(rootDir, "CHANGELOG.md"), "utf8");
  const english = parseEnglishWhatsNew(changelog, version, { exact: true });
  if (!english) throw new Error(`Missing English What's new for ${version}`);
  const native = readJson(path.join(rootDir, NATIVE_INFO_PLIST_SOURCE_REL));
  const enDir = path.join(root, "catalogs/en");
  const domains = readdirSync(enDir)
    .filter((file) => file.endsWith(".json"))
    .sort();
  const sources = new Map(domains.map((file) => [file, domainDigest(path.join(enDir, file))]));

  const updates = new Map();
  for (const locale of locales) {
    const file = `src/lib/i18n/review/${locale}.json`;
    const fullPath = path.join(rootDir, file);
    const current = existsSync(fullPath) ? readFileSync(fullPath, "utf8") : null;
    const previous = current === null ? null : JSON.parse(current);
    const glossaryRevision = sha256Canonical(
      readJson(path.join(root, "glossaries", `${locale}.json`)),
    );
    const entry = (prior, sourceDigest, translationDigest) => {
      const unchanged =
        previous?.locale === locale &&
        prior?.status === "reviewed" &&
        prior.sourceDigest === sourceDigest &&
        prior.translationDigest === translationDigest &&
        prior.glossaryRevision === glossaryRevision;
      return {
        status: reviewedLocale === locale || unchanged ? "reviewed" : "draft",
        sourceDigest,
        translationDigest,
        glossaryRevision,
      };
    };
    const catalogs = {};
    for (const [name, source] of sources) {
      const domain = path.basename(name, ".json");
      catalogs[domain] = entry(
        previous?.catalogs?.[domain],
        source,
        domainDigest(path.join(root, "catalogs", locale, name)),
      );
    }
    const markdown = readFileSync(
      path.join(root, "whats-new/locales", `${locale}.md`),
      "utf8",
    ).replace(/\r\n?/g, "\n");
    const manifest = {
      version: 1,
      locale,
      glossaryRevision,
      catalogs,
      whatsNew: {
        [english.version]: entry(
          previous?.whatsNew?.[english.version],
          english.sourceDigest,
          sha256Canonical(markdown),
        ),
      },
      native: {
        infoPlist: entry(
          previous?.native?.infoPlist,
          sha256Canonical(native.en),
          sha256Canonical(native[locale]),
        ),
      },
    };
    const content = JSON.stringify(manifest, null, 2) + "\n";
    if (current !== content) updates.set(file, content);
  }
  return updates;
}
