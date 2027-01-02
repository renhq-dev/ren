import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkGeneratedArtifacts, validateI18nCatalogs } from "../../../scripts/i18n/compile.mjs";
import { domainDigest, sha256Canonical } from "../../../scripts/i18n/review.mjs";
import { parseEnglishWhatsNew, validateWhatsNew } from "../../../scripts/i18n/whats-new.mjs";
import { catalog as english } from "virtual:ren-i18n/en";
import { CATALOG_LOADERS, NAMESPACE_LOADERS } from "../../lib/i18n/generated/loaders.ts";
import { SUPPORTED_LOCALES } from "../../lib/i18n/locales.ts";
import {
  BOOT_SHARED_KEYS,
  isBootCatalogKey,
  LAZY_I18N_NAMESPACES,
  type LazyI18nNamespace,
} from "../../lib/i18n/namespaces.ts";
import { childNodes, isNode, memberPropertyName, parseTsModule, type AstNode } from "../ast";
import { analyzeBootSharedKeyParity } from "./lib/bootI18nParity";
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
  "src/lib/i18n/namespaces.ts",
  "src/lib/i18n/generated/types.ts",
  "src/lib/i18n/generated/startup.ts",
] as const;

const EAGER_I18N_FILES = [
  "src/lib/i18n/locales.ts",
  "src/lib/i18n/format.ts",
  "src/lib/i18n/messages.ts",
  "src/lib/i18n/namespaces.ts",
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

function checkRelativeSpecifier(fileRel: string, kind: string, spec: string, issues: string[]) {
  if (spec === "solid-js" || spec.startsWith("solid-js/") || spec === "@solidjs/web") {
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
  const parsed = parseTsModule(fileRel, code);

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

  walkWithParent(parsed.program, null);

  return issues;
}

function staticSources(
  mod: ReturnType<typeof parseTsModule>["module"],
  runtimeOnly = false,
): string[] {
  const imports = mod.staticImports
    .filter(
      (item) => !runtimeOnly || !item.entries.length || item.entries.some((entry) => !entry.isType),
    )
    .map((item) => item.moduleRequest.value);
  for (const item of mod.staticExports) {
    for (const entry of item.entries) {
      if (entry.moduleRequest && (!runtimeOnly || !entry.isType))
        imports.push(entry.moduleRequest.value);
    }
  }
  return imports;
}

function findStaticCatalogImports(fileRel: string, code: string): string[] {
  return staticSources(parseTsModule(fileRel, code).module)
    .filter((spec) => spec.includes("generated/catalogs/") || spec.startsWith("virtual:ren-i18n/"))
    .map((spec) => `${fileRel}: static import "${spec}"`);
}

function inspectLoadersIsolation(
  file: string,
  code: string,
  expected: readonly string[],
): string[] {
  const { module } = parseTsModule(file, code);
  const issues = staticSources(module, true).map(
    (spec) => `${file}: runtime static dependency "${spec}"`,
  );
  const missing = new Set(expected);
  for (const item of module.dynamicImports) {
    const raw = code.slice(item.moduleRequest.start, item.moduleRequest.end).trim();
    const target = /^["']([^"']+)["']$/.exec(raw)?.[1];
    if (!target || !missing.delete(target)) {
      issues.push(`${file}: unexpected or duplicate dynamic import ${raw}`);
    }
  }
  for (const spec of missing) issues.push(`${file}: missing lazy dynamic loader for ${spec}`);
  return issues;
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
    const parsed = parseTsModule(rel, code);
    for (const spec of staticSources(parsed.module)) {
      if (spec.includes("review/")) issues.push(`${rel}: static import "${spec}"`);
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
  it("loads each validated boot catalog and lazy namespace through its own virtual module", async () => {
    const result = validateI18nCatalogs(ROOT);
    expect(result.errors).toEqual([]);

    const enEntries = result.byLocale.get("en");
    expect(enEntries).toBeDefined();
    const expectedKeys = [...(enEntries?.keys() ?? [])].sort((a, b) => a.localeCompare(b));
    expect(expectedKeys.length).toBeGreaterThan(0);

    for (const namespace of LAZY_I18N_NAMESPACES) {
      for (const key of BOOT_SHARED_KEYS[namespace]) {
        const entry = enEntries?.get(key);
        expect(entry?.domain, `BOOT_SHARED_KEYS.${namespace} key "${key}"`).toBe(namespace);
      }
    }

    for (const locale of SUPPORTED_LOCALES) {
      const entries = result.byLocale.get(locale)!;
      const localeKeys = [...entries.keys()].sort((a, b) => a.localeCompare(b));
      const bootCatalog = locale === "en" ? english : (await CATALOG_LOADERS[locale]()).catalog;
      const expectedBoot = Object.fromEntries(
        [...entries]
          .filter(([key, entry]) => isBootCatalogKey(entry.domain, key))
          .map(([key, entry]) => [key, entry.compiled]),
      );
      expect(bootCatalog, `${locale} boot`).toEqual(expectedBoot);

      const seen = new Set(Object.keys(bootCatalog));
      const merged = { ...bootCatalog };
      for (const namespace of LAZY_I18N_NAMESPACES) {
        const nsCatalog = (await NAMESPACE_LOADERS[locale][namespace]()).catalog;
        const expectedNs = Object.fromEntries(
          [...entries]
            .filter(
              ([key, entry]) => entry.domain === namespace && !isBootCatalogKey(entry.domain, key),
            )
            .map(([key, entry]) => [key, entry.compiled]),
        );
        expect(Object.keys(nsCatalog).length, `${locale}/${namespace} non-empty`).toBeGreaterThan(
          0,
        );
        expect(nsCatalog, `${locale}/${namespace}`).toEqual(expectedNs);
        for (const key of Object.keys(nsCatalog)) {
          expect(seen.has(key), `${locale}/${namespace} duplicate key "${key}"`).toBe(false);
          seen.add(key);
        }
        Object.assign(merged, nsCatalog);
      }

      expect(merged, `${locale} boot + lazy union`).toEqual(
        Object.fromEntries([...entries].map(([key, entry]) => [key, entry.compiled])),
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

  it("validates localized What's new markdown across all 9 locales", () => {
    const validation = validateWhatsNew({ rootDir: ROOT, allLocales: true });
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);

    for (const locale of SUPPORTED_LOCALES) {
      const notes = validation.locales.get(locale);
      expect(notes?.markdown.trim().length, `${locale} markdown non-empty`).toBeGreaterThan(0);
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
      .sort()
      .map((name) => name.slice(0, -".json".length));

    const enDomainDigests = Object.fromEntries(
      domains.map((domain) => [
        domain,
        domainDigest(path.join(ROOT, `src/lib/i18n/catalogs/en/${domain}.json`)),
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
      expect(Object.keys(manifest.catalogs).sort()).toEqual(domains);

      for (const domain of domains) {
        const entry = manifest.catalogs[domain];
        if (!entry) throw new Error(`Missing review entry ${locale}.${domain}`);
        expect(validStatuses.has(entry.status), `${locale}.${domain} status`).toBe(true);
        expect(entry.sourceDigest, `${locale}.${domain} sourceDigest`).toBe(
          enDomainDigests[domain],
        );
        expect(entry.translationDigest, `${locale}.${domain} translationDigest`).toBe(
          domainDigest(path.join(ROOT, `src/lib/i18n/catalogs/${locale}/${domain}.json`)),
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
      const localeWhatsNew = readFileSync(
        path.join(ROOT, `src/lib/i18n/whats-new/locales/${locale}.md`),
        "utf8",
      ).replace(/\r\n?/g, "\n");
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

  it("keeps checked-in i18n declarations, startup strings and loaders in sync", () => {
    const result = checkGeneratedArtifacts(ROOT);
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

  it("bundles only English and defers all other compiled catalogs and release notes", () => {
    const offenders = EAGER_I18N_FILES.flatMap((fileRel) =>
      findStaticCatalogImports(fileRel, readFileSync(path.join(ROOT, fileRel), "utf8")),
    );
    expect(offenders).toEqual(['src/lib/i18n/runtime.ts: static import "virtual:ren-i18n/en"']);

    const catalogs = "src/lib/i18n/generated/loaders.ts";
    expect(
      inspectLoadersIsolation(catalogs, readFileSync(path.join(ROOT, catalogs), "utf8"), [
        ...SUPPORTED_LOCALES.filter((locale) => locale !== "en").map(
          (locale) => `virtual:ren-i18n/${locale}`,
        ),
        ...SUPPORTED_LOCALES.flatMap((locale) =>
          LAZY_I18N_NAMESPACES.map((namespace) => `virtual:ren-i18n/${locale}/${namespace}`),
        ),
      ]),
    ).toEqual([]);
    const notes = "src/lib/i18n/whats-new/loaders.ts";
    expect(
      inspectLoadersIsolation(
        notes,
        readFileSync(path.join(ROOT, notes), "utf8"),
        [...SUPPORTED_LOCALES, "en-XA"].map((locale) => `virtual:ren-whats-new/${locale}`),
      ),
    ).toEqual([]);

    const whatsNewValidation = validateWhatsNew({ rootDir: ROOT });
    expect(whatsNewValidation.errors).toEqual([]);
    expect(whatsNewValidation.ok).toBe(true);
  });

  it("distinguishes dynamic tags, ref handlers and generated IDs from visible labels", () => {
    const entries = collectCopy(
      "demo.tsx",
      [
        'const Tag = dynamic(() => props.as ?? "div");',
        "const headingId = () => `${prefix}-heading`;",
        "const labelId = () => `${prefix}-name`;",
        'const ref = ownedRef(el => el.closest("button, input"));',
        'const [state] = createKeyedSignal(() => `${key}-item`, () => "Ready");',
        "const View = () => <Tag ref={ref} id={headingId()} aria-label={labelId()}>Edit</Tag>;",
      ].join("\n"),
    );
    expect(entries.map(({ text }) => text)).toEqual(["{}-name", "Ready", "Edit"]);
  });

  it("ignores technical values in logic, callbacks and presentation attributes", () => {
    const entries = collectCopy(
      "lib/demo.tsx",
      [
        'type Target = "reply" | "latest";',
        'function target(pill: boolean): Target { if (pill) return "latest"; return "reply" as const; }',
        'const phase = () => ready ? "ready" : "booting";',
        'const platform = createMemo(() => { return native ? "native" : "browser"; });',
        'const options = { method: "POST", methods: ["GET"], theme: () => "amoled" };',
        'if (event.key === "Enter" || event.key === "ArrowDown") ignoreHeldKey("Escape");',
        'if (node.type === "Identifier") el.closest("button, a[href]");',
        'const tokens = ["MacIntel", "Content-Type", "application/json", "ParenthesizedExpression"];',
        'const path = "M20 10 L5 5 Z";',
        'const graphic = <svg viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet">',
        '  <path d="M1 2 L3 4" fill="currentColor" transform="rotate(-90 8 8)" />',
        "</svg>;",
        'const row = <Row popoverClass="one two" className="alpha beta" by={() => "Item key"}',
        '  icon="Shield" placement="Top" variant="Quiet" tone="Accent" inputMode="Text" />;',
      ].join("\n"),
    );
    expect(entries).toEqual([]);
  });

  it("keeps visible strings even when they resemble code or come from helpers", () => {
    const entries = collectCopy(
      "demo.tsx",
      [
        'function heading() { return "ready"; }',
        'const caption = createMemo(() => active ? "POST" : "offline");',
        "const field = (hint: () => string) => <input placeholder={hint()} />;",
        'const item = { label: "open", description: () => { return "details"; } };',
        'const view = <button aria-label="Save changes" title={heading()} data-tooltip="Enter">',
        "  Save<span>{caption()}</span>",
        "</button>;",
        'const row = <Row icon={<svg><title>Home</title></svg>} fallback={name ?? "unknown"} />;',
        'field(() => "search");',
        'function failure() { return error.message || "Something went wrong"; }',
        "const fallback = () => `could not load ${file}`;",
      ].join("\n"),
    );
    expect(entries.map(({ text }) => text)).toEqual([
      "ready",
      "POST",
      "offline",
      "open",
      "details",
      "Save changes",
      "Enter",
      "Save",
      "Home",
      "unknown",
      "search",
      "Something went wrong",
      "could not load {}",
    ]);
  });

  it.each([
    "data-tooltip",
    "data-tooltip-detail",
    "data-tooltip-overflow-text",
    "data-tooltip-overflow-detail",
    "tooltip",
    "tooltipDetail",
    "triggerTooltip",
    "triggerTooltipDetail",
    "removeTooltip",
    "restartTooltip",
  ])("tracks %s as label copy even when a shared source also feeds body text", (name) => {
    const entries = collectCopy(
      "demo.tsx",
      `
      const value = "cpu";
      const view = <Row message={value} ${name}={value} data-tooltip-tone="warn" />;
      const other = <Row ${name}="gpu" data-tooltip-overflow="true" />;
    `,
    );
    expect(entries.map((entry) => [entry.name, entry.text])).toEqual([
      [name, "cpu"],
      [name, "gpu"],
    ]);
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
    expect(diff.stale, "Run pnpm run i18n:baseline to lock in migrated copy reductions.").toEqual(
      [],
    );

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

  it("catches eager re-exports and duplicate or unexpected lazy imports", () => {
    expect(findStaticCatalogImports("eager.ts", 'export * from "virtual:ren-i18n/en";')).toEqual([
      'eager.ts: static import "virtual:ren-i18n/en"',
    ]);
    const code = [
      'export type { Catalog } from "./types.ts";',
      'export { catalog } from "./catalogs/en.ts";',
      'const load = () => import("en");',
      'const other = () => import("en");',
      'const pseudo = () => import("en-XA");',
    ].join("\n");
    expect(inspectLoadersIsolation("sample.ts", code, ["en", "ja"])).toEqual([
      'sample.ts: runtime static dependency "./catalogs/en.ts"',
      'sample.ts: unexpected or duplicate dynamic import "en"',
      'sample.ts: unexpected or duplicate dynamic import "en-XA"',
      "sample.ts: missing lazy dynamic loader for ja",
    ]);
  });

  it("enforces exact bidirectional parity between unguarded boot/shell/dialog key references and BOOT_SHARED_KEYS", () => {
    const result = validateI18nCatalogs(ROOT);
    expect(result.errors).toEqual([]);
    const enEntries = result.byLocale.get("en");
    expect(enEntries).toBeDefined();

    const validKeysByNamespace = new Map<LazyI18nNamespace, Set<string>>(
      LAZY_I18N_NAMESPACES.map((namespace) => [namespace, new Set<string>()]),
    );
    for (const [key, entry] of enEntries ?? []) {
      const namespace = LAZY_I18N_NAMESPACES.find((ns) => ns === entry.domain);
      if (namespace) validKeysByNamespace.get(namespace)?.add(key);
    }

    const reports = analyzeBootSharedKeyParity({
      entries: ["src/index.tsx", "src/components/AppShell.tsx"],
      namespaces: LAZY_I18N_NAMESPACES,
      bootSharedKeys: BOOT_SHARED_KEYS,
      validKeysByNamespace,
    });

    for (const report of reports) {
      expect(report.duplicates, `duplicate BOOT_SHARED_KEYS.${report.namespace}`).toEqual([]);
      expect(
        report.unresolvableTemplates,
        `unresolvable dynamic ${report.namespace} i18n keys in unguarded modules`,
      ).toEqual([]);
      expect(
        report.missing,
        `lazy "${report.namespace}" keys reachable before ensureI18nNamespaces(["${report.namespace}"]) but missing from BOOT_SHARED_KEYS.${report.namespace}`,
      ).toEqual([]);
      expect(
        report.stale,
        `stale keys in BOOT_SHARED_KEYS.${report.namespace} no longer reachable before ensureI18nNamespaces(["${report.namespace}"])`,
      ).toEqual([]);
    }
  });

  it("proves BOOT_SHARED_KEYS parity detection is non-vacuous for missing keys, stale entries, dynamic boundaries, guards, and templates", () => {
    const files: Record<string, string> = {
      "src/index.tsx": [
        'import { bootFn } from "./boot";',
        'import { Dialog } from "./dialog";',
        'export const loadLazy = () => Promise.all([import("./lazySchedules"), ensureI18nNamespaces(["schedules"])]);',
        'export const loadUnguarded = () => import("./unguardedUsage");',
        "export { bootFn, Dialog };",
      ].join("\n"),
      "src/boot.ts": [
        'const TABS = ["general", "hosts"] as const;',
        "type Tab = (typeof TABS)[number];",
        "export const label = (tab: Tab) => t(`settings.nav.${tab}`);",
        "export const dyn = (raw: string) => t(`settings.nav.${raw}`);",
        'export const due = () => t("schedules.timeUntil.dueNow");',
        'export const withDefault = (value = t("switcher.tabs.active")) => value;',
      ].join("\n"),
      "src/dialog.tsx": [
        'const ready = createMemo(() => hasI18nNamespaces(["whatsNew"]));',
        'export const Dialog = () => <Show when={ready()} fallback={t("whatsNew.loadFailed")}>{t("whatsNew.title")}</Show>;',
      ].join("\n"),
      "src/lazySchedules.ts": 'export const msg = () => t("schedules.preset.daily");',
      "src/unguardedUsage.ts": 'export const err = () => t("usage.store.loadFailed");',
    };

    const resolveSynthetic = (from: string, spec: string): string | null => {
      if (!spec.startsWith(".")) return null;
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`]) {
        if (Object.hasOwn(files, candidate)) return candidate;
      }
      return null;
    };

    const validKeysByNamespace = new Map<LazyI18nNamespace, ReadonlySet<string>>([
      ["settings", new Set(["settings.nav.general", "settings.nav.hosts", "settings.nav.about"])],
      ["switcher", new Set(["switcher.tabs.active"])],
      ["terminals", new Set(["terminals.title"])],
      ["git", new Set(["git.dialog.close"])],
      ["whatsNew", new Set(["whatsNew.title", "whatsNew.loadFailed"])],
      ["schedules", new Set(["schedules.timeUntil.dueNow", "schedules.preset.daily"])],
      ["usage", new Set(["usage.store.loadFailed", "usage.reset.soon"])],
    ]);

    const syntheticBootKeys: Readonly<Record<LazyI18nNamespace, readonly string[]>> = {
      settings: ["settings.nav.general", "settings.nav.about"],
      switcher: [],
      terminals: [],
      git: [],
      whatsNew: [],
      schedules: ["schedules.timeUntil.dueNow", "schedules.preset.daily"],
      usage: ["usage.reset.soon"],
    };

    const reports = analyzeBootSharedKeyParity({
      entries: ["src/index.tsx"],
      namespaces: LAZY_I18N_NAMESPACES,
      bootSharedKeys: syntheticBootKeys,
      validKeysByNamespace,
      readFile: (rel) => files[rel] ?? "",
      resolveImport: resolveSynthetic,
    });
    const byNs = new Map(reports.map((report) => [report.namespace, report]));

    expect(byNs.get("settings")).toMatchObject({
      missing: ["settings.nav.hosts"],
      stale: ["settings.nav.about"],
      unresolvableTemplates: [
        'src/boot.ts: unresolvable dynamic "settings" key `settings.nav.${raw}`',
      ],
    });
    expect(byNs.get("switcher")).toMatchObject({
      missing: ["switcher.tabs.active"],
      stale: [],
    });
    expect(byNs.get("schedules")).toMatchObject({
      missing: [],
      stale: ["schedules.preset.daily"],
    });
    expect(byNs.get("usage")).toMatchObject({
      missing: ["usage.store.loadFailed"],
      stale: ["usage.reset.soon"],
    });
    expect(byNs.get("whatsNew")).toMatchObject({
      missing: ["whatsNew.loadFailed"],
      stale: [],
    });

    const withDeclaredDefault = analyzeBootSharedKeyParity({
      entries: ["src/index.tsx"],
      namespaces: ["switcher"],
      bootSharedKeys: { ...syntheticBootKeys, switcher: ["switcher.tabs.active"] },
      validKeysByNamespace,
      readFile: (rel) => files[rel] ?? "",
      resolveImport: resolveSynthetic,
    });
    expect(withDeclaredDefault[0]).toMatchObject({
      namespace: "switcher",
      missing: [],
      stale: [],
    });
  });
});
