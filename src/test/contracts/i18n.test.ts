import crypto from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
import { checkGeneratedArtifacts, validateI18nCatalogs } from "../../../scripts/i18n/compile.mjs";
import {
  ASC_MAX_CHARS,
  parseEnglishWhatsNew,
  validateWhatsNew,
} from "../../../scripts/i18n/whats-new.mjs";
import { SUPPORTED_LOCALES } from "../../lib/i18n/locales.ts";
import { childNodes, isNode, type AstNode } from "../ast";
import {
  allCopy,
  collectCopy,
  computeCopyBaseline,
  diffCopyBaseline,
  type CopyBaselineSnapshot,
} from "./copyCorpus";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const BASELINE_PATH = path.resolve(import.meta.dirname, "copyCorpusBaseline.json");

const NODE_SHARED_I18N_FILES = [
  "src/lib/i18n/locales.ts",
  "src/lib/i18n/format.ts",
  "src/lib/i18n/messages.ts",
  "src/lib/i18n/startup.ts",
  "src/lib/i18n/generated/types.ts",
  "src/lib/i18n/generated/startup.ts",
] as const;

const EAGER_I18N_FILES = [
  "src/lib/i18n/locales.ts",
  "src/lib/i18n/format.ts",
  "src/lib/i18n/messages.ts",
  "src/lib/i18n/startup.ts",
  "src/lib/i18n/runtime.ts",
] as const;

const BROWSER_GLOBALS = new Set([
  "window",
  "document",
  "navigator",
  "localStorage",
  "sessionStorage",
  "location",
]);

const GLOBAL_RECEIVERS = new Set(["globalThis", "self", "window"]);

const NODE_EXT = /\.(?:ts|mjs|js|json)$/;

function memberPropertyName(node: AstNode): string | null {
  if (!isNode(node.property)) return null;
  if (
    !node.computed &&
    node.property.type === "Identifier" &&
    typeof node.property.name === "string"
  ) {
    return node.property.name;
  }
  if (
    node.computed &&
    node.property.type === "Literal" &&
    typeof node.property.value === "string"
  ) {
    return node.property.value;
  }
  return null;
}

function checkRelativeSpecifier(fileRel: string, kind: string, spec: string, issues: string[]) {
  if (spec === "solid-js" || spec.startsWith("solid-js/")) {
    issues.push(`${fileRel}: Node-shared i18n module must not import "${spec}"`);
    return;
  }
  if (!spec.startsWith(".")) return;
  if (!NODE_EXT.test(spec)) {
    issues.push(
      `${fileRel}: relative ${kind} "${spec}" must include an explicit .ts/.mjs/.js/.json extension`,
    );
    return;
  }
  const targetRel = path.posix.normalize(path.posix.join(path.posix.dirname(fileRel), spec));
  if (!existsSync(path.join(ROOT, targetRel))) {
    issues.push(`${fileRel}: relative ${kind} "${spec}" does not exist at ${targetRel}`);
  }
}

