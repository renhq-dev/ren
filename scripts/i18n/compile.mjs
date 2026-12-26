import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ENABLED_LOCALES, SUPPORTED_LOCALES } from "../../src/lib/i18n/locales.ts";
import {
  PLURAL_CATEGORIES,
  extractPlainParams,
  extractRichStructure,
} from "../../src/lib/i18n/messages.ts";

const SEMANTIC_KEY_RE = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
const FORBIDDEN_MARKUP_RE = /<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s[^<>]*|\/)?>/;
const FORBIDDEN_MARKDOWN_LINK_RE = /\[[^\]]+\]\([^)\s][^)]*\)/;
const ALLOWED_ENTRY_KEYS = new Set([
  "message",
  "plural",
  "rich",
  "description",
  "placeholders",
  "slots",
  "allowMissingCount",
  "reviewDigest",
]);
const ALLOWED_PLACEHOLDER_TYPES = new Set(["string", "number"]);
const PLURAL_CATEGORY_SET = new Set(PLURAL_CATEGORIES);
const SUPPORTED_LOCALE_SET = new Set(SUPPORTED_LOCALES);
const ENABLED_LOCALE_SET = new Set(ENABLED_LOCALES);

const CATALOGS_REL = "src/lib/i18n/catalogs";
const GLOSSARIES_REL = "src/lib/i18n/glossaries";
const GENERATED_REL = "src/lib/i18n/generated";