function inspectNodePurity(fileRel: string, code: string): string[] {
  const issues: string[] = [];
  const parsed = parseSync(fileRel, code, { lang: "ts" });
  if (parsed.errors.length > 0) {
    return [`${fileRel}: failed to parse`];
  }

  for (const item of parsed.module.staticImports) {
    const isRuntime = item.entries.length === 0 || item.entries.some((entry) => !entry.isType);
    if (!isRuntime) continue;
    checkRelativeSpecifier(fileRel, "runtime import", item.moduleRequest.value, issues);
  }

  for (const item of parsed.module.dynamicImports) {
    const raw = code.slice(item.moduleRequest.start, item.moduleRequest.end).trim();
    const quoteMatch = /^["']([^"']+)["']$/.exec(raw);
    const templateSpec =
      !quoteMatch && raw.startsWith("`") && raw.endsWith("`") && !raw.includes("${")
        ? raw.slice(1, -1)
        : undefined;
    const spec = quoteMatch?.[1] ?? templateSpec;
    if (spec !== undefined) {
      checkRelativeSpecifier(fileRel, "dynamic import", spec, issues);
    } else {
      issues.push(
        `${fileRel}: Node-shared i18n module must not use dynamic import with non-literal specifier ${raw}`,
      );
    }
  }

  for (const item of parsed.module.staticExports) {
    for (const entry of item.entries) {
      if (!entry.moduleRequest || entry.isType) continue;
      checkRelativeSpecifier(fileRel, "runtime re-export", entry.moduleRequest.value, issues);
    }
  }

  const walkWithParent = (node: AstNode, parent: AstNode | null): void => {
    if (
      node.type.startsWith("TS") &&
      node.type !== "TSAsExpression" &&
      node.type !== "TSSatisfiesExpression"
    ) {
      return;
    }
    if (node.type === "MetaProperty") {
      issues.push(`${fileRel}: Node-shared i18n module must not reference import.meta`);
      return;
    }
    if (node.type === "ObjectPattern" && Array.isArray(node.properties)) {
      const rhs =
        parent?.type === "VariableDeclarator" && parent.id === node && isNode(parent.init)
          ? parent.init
          : (parent?.type === "AssignmentExpression" || parent?.type === "AssignmentPattern") &&
              parent.left === node &&
              isNode(parent.right)
            ? parent.right
            : null;
      if (
        rhs?.type === "Identifier" &&
        typeof rhs.name === "string" &&
        GLOBAL_RECEIVERS.has(rhs.name)
      ) {
        for (const prop of node.properties) {
          if (!isNode(prop) || (prop.type !== "Property" && prop.type !== "ObjectProperty")) {
            continue;
          }
          const keyNode = prop.key;
          const keyName =
            isNode(keyNode) && keyNode.type === "Identifier" && typeof keyNode.name === "string"
              ? keyNode.name
              : isNode(keyNode) && keyNode.type === "Literal" && typeof keyNode.value === "string"
                ? keyNode.value
                : null;
          if (keyName && BROWSER_GLOBALS.has(keyName)) {
            issues.push(
              `${fileRel}: Node-shared i18n module destructures browser global "${rhs.name}.${keyName}"`,
            );
          }
        }
      }
    }
    if (node.type === "MemberExpression" && isNode(node.object)) {
      const obj = node.object;
      const prop = memberPropertyName(node);
      if (
        obj.type === "Identifier" &&
        typeof obj.name === "string" &&
        GLOBAL_RECEIVERS.has(obj.name) &&
        prop !== null &&
        BROWSER_GLOBALS.has(prop)
      ) {
        issues.push(
          `${fileRel}: Node-shared i18n module accesses browser global "${obj.name}.${prop}"`,
        );
      }
    }
    if (
      node.type === "Identifier" &&
      typeof node.name === "string" &&
      BROWSER_GLOBALS.has(node.name)
    ) {
      const isNonReference =
        parent !== null &&
        ((parent.type === "MemberExpression" && !parent.computed && parent.property === node) ||
          ((parent.type === "Property" || parent.type === "ObjectProperty") &&
            !parent.computed &&
            parent.key === node) ||
          parent.type === "ImportSpecifier" ||
          (parent.type === "VariableDeclarator" && parent.id === node));
      if (!isNonReference) {
        issues.push(`${fileRel}: Node-shared i18n module references browser global "${node.name}"`);
      }
    }
    for (const child of childNodes(node)) walkWithParent(child, node);
  };

  walkWithParent(parsed.program as unknown as AstNode, null);

  return issues;
}

function findStaticCatalogImports(fileRel: string, code: string): string[] {
  const parsed = parseSync(fileRel, code, { lang: "ts" });
  if (parsed.errors.length > 0) throw new Error(`${fileRel} does not parse`);
  const offenders: string[] = [];
  for (const item of parsed.module.staticImports) {
    const spec = item.moduleRequest.value;
    if (spec.includes("generated/catalogs/")) {
      offenders.push(`${fileRel}: static import "${spec}"`);
    }
  }
  return offenders;
}

function inspectLoadersIsolation(code: string): string[] {
  const parsed = parseSync("src/lib/i18n/generated/loaders.ts", code, { lang: "ts" });
  if (parsed.errors.length > 0) return ["loaders.ts failed to parse"];
  const issues: string[] = [];
  for (const item of parsed.module.staticImports) {
    const isRuntime = item.entries.length === 0 || item.entries.some((entry) => !entry.isType);
    if (isRuntime) {
      issues.push(`loaders.ts must not have runtime static import "${item.moduleRequest.value}"`);
    }
  }
  const dynamicTargets: string[] = [];
  for (const item of parsed.module.dynamicImports) {
    const raw = code.slice(item.moduleRequest.start, item.moduleRequest.end).trim();
    const match = /^["'](\.\/catalogs\/[a-zA-Z0-9-]+\.ts)["']$/.exec(raw);
    if (!match?.[1]) {
      issues.push(`loaders.ts dynamic import must use a static literal catalog path, got ${raw}`);
    } else {
      dynamicTargets.push(match[1]);
    }
  }
  for (const locale of SUPPORTED_LOCALES) {
    const expected = `./catalogs/${locale}.ts`;
    if (!dynamicTargets.includes(expected)) {
      issues.push(`loaders.ts missing lazy dynamic loader for ${expected}`);
    }
  }
  if (!dynamicTargets.includes("./catalogs/en-XA.ts")) {
    issues.push("loaders.ts missing lazy dynamic loader for ./catalogs/en-XA.ts");
  }
  return issues;
}

function inspectWhatsNewLoadersIsolation(code: string): string[] {
  const parsed = parseSync("src/lib/i18n/whats-new/loaders.ts", code, { lang: "ts" });
  if (parsed.errors.length > 0) return ["whats-new/loaders.ts failed to parse"];
  const issues: string[] = [];
  for (const item of parsed.module.staticImports) {
    const isRuntime = item.entries.length === 0 || item.entries.some((entry) => !entry.isType);
    if (isRuntime) {
      issues.push(
        `whats-new/loaders.ts must not have runtime static import "${item.moduleRequest.value}"`,
      );
    }
  }
  const dynamicTargets: string[] = [];
  for (const item of parsed.module.dynamicImports) {
    const raw = code.slice(item.moduleRequest.start, item.moduleRequest.end).trim();
    const match = /^["'](virtual:ren-whats-new\/[a-zA-Z0-9-]+)["']$/.exec(raw);
    if (!match?.[1]) {
      issues.push(
        `whats-new/loaders.ts dynamic import must use a static literal virtual path, got ${raw}`,
      );
    } else {
      dynamicTargets.push(match[1]);
    }
  }
  for (const locale of SUPPORTED_LOCALES) {
    const expected = `virtual:ren-whats-new/${locale}`;
    if (!dynamicTargets.includes(expected)) {
      issues.push(`whats-new/loaders.ts missing lazy dynamic loader for ${expected}`);
    }
  }
  if (!dynamicTargets.includes("virtual:ren-whats-new/en-XA")) {
    issues.push("whats-new/loaders.ts missing lazy dynamic loader for virtual:ren-whats-new/en-XA");
  }
  return issues;
}

function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareCodeUnit)) {
      out[key] = canonicalizeJson(record[key]);
    }
    return out;
  }
  return value;
}

function sha256Canonical(value: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalizeJson(value)))
    .digest("hex");
}

function normalizeCatalogEntry(raw: unknown): unknown {
  if (typeof raw === "string") return raw;
  if (raw !== null && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if ("plural" in obj) {
      return {
        plural: canonicalizeJson(obj.plural),
        ...(obj.allowMissingCount === true ? { allowMissingCount: true } : {}),
      };
    }
    if ("message" in obj) {
      return obj.rich === true ? { rich: true, message: obj.message } : obj.message;
    }
  }
  return raw;
}

function normalizeDomainCatalog(filePath: string): Record<string, unknown> {
  const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw).sort(compareCodeUnit)) {
    out[key] = normalizeCatalogEntry(raw[key]);
  }
  return out;
}