function requiredPluralCategoriesForLocale(locale) {
  return [...new Intl.PluralRules(locale).resolvedOptions().pluralCategories];
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function listJsonFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function loadOxfmtOptions(rootDir) {
  const configPath = path.join(rootDir, ".oxfmtrc.json");
  if (!existsSync(configPath)) return {};
  const raw = JSON.parse(readFileSync(configPath, "utf8"));
  if (!isPlainObject(raw)) return {};
  const { $schema: _schema, ignorePatterns: _ignore, ...options } = raw;
  return options;
}

function parseCatalogEntry(locale, fileRel, key, raw, errors) {
  if (!SEMANTIC_KEY_RE.test(key)) {
    errors.push(
      `${fileRel}: invalid semantic key "${key}" (expected flat dotted camelCase like "settings.language.title")`,
    );
  }

  if (typeof raw === "string") {
    if (FORBIDDEN_MARKUP_RE.test(raw)) {
      errors.push(
        `${fileRel}: plain key "${key}" contains markup; mark rich keys with "rich": true`,
      );
    }
    if (FORBIDDEN_MARKDOWN_LINK_RE.test(raw)) {
      errors.push(
        `${fileRel}: plain key "${key}" contains Markdown link syntax; use a rich <slot> instead`,
      );
    }
    let params = [];
    try {
      params = [...extractPlainParams(raw)];
    } catch (err) {
      errors.push(`${fileRel}: key "${key}": ${err instanceof Error ? err.message : String(err)}`);
    }
    return {
      kind: "plain",
      compiled: raw,
      params,
      paramTypes: Object.fromEntries(params.map((name) => [name, "string"])),
      declaredParamTypes: {},
      slots: [],
      allowMissingCount: false,
    };
  }

  if (!isPlainObject(raw)) {
    errors.push(`${fileRel}: key "${key}" must be a string or an entry object`);
    return null;
  }

  for (const field of Object.keys(raw)) {
    if (!ALLOWED_ENTRY_KEYS.has(field)) {
      errors.push(`${fileRel}: key "${key}" has unknown field "${field}"`);
    }
  }

  const hasMessage = typeof raw.message === "string";
  const hasPlural = isPlainObject(raw.plural);
  const isRich = raw.rich === true;

  if (raw.rich !== undefined && typeof raw.rich !== "boolean") {
    errors.push(`${fileRel}: key "${key}" field "rich" must be a boolean`);
  }
  if (raw.allowMissingCount !== undefined && typeof raw.allowMissingCount !== "boolean") {
    errors.push(`${fileRel}: key "${key}" field "allowMissingCount" must be a boolean`);
  }
  if (raw.description !== undefined && typeof raw.description !== "string") {
    errors.push(`${fileRel}: key "${key}" field "description" must be a string`);
  }
  if (raw.reviewDigest !== undefined && typeof raw.reviewDigest !== "string") {
    errors.push(`${fileRel}: key "${key}" field "reviewDigest" must be a string`);
  }
  if (hasMessage && hasPlural) {
    errors.push(`${fileRel}: key "${key}" cannot declare both "message" and "plural"`);
    return null;
  }
  if (!hasMessage && !hasPlural) {
    errors.push(`${fileRel}: key "${key}" must declare either "message" or "plural"`);
    return null;
  }
  if (isRich && hasPlural) {
    errors.push(`${fileRel}: key "${key}" cannot combine "rich": true with "plural"`);
    return null;
  }
  if (!hasPlural && raw.allowMissingCount !== undefined) {
    errors.push(`${fileRel}: key "${key}" sets "allowMissingCount" on a non-plural entry`);
  }

  const declaredParamTypes = {};
  if (raw.placeholders !== undefined) {
    if (!isPlainObject(raw.placeholders)) {
      errors.push(`${fileRel}: key "${key}" field "placeholders" must be an object`);
    } else {
      for (const [paramName, meta] of Object.entries(raw.placeholders)) {
        if (!isPlainObject(meta)) {
          errors.push(
            `${fileRel}: key "${key}" placeholder "${paramName}" metadata must be an object`,
          );
          continue;
        }
        if (meta.type !== undefined) {
          if (typeof meta.type !== "string" || !ALLOWED_PLACEHOLDER_TYPES.has(meta.type)) {
            errors.push(
              `${fileRel}: key "${key}" placeholder "${paramName}" has invalid type "${String(meta.type)}"`,
            );
          } else {
            declaredParamTypes[paramName] = meta.type;
          }
        }
        if (meta.description !== undefined && typeof meta.description !== "string") {
          errors.push(
            `${fileRel}: key "${key}" placeholder "${paramName}" description must be a string`,
          );
        }
      }
    }
  }

  if (isRich) {
    if (FORBIDDEN_MARKDOWN_LINK_RE.test(raw.message)) {
      errors.push(
        `${fileRel}: rich key "${key}" contains Markdown link syntax; use a named <slot> instead`,
      );
    }
    let structure = { params: [], slots: [] };
    try {
      structure = extractRichStructure(raw.message);
    } catch (err) {
      errors.push(`${fileRel}: key "${key}": ${err instanceof Error ? err.message : String(err)}`);
    }
    if (structure.slots.length === 0) {
      errors.push(`${fileRel}: rich key "${key}" must contain at least one named <slot>`);
    }
    if (raw.slots !== undefined) {
      if (!isPlainObject(raw.slots)) {
        errors.push(`${fileRel}: key "${key}" field "slots" must be an object`);
      } else {
        const declaredSlots = Object.keys(raw.slots).sort((a, b) => a.localeCompare(b));
        if (declaredSlots.join(",") !== structure.slots.join(",")) {
          errors.push(
            `${fileRel}: rich key "${key}" declared slots [${declaredSlots.join(", ")}] do not match message slots [${structure.slots.join(", ")}]`,
          );
        }
      }
    }
    for (const declared of Object.keys(declaredParamTypes)) {
      if (!structure.params.includes(declared)) {
        errors.push(
          `${fileRel}: key "${key}" declares placeholder "${declared}" not present in message`,
        );
      }
    }
    const paramTypes = Object.fromEntries(
      structure.params.map((name) => [name, declaredParamTypes[name] ?? "string"]),
    );
    return {
      kind: "rich",
      compiled: raw.message,
      params: [...structure.params],
      paramTypes,
      declaredParamTypes,
      slots: [...structure.slots],
      allowMissingCount: false,
    };
  }

  if (hasMessage) {
    if (FORBIDDEN_MARKUP_RE.test(raw.message)) {
      errors.push(
        `${fileRel}: plain key "${key}" contains markup; mark rich keys with "rich": true`,
      );
    }
    if (FORBIDDEN_MARKDOWN_LINK_RE.test(raw.message)) {
      errors.push(
        `${fileRel}: plain key "${key}" contains Markdown link syntax; use a rich <slot> instead`,
      );
    }
    let params = [];
    try {
      params = [...extractPlainParams(raw.message)];
    } catch (err) {
      errors.push(`${fileRel}: key "${key}": ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const declared of Object.keys(declaredParamTypes)) {
      if (!params.includes(declared)) {
        errors.push(
          `${fileRel}: key "${key}" declares placeholder "${declared}" not present in message`,
        );
      }
    }
    const paramTypes = Object.fromEntries(
      params.map((name) => [name, declaredParamTypes[name] ?? "string"]),
    );
    return {
      kind: "plain",
      compiled: raw.message,
      params,
      paramTypes,
      declaredParamTypes,
      slots: [],
      allowMissingCount: false,
    };
  }

  const pluralObj = raw.plural;
  const allowMissingCount = raw.allowMissingCount === true;
  const compiledPlural = {};
  const allParams = new Set(["count"]);
  const requiredCategories = requiredPluralCategoriesForLocale(locale);

  for (const [category, branch] of Object.entries(pluralObj)) {
    if (!PLURAL_CATEGORY_SET.has(category)) {
      errors.push(`${fileRel}: plural key "${key}" has invalid category "${category}"`);
      continue;
    }
    if (typeof branch !== "string") {
      errors.push(`${fileRel}: plural key "${key}" branch "${category}" must be a string`);
      continue;
    }
    if (FORBIDDEN_MARKUP_RE.test(branch)) {
      errors.push(`${fileRel}: plural key "${key}" branch "${category}" contains markup`);
    }
    if (FORBIDDEN_MARKDOWN_LINK_RE.test(branch)) {
      errors.push(
        `${fileRel}: plural key "${key}" branch "${category}" contains Markdown link syntax`,
      );
    }
    try {
      const branchParams = extractPlainParams(branch);
      for (const name of branchParams) allParams.add(name);
      if (!allowMissingCount && !branchParams.includes("count")) {
        errors.push(
          `${fileRel}: plural key "${key}" branch "${category}" omits {count} without "allowMissingCount": true`,
        );
      }
    } catch (err) {
      errors.push(
        `${fileRel}: plural key "${key}" branch "${category}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    compiledPlural[category] = branch;
  }

  if (!Object.hasOwn(compiledPlural, "other")) {
    errors.push(`${fileRel}: plural key "${key}" is missing required "other" branch`);
  }
  for (const requiredCategory of requiredCategories) {
    if (!Object.hasOwn(compiledPlural, requiredCategory)) {
      errors.push(
        `${fileRel}: plural key "${key}" for locale "${locale}" is missing required CLDR category "${requiredCategory}"`,
      );
    }
  }

  const sortedParams = [...allParams].sort((a, b) => a.localeCompare(b));
  for (const declared of Object.keys(declaredParamTypes)) {
    if (!sortedParams.includes(declared)) {
      errors.push(
        `${fileRel}: plural key "${key}" declares placeholder "${declared}" not present in any branch`,
      );
    }
  }
  if (declaredParamTypes.count !== undefined && declaredParamTypes.count !== "number") {
    errors.push(`${fileRel}: plural key "${key}" placeholder "count" must have type "number"`);
  }
  const paramTypes = Object.fromEntries(
    sortedParams.map((name) => [
      name,
      name === "count" ? "number" : (declaredParamTypes[name] ?? "string"),
    ]),
  );

  return {
    kind: "plural",
    compiled: compiledPlural,
    params: sortedParams,
    paramTypes,
    declaredParamTypes,
    slots: [],
    allowMissingCount,
  };
}

function validateGlossaries(rootDir, errors) {
  const dir = path.join(rootDir, GLOSSARIES_REL);
  const schemaPath = path.join(dir, "schema.json");
  if (!existsSync(schemaPath)) {
    errors.push(`${GLOSSARIES_REL}/schema.json is missing`);
    return;
  }
  try {
    JSON.parse(readFileSync(schemaPath, "utf8"));
  } catch (err) {
    errors.push(
      `${GLOSSARIES_REL}/schema.json is invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const allowedTermKeys = new Set(["source", "target", "doNotTranslate", "notes"]);
  for (const fileName of listJsonFiles(dir)) {
    if (fileName === "schema.json") continue;
    const rel = `${GLOSSARIES_REL}/${fileName}`;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(path.join(dir, fileName), "utf8"));
    } catch (err) {
      errors.push(`${rel}: invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (!isPlainObject(parsed)) {
      errors.push(`${rel}: glossary root must be an object`);
      continue;
    }
    for (const key of Object.keys(parsed)) {
      if (key !== "locale" && key !== "terms") {
        errors.push(`${rel}: unknown top-level key "${key}"`);
      }
    }
    const expectedLocale = fileName.slice(0, -".json".length);
    if (typeof parsed.locale !== "string" || !SUPPORTED_LOCALE_SET.has(parsed.locale)) {
      errors.push(`${rel}: invalid locale "${String(parsed.locale)}"`);
    } else if (parsed.locale !== expectedLocale) {
      errors.push(
        `${rel}: glossary locale "${parsed.locale}" does not match filename "${expectedLocale}"`,
      );
    }
    if (!Array.isArray(parsed.terms)) {
      errors.push(`${rel}: "terms" must be an array`);
      continue;
    }
    const seenSources = new Set();
    for (let i = 0; i < parsed.terms.length; i++) {
      const term = parsed.terms[i];
      if (!isPlainObject(term)) {
        errors.push(`${rel}: terms[${i}] must be an object`);
        continue;
      }
      for (const field of Object.keys(term)) {
        if (!allowedTermKeys.has(field)) {
          errors.push(`${rel}: terms[${i}] has unknown field "${field}"`);
        }
      }
      if (typeof term.source !== "string" || term.source.length === 0) {
        errors.push(`${rel}: terms[${i}].source must be a non-empty string`);
      } else if (seenSources.has(term.source)) {
        errors.push(`${rel}: duplicate glossary source term "${term.source}"`);
      } else {
        seenSources.add(term.source);
      }
      if (typeof term.target !== "string" || term.target.length === 0) {
        errors.push(`${rel}: terms[${i}].target must be a non-empty string`);
      }
      if (term.doNotTranslate !== undefined && typeof term.doNotTranslate !== "boolean") {
        errors.push(`${rel}: terms[${i}].doNotTranslate must be a boolean`);
      }
      if (term.notes !== undefined && typeof term.notes !== "string") {
        errors.push(`${rel}: terms[${i}].notes must be a string`);
      }
    }
  }
}

export function validateI18nCatalogs(rootDir) {
  const errors = [];
  const catalogsRoot = path.join(rootDir, CATALOGS_REL);
  const byLocale = new Map();
  const startupByLocale = new Map();

  if (!existsSync(catalogsRoot)) {
    return {
      errors: [`${CATALOGS_REL} directory does not exist`],
      byLocale,
      startupByLocale,
      startupKeys: [],
    };
  }

  for (const entry of readdirSync(catalogsRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && !SUPPORTED_LOCALE_SET.has(entry.name)) {
      errors.push(`${CATALOGS_REL}/${entry.name}: unsupported locale directory`);
    }
  }

  for (const locale of SUPPORTED_LOCALES) {
    const localeDir = path.join(catalogsRoot, locale);
    const entries = new Map();
    const startupEntries = new Map();
    byLocale.set(locale, entries);
    startupByLocale.set(locale, startupEntries);

    if (!existsSync(localeDir)) {
      errors.push(`${CATALOGS_REL}/${locale}: missing locale directory`);
      continue;
    }

    const files = listJsonFiles(localeDir);
    if (!files.includes("startup.json")) {
      errors.push(`${CATALOGS_REL}/${locale}/startup.json: required startup catalog is missing`);
    }

    for (const fileName of files) {
      const fileRel = `${CATALOGS_REL}/${locale}/${fileName}`;
      let parsed;
      try {
        parsed = JSON.parse(readFileSync(path.join(localeDir, fileName), "utf8"));
      } catch (err) {
        errors.push(
          `${fileRel}: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      if (!isPlainObject(parsed)) {
        errors.push(`${fileRel}: catalog root must be a flat JSON object`);
        continue;
      }
      for (const [key, raw] of Object.entries(parsed)) {
        if (entries.has(key)) {
          errors.push(`${fileRel}: duplicate key "${key}" already declared in another domain file`);
          continue;
        }
        const entry = parseCatalogEntry(locale, fileRel, key, raw, errors);
        if (!entry) continue;
        if (fileName === "startup.json") {
          if (entry.kind !== "plain" || entry.params.length > 0) {
            errors.push(
              `${fileRel}: startup key "${key}" must be a plain zero-parameter emergency string`,
            );
          } else {
            startupEntries.set(key, entry.compiled);
          }
        }
        entries.set(key, entry);
      }
    }
  }

  const enEntries = byLocale.get("en") ?? new Map();
  const enStartup = startupByLocale.get("en") ?? new Map();
  const startupKeys = [...enStartup.keys()].sort((a, b) => a.localeCompare(b));

  for (const locale of SUPPORTED_LOCALES) {
    if (locale === "en") continue;
    const entries = byLocale.get(locale) ?? new Map();
    const startupEntries = startupByLocale.get(locale) ?? new Map();

    for (const key of startupKeys) {
      if (!startupEntries.has(key)) {
        errors.push(
          `${CATALOGS_REL}/${locale}/startup.json: missing required startup key "${key}"`,
        );
      }
    }
    for (const key of startupEntries.keys()) {
      if (!enStartup.has(key)) {
        errors.push(`${CATALOGS_REL}/${locale}/startup.json: unknown startup key "${key}"`);
      }
    }

    for (const [key, entry] of entries) {
      const enEntry = enEntries.get(key);
      if (!enEntry) {
        errors.push(`${CATALOGS_REL}/${locale}: orphan key "${key}" does not exist in en`);
        continue;
      }
      if (entry.kind !== enEntry.kind) {
        errors.push(
          `${CATALOGS_REL}/${locale}: key "${key}" kind "${entry.kind}" does not match en kind "${enEntry.kind}"`,
        );
      }
      if (entry.params.join(",") !== enEntry.params.join(",")) {
        errors.push(
          `${CATALOGS_REL}/${locale}: key "${key}" placeholders [${entry.params.join(", ")}] do not match en [${enEntry.params.join(", ")}]`,
        );
      }
      for (const [paramName, declaredType] of Object.entries(entry.declaredParamTypes)) {
        const expectedType = enEntry.paramTypes[paramName];
        if (expectedType && declaredType !== expectedType) {
          errors.push(
            `${CATALOGS_REL}/${locale}: key "${key}" placeholder "${paramName}" type "${declaredType}" does not match en type "${expectedType}"`,
          );
        }
      }
      if (entry.slots.join(",") !== enEntry.slots.join(",")) {
        errors.push(
          `${CATALOGS_REL}/${locale}: key "${key}" slots [${entry.slots.join(", ")}] do not match en [${enEntry.slots.join(", ")}]`,
        );
      }
      if (entry.allowMissingCount !== enEntry.allowMissingCount) {
        errors.push(
          `${CATALOGS_REL}/${locale}: key "${key}" allowMissingCount must match en (${String(enEntry.allowMissingCount)})`,
        );
      }
    }

    if (ENABLED_LOCALE_SET.has(locale)) {
      for (const key of enEntries.keys()) {
        if (!entries.has(key)) {
          errors.push(`${CATALOGS_REL}/${locale}: enabled locale is missing key "${key}"`);
        }
      }
    }
  }

  validateGlossaries(rootDir, errors);

  return { errors, byLocale, startupByLocale, startupKeys };
}

function formatPropKey(key) {
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
}

function formatParamsType(paramTypes) {
  const keys = Object.keys(paramTypes).sort((a, b) => a.localeCompare(b));
  if (keys.length === 0) return "never";
  const fields = keys.map((name) => `readonly ${formatPropKey(name)}: ${paramTypes[name]}`);
  return `{ ${fields.join("; ")} }`;
}

function renderTypesTs(enEntries, startupKeys) {
  const sortedKeys = [...enEntries.keys()].sort((a, b) => a.localeCompare(b));
  const plainLines = [];
  const richLines = [];

  for (const key of sortedKeys) {
    const entry = enEntries.get(key);
    if (!entry) continue;
    if (entry.kind === "rich") {
      const paramsType = formatParamsType(entry.paramTypes);
      const slotsType = entry.slots.map((slot) => JSON.stringify(slot)).join(" | ");
      richLines.push(
        `  ${formatPropKey(key)}: { readonly params: ${paramsType}; readonly slots: ${slotsType} };`,
      );
    } else {
      const argsType = formatParamsType(entry.paramTypes);
      plainLines.push(`  ${formatPropKey(key)}: ${argsType};`);
    }
  }

  const startupDecl =
    startupKeys.length === 1
      ? [`export type StartupMessageKey = ${JSON.stringify(startupKeys[0])};`]
      : [
          "export type StartupMessageKey =",
          `${startupKeys.map((key) => `  | ${JSON.stringify(key)}`).join("\n")};`,
        ];

  return [
    "export interface PlainMessageArgs {",
    ...plainLines,
    "}",
    "",
    "export interface RichMessageSpec {",
    ...richLines,
    "}",
    "",
    "export type PlainMessageKey = keyof PlainMessageArgs;",
    "",
    "export type RichMessageKey = keyof RichMessageSpec;",
    "",
    "export type MessageKey = PlainMessageKey | RichMessageKey;",
    "",
    ...startupDecl,
    "",
  ].join("\n");
}

function renderStartupTs(startupByLocale, startupKeys) {
  const localeBlocks = [];
  for (const locale of SUPPORTED_LOCALES) {
    const entries = startupByLocale.get(locale) ?? new Map();
    const lines = startupKeys.map(
      (key) => `    ${formatPropKey(key)}: ${JSON.stringify(entries.get(key) ?? "")},`,
    );
    localeBlocks.push(`  ${formatPropKey(locale)}: {`, ...lines, "  },");
  }

  return [
    'import type { Locale } from "../locales.ts";',
    'import type { StartupMessageKey } from "./types.ts";',
    "",
    "export const STARTUP_CATALOGS: Readonly<",
    "  Record<Locale, Readonly<Record<StartupMessageKey, string>>>",
    "> = {",
    ...localeBlocks,
    "};",
    "",
  ].join("\n");
}

function renderLoadersTs() {
  const loaderLines = SUPPORTED_LOCALES.map(
    (locale) => `  ${formatPropKey(locale)}: () => import("./catalogs/${locale}.ts"),`,
  );

  return [
    'import type { Locale } from "../locales.ts";',
    'import type { CompiledCatalog } from "../messages.ts";',
    "",
    "export type LazyCatalogLoader = () => Promise<{ readonly catalog: CompiledCatalog }>;",
    "",
    "export const CATALOG_LOADERS: Readonly<Record<Locale, LazyCatalogLoader>> = {",
    ...loaderLines,
    "};",
    "",
  ].join("\n");
}

function renderCompiledCatalogTs(compiledMap) {
  const sortedKeys = [...compiledMap.keys()].sort((a, b) => a.localeCompare(b));
  const lines = [];
  for (const key of sortedKeys) {
    const value = compiledMap.get(key);
    if (typeof value === "string") {
      lines.push(`  ${formatPropKey(key)}: ${JSON.stringify(value)},`);
    } else {
      const branchOrder = PLURAL_CATEGORIES.filter((cat) => Object.hasOwn(value, cat));
      const branchLines = branchOrder.map(
        (cat) => `    ${formatPropKey(cat)}: ${JSON.stringify(value[cat])},`,
      );
      lines.push(`  ${formatPropKey(key)}: {`, ...branchLines, "  },");
    }
  }

  return [
    'import type { CompiledCatalog } from "../../messages.ts";',
    "",
    "export const catalog: CompiledCatalog = {",
    ...lines,
    "};",
    "",
  ].join("\n");
}

const GENERATED_NORM_RE =
  /"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|(?<=[=:])\s*\||[;,](?=\s*\})|\s+/g;

function isIdentChar(code) {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36
  );
}

function normalizeStringLiteral(lit) {
  const inner = lit.slice(1, -1).replace(/\\(.)|"/g, (match, escaped) => {
    if (match === '"') return '\\"';
    if (escaped === "'") return "'";
    return match;
  });
  return `"${inner}"`;
}

function canonicalizeGeneratedTs(code) {
  return code.replace(GENERATED_NORM_RE, (match, offset, source) => {
    const first = match[0];
    if (first === '"') return match;
    if (first === "'") return normalizeStringLiteral(match);
    if (first === ";" || first === "," || match.endsWith("|")) return "";
    const prev = offset > 0 ? source.charCodeAt(offset - 1) : 0;
    const next =
      offset + match.length < source.length ? source.charCodeAt(offset + match.length) : 0;
    return isIdentChar(prev) && isIdentChar(next) ? " " : "";
  });
}

function renderGeneratedArtifacts(rootDir) {
  const validation = validateI18nCatalogs(rootDir);
  const files = new Map();
  if (validation.errors.length > 0) {
    return { errors: validation.errors, files };
  }

  const enEntries = validation.byLocale.get("en") ?? new Map();
  files.set(`${GENERATED_REL}/types.ts`, renderTypesTs(enEntries, validation.startupKeys));
  files.set(
    `${GENERATED_REL}/startup.ts`,
    renderStartupTs(validation.startupByLocale, validation.startupKeys),
  );
  files.set(`${GENERATED_REL}/loaders.ts`, renderLoadersTs());

  for (const locale of SUPPORTED_LOCALES) {
    const entries = validation.byLocale.get(locale) ?? new Map();
    const compiled = new Map();
    for (const [key, entry] of entries) {
      compiled.set(key, entry.compiled);
    }
    files.set(`${GENERATED_REL}/catalogs/${locale}.ts`, renderCompiledCatalogTs(compiled));
  }

  return { errors: [], files };
}

export async function generateI18nArtifacts(rootDir) {
  const { errors, files: rawFiles } = renderGeneratedArtifacts(rootDir);
  const files = new Map();
  if (errors.length > 0) {
    return { errors, files };
  }

  const { format: oxfmtFormat } = await import("oxfmt");
  const oxfmtOptions = loadOxfmtOptions(rootDir);
  const formattedEntries = await Promise.all(
    [...rawFiles.entries()].map(async ([relPath, code]) => {
      const formatted = await oxfmtFormat(relPath, code, oxfmtOptions);
      if (formatted.errors.length > 0) {
        throw new Error(`oxfmt failed on ${relPath}: ${formatted.errors.map(String).join("; ")}`);
      }
      return [relPath, formatted.code];
    }),
  );

  for (const [relPath, code] of formattedEntries) {
    files.set(relPath, code);
  }

  return { errors: [], files };
}

function listExistingGeneratedFiles(rootDir) {
  const dir = path.join(rootDir, GENERATED_REL);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replace(/\\/g, "/"))
    .filter((entry) => entry.endsWith(".ts"))
    .map((entry) => `${GENERATED_REL}/${entry}`)
    .sort((a, b) => a.localeCompare(b));
}

export function checkGeneratedArtifacts(rootDir) {
  const { errors, files } = renderGeneratedArtifacts(rootDir);
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const drift = [];
  const existing = new Set(listExistingGeneratedFiles(rootDir));

  for (const [relPath, expected] of files) {
    const fullPath = path.join(rootDir, relPath);
    if (!existsSync(fullPath)) {
      drift.push(`missing generated file: ${relPath}`);
      continue;
    }
    const actual = readFileSync(fullPath, "utf8");
    if (
      actual !== expected &&
      canonicalizeGeneratedTs(actual) !== canonicalizeGeneratedTs(expected)
    ) {
      drift.push(`out-of-date generated file: ${relPath}`);
    }
    existing.delete(relPath);
  }

  for (const extra of existing) {
    drift.push(`unexpected stale generated file: ${extra}`);
  }

  return { ok: drift.length === 0, errors: drift };
}

export async function writeGeneratedArtifacts(rootDir) {
  const { errors, files } = await generateI18nArtifacts(rootDir);
  if (errors.length > 0) {
    return { ok: false, errors, written: [] };
  }

  const existing = new Set(listExistingGeneratedFiles(rootDir));
  const written = [];

  for (const [relPath, content] of files) {
    const fullPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
    written.push(relPath);
    existing.delete(relPath);
  }

  for (const extra of existing) {
    rmSync(path.join(rootDir, extra), { force: true });
  }

  return { ok: true, errors: [], written };
}