function findRuntimeReviewImports(dir: string, issues: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "test" || entry.name === "review") continue;
      findRuntimeReviewImports(full, issues);
      continue;
    }
    if (!/\.(?:ts|tsx|js|mjs)$/.test(entry.name) || entry.name.endsWith(".test.ts")) continue;
    const code = readFileSync(full, "utf8");
    if (!code.includes("review/")) continue;
    const rel = path.relative(ROOT, full);
    const parsed = parseSync(rel, code, { lang: entry.name.endsWith(".tsx") ? "tsx" : "ts" });
    for (const item of parsed.module.staticImports) {
      if (item.moduleRequest.value.includes("review/")) {
        issues.push(`${rel}: static import "${item.moduleRequest.value}"`);
      }
    }
    for (const item of parsed.module.dynamicImports) {
      const raw = code.slice(item.moduleRequest.start, item.moduleRequest.end).trim();
      if (raw.includes("review/")) {
        issues.push(`${rel}: dynamic import ${raw}`);
      }
    }
  }
}

describe("i18n contracts", () => {
  it("validates all source catalogs and glossaries with zero errors", () => {
    const result = validateI18nCatalogs(ROOT);
    expect(result.errors).toEqual([]);

    const enEntries = result.byLocale.get("en");
    expect(enEntries).toBeDefined();
    const expectedKeys = [...(enEntries?.keys() ?? [])].sort((a, b) => a.localeCompare(b));
    expect(expectedKeys.length).toBeGreaterThan(0);

    for (const locale of SUPPORTED_LOCALES) {
      const localeKeys = [...(result.byLocale.get(locale)?.keys() ?? [])].sort((a, b) =>
        a.localeCompare(b),
      );
      expect(localeKeys, `${locale} catalog key parity with en`).toEqual(expectedKeys);
    }
  });

  it("keeps locked 9-locale glossaries complete, brand-safe, and authentic across zh-Hans vs zh-Hant", () => {
    interface GlossaryFile {
      locale: string;
      terms: { source: string; target: string; doNotTranslate?: boolean; notes?: string }[];
    }
    const byLocale = new Map<string, GlossaryFile>();
    for (const locale of SUPPORTED_LOCALES) {
      const filePath = path.join(ROOT, "src/lib/i18n/glossaries", `${locale}.json`);
      expect(existsSync(filePath), `glossary exists for ${locale}`).toBe(true);
      byLocale.set(locale, JSON.parse(readFileSync(filePath, "utf8")) as GlossaryFile);
    }

    const enGlossary = byLocale.get("en")!;
    const expectedSources = enGlossary.terms
      .map((t) => t.source)
      .sort((a, b) => a.localeCompare(b));
    expect(expectedSources.length).toBeGreaterThanOrEqual(80);

    for (const locale of SUPPORTED_LOCALES) {
      const glossary = byLocale.get(locale)!;
      expect(glossary.locale).toBe(locale);
      const sources = glossary.terms.map((t) => t.source).sort((a, b) => a.localeCompare(b));
      expect(sources, `${locale} glossary source terms match en`).toEqual(expectedSources);
      for (const term of glossary.terms.filter((t) => t.doNotTranslate)) {
        expect(term.target, `${locale} DNT term "${term.source}"`).toBe(term.source);
      }
    }

    const zhHansMap = new Map(byLocale.get("zh-Hans")!.terms.map((t) => [t.source, t.target]));
    const zhHantMap = new Map(byLocale.get("zh-Hant")!.terms.map((t) => [t.source, t.target]));
    for (const key of [
      "Thread",
      "Harness",
      "Project",
      "Files",
      "Terminal",
      "Schedule",
      "Profile",
      "Queue",
      "Archive",
      "Dismiss",
      "Folder",
      "Main checkout",
    ]) {
      expect(zhHansMap.get(key), `zh-Hans vs zh-Hant distinction for "${key}"`).not.toBe(
        zhHantMap.get(key),
      );
    }
  });

  it("validates localized What's new and App Store summaries across all 9 locales", () => {
    const validation = validateWhatsNew({ rootDir: ROOT, allLocales: true });
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);

    for (const locale of SUPPORTED_LOCALES) {
      const ascText = validation.ascByLocale.get(locale) ?? "";
      expect(ascText.trim().length, `${locale} ASC summary non-empty`).toBeGreaterThan(0);
      expect(ascText.length, `${locale} ASC summary <= ${ASC_MAX_CHARS}`).toBeLessThanOrEqual(
        ASC_MAX_CHARS,
      );
    }
  });

  it("binds translation review metadata to live source, translation, and glossary digests outside client bundles", () => {
    interface ReviewEntry {
      status: string;
      sourceDigest: string;
      translationDigest: string;
      glossaryRevision: string;
    }
    interface ReviewManifest {
      version: number;
      locale: string;
      glossaryRevision: string;
      catalogs: Record<string, ReviewEntry>;
      whatsNew: Record<string, ReviewEntry>;
      native: { infoPlist: ReviewEntry };
    }

    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
      version: string;
    };
    const changelog = readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
    const enWhatsNew = parseEnglishWhatsNew(changelog, pkg.version, { exact: true });
    if (!enWhatsNew) throw new Error(`Missing English What's new for ${pkg.version}`);

    const infoPlist = JSON.parse(
      readFileSync(path.join(ROOT, "src/lib/i18n/native/infoPlist.json"), "utf8"),
    ) as Record<string, Record<string, string>>;
    const enNativeDigest = sha256Canonical(infoPlist.en);

    const domains = readdirSync(path.join(ROOT, "src/lib/i18n/catalogs/en"))
      .filter((name) => name.endsWith(".json"))
      .sort(compareCodeUnit)
      .map((name) => name.slice(0, -".json".length));

    const enDomainDigests = Object.fromEntries(
      domains.map((domain) => [
        domain,
        sha256Canonical(
          normalizeDomainCatalog(path.join(ROOT, `src/lib/i18n/catalogs/en/${domain}.json`)),
        ),
      ]),
    );

    const validStatuses = new Set(["draft", "reviewed"]);
    for (const locale of SUPPORTED_LOCALES) {
      if (locale === "en") continue;
      const reviewPath = path.join(ROOT, "src/lib/i18n/review", `${locale}.json`);
      expect(existsSync(reviewPath), `review manifest exists for ${locale}`).toBe(true);
      const manifest = JSON.parse(readFileSync(reviewPath, "utf8")) as ReviewManifest;
      const glossary = JSON.parse(
        readFileSync(path.join(ROOT, "src/lib/i18n/glossaries", `${locale}.json`), "utf8"),
      );
      const expectedGlossaryRev = sha256Canonical(glossary);

      expect(manifest.version).toBe(1);
      expect(manifest.locale).toBe(locale);
      expect(manifest.glossaryRevision).toBe(expectedGlossaryRev);
      expect(Object.keys(manifest.catalogs).sort(compareCodeUnit)).toEqual(domains);

      for (const domain of domains) {
        const entry = manifest.catalogs[domain];
        if (!entry) throw new Error(`Missing review entry ${locale}.${domain}`);
        expect(validStatuses.has(entry.status), `${locale}.${domain} status`).toBe(true);
        expect(entry.sourceDigest, `${locale}.${domain} sourceDigest`).toBe(
          enDomainDigests[domain],
        );
        expect(entry.translationDigest, `${locale}.${domain} translationDigest`).toBe(
          sha256Canonical(
            normalizeDomainCatalog(
              path.join(ROOT, `src/lib/i18n/catalogs/${locale}/${domain}.json`),
            ),
          ),
        );
        expect(entry.glossaryRevision, `${locale}.${domain} glossaryRevision`).toBe(
          expectedGlossaryRev,
        );
      }

      const whatsNewEntry = manifest.whatsNew[enWhatsNew.version];
      if (!whatsNewEntry) {
        throw new Error(`Missing review entry ${locale} whatsNew.${enWhatsNew.version}`);
      }
      expect(validStatuses.has(whatsNewEntry.status)).toBe(true);
      expect(whatsNewEntry.sourceDigest).toBe(enWhatsNew.sourceDigest);
      const localeWhatsNew = JSON.parse(
        readFileSync(path.join(ROOT, `src/lib/i18n/whats-new/locales/${locale}.json`), "utf8"),
      );
      expect(whatsNewEntry.translationDigest).toBe(sha256Canonical(localeWhatsNew));
      expect(whatsNewEntry.glossaryRevision).toBe(expectedGlossaryRev);

      const nativeEntry = manifest.native.infoPlist;
      expect(validStatuses.has(nativeEntry.status)).toBe(true);
      expect(nativeEntry.sourceDigest).toBe(enNativeDigest);
      expect(nativeEntry.translationDigest).toBe(sha256Canonical(infoPlist[locale]));
      expect(nativeEntry.glossaryRevision).toBe(expectedGlossaryRev);
    }

    const reviewImports: string[] = [];
    findRuntimeReviewImports(path.join(ROOT, "src"), reviewImports);
    expect(reviewImports).toEqual([]);
  });

  it("keeps checked-in generated i18n declarations and compiled catalogs in sync", async () => {
    const result = await checkGeneratedArtifacts(ROOT);
    expect(
      result.errors,
      'Generated i18n artifacts are out of date. Run "pnpm run i18n:gen".',
    ).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("keeps pure Node-shared src/lib/i18n modules free of browser/Vite globals and missing extensions", () => {
    const issues = NODE_SHARED_I18N_FILES.flatMap((fileRel) =>
      inspectNodePurity(fileRel, readFileSync(path.join(ROOT, fileRel), "utf8")),
    );
    expect(issues).toEqual([]);

    const plantedIssues = inspectNodePurity(
      "src/lib/i18n/planted.ts",
      [
        'import { x } from "./locales";',
        'export const load = () => import("./locales");',
        "export const dyn = (l: string) => import(`./generated/catalogs/${l}`);",
        'export const ok = { location: "en" };',
        "export const y = window.location.href;",
        "export const lang = globalThis.navigator.language;",
        "export const { localStorage: store } = globalThis;",
        "export const z = import.meta.env;",
      ].join("\n"),
    );
    expect(plantedIssues).toEqual([
      'src/lib/i18n/planted.ts: relative runtime import "./locales" must include an explicit .ts/.mjs/.js/.json extension',
      'src/lib/i18n/planted.ts: relative dynamic import "./locales" must include an explicit .ts/.mjs/.js/.json extension',
      "src/lib/i18n/planted.ts: Node-shared i18n module must not use dynamic import with non-literal specifier `./generated/catalogs/${l}`",
      'src/lib/i18n/planted.ts: Node-shared i18n module accesses browser global "window.location"',
      'src/lib/i18n/planted.ts: Node-shared i18n module references browser global "window"',
      'src/lib/i18n/planted.ts: Node-shared i18n module accesses browser global "globalThis.navigator"',
      'src/lib/i18n/planted.ts: Node-shared i18n module destructures browser global "globalThis.localStorage"',
      "src/lib/i18n/planted.ts: Node-shared i18n module must not reference import.meta",
    ]);
  });

  it("never statically imports compiled locale catalogs from eager i18n modules", () => {
    const offenders = EAGER_I18N_FILES.flatMap((fileRel) =>
      findStaticCatalogImports(fileRel, readFileSync(path.join(ROOT, fileRel), "utf8")),
    );
    expect(offenders).toEqual([]);

    const loadersCode = readFileSync(path.join(ROOT, "src/lib/i18n/generated/loaders.ts"), "utf8");
    expect(inspectLoadersIsolation(loadersCode)).toEqual([]);

    const whatsNewLoadersCode = readFileSync(
      path.join(ROOT, "src/lib/i18n/whats-new/loaders.ts"),
      "utf8",
    );
    expect(inspectWhatsNewLoadersIsolation(whatsNewLoadersCode)).toEqual([]);

    const whatsNewValidation = validateWhatsNew({ rootDir: ROOT });
    expect(whatsNewValidation.errors).toEqual([]);
    expect(whatsNewValidation.ok).toBe(true);
  });

  it("enforces the file-scoped copyCorpus baseline ratchet without relying on line numbers", () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as CopyBaselineSnapshot;
    const current = computeCopyBaseline(allCopy);
    const diff = diffCopyBaseline(baseline, current);

    expect(
      diff.newFiles,
      "New files with raw UI copy were introduced. Route new UI copy through src/lib/i18n/.",
    ).toEqual([]);
    expect(
      diff.increased,
      "Raw UI copy count increased in an existing file. Route new UI copy through src/lib/i18n/.",
    ).toEqual([]);
    expect(
      diff.stale,
      "Update src/test/contracts/copyCorpusBaseline.json downward to lock in migrated copy reductions.",
    ).toEqual([]);

    const beforeMoved = collectCopy("demo.tsx", "export const A = () => <button>Save</button>;");
    const afterMoved = collectCopy(
      "demo.tsx",
      "\n\n\nexport const A = () => <button>Save</button>;",
    );
    expect(
      diffCopyBaseline(
        computeCopyBaseline(beforeMoved.map((entry) => ({ ...entry, file: "src/demo.tsx" }))),
        computeCopyBaseline(afterMoved.map((entry) => ({ ...entry, file: "src/demo.tsx" }))),
      ),
    ).toEqual({ newFiles: [], increased: [], stale: [] });

    const swapped = collectCopy("demo.tsx", "export const A = () => <h1>New report</h1>;");
    expect(
      diffCopyBaseline(
        computeCopyBaseline(beforeMoved.map((entry) => ({ ...entry, file: "src/demo.tsx" }))),
        computeCopyBaseline(swapped.map((entry) => ({ ...entry, file: "src/demo.tsx" }))),
      ),
    ).toEqual({
      newFiles: [],
      increased: ["src/demo.tsx [jsx:h1:jsx-text]: baseline 0, found 1"],
      stale: ["src/demo.tsx [jsx:button:jsx-text]: baseline 1, found 0"],
    });

    const btnAttr = collectCopy(
      "demo.tsx",
      'export const A = () => <button aria-label="Save changes" />;',
    );
    const inputAttr = collectCopy(
      "demo.tsx",
      'export const A = () => <input aria-label="Search messages" />;',
    );
    expect(
      diffCopyBaseline(
        computeCopyBaseline(btnAttr.map((entry) => ({ ...entry, file: "src/demo.tsx" }))),
        computeCopyBaseline(inputAttr.map((entry) => ({ ...entry, file: "src/demo.tsx" }))),
      ),
    ).toEqual({
      newFiles: [],
      increased: ["src/demo.tsx [jsx:input:jsx-attr:aria-label:literal]: baseline 0, found 1"],
      stale: ["src/demo.tsx [jsx:button:jsx-attr:aria-label:literal]: baseline 1, found 0"],
    });

    const syntheticBase: CopyBaselineSnapshot = {
      version: 1,
      files: {
        "src/a.tsx": { "jsx:button:jsx-text": 2 },
        "src/stale.tsx": { "jsx:button:jsx-text": 1 },
      },
    };
    const syntheticCurrent: CopyBaselineSnapshot = {
      version: 1,
      files: {
        "src/a.tsx": { "jsx:button:jsx-text": 3 },
        "src/newFile.tsx": { "jsx-attr:aria-label:literal": 1 },
      },
    };
    expect(diffCopyBaseline(syntheticBase, syntheticCurrent)).toEqual({
      newFiles: ["src/newFile.tsx (1 raw copy entries)"],
      increased: ["src/a.tsx [jsx:button:jsx-text]: baseline 2, found 3"],
      stale: ["src/stale.tsx: listed in baseline, found 0"],
    });
  });

  it("verifies AST walker helper is reachable for node purity checks", () => {
    const parsed = parseSync("sample.ts", "export const a = 1;", { lang: "ts" });
    expect(isNode(parsed.program)).toBe(true);
  });
});
