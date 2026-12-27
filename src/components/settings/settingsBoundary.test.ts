import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";
import { isHostSettingsTab, SETTINGS_PAGE_IDS } from "../../lib/settings/settingsTabs";
import { parseProgram, walk, type AstNode } from "../../test/ast";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const ENTRY = "src/index.tsx";
const REGISTRY_FILE = "src/components/settings/settingsTabs.tsx";

function parse(file: string) {
  const code = readFileSync(path.join(ROOT, file), "utf8");
  const result = parseSync(file, code, { lang: file.endsWith(".tsx") ? "tsx" : "ts" });
  if (result.errors.length > 0) throw new Error(`${file} does not parse`);
  return { code, module: result.module };
}

function resolve(from: string, request: string): string | null {
  if (!request.startsWith(".")) return null;
  const base = path.join(path.dirname(from), request.split("?")[0] ?? "");
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    const full = path.join(ROOT, candidate);
    if (existsSync(full) && statSync(full).isFile()) return candidate;
  }
  throw new Error(`${from} imports ${request}, which does not resolve`);
}

function runtimeImports(file: string): string[] {
  if (!/\.tsx?$/.test(file)) return [];
  const { module } = parse(file);
  return [
    ...module.staticImports
      .filter((item) => item.entries.length === 0 || item.entries.some((entry) => !entry.isType))
      .map((item) => item.moduleRequest.value),
    ...module.staticExports.flatMap((item) =>
      item.entries
        .filter((entry) => entry.moduleRequest && !entry.isType)
        .map((entry) => entry.moduleRequest!.value),
    ),
  ];
}

function edges(file: string) {
  if (!/\.tsx?$/.test(file)) return { static: [], dynamic: [] };
  const { code, module } = parse(file);
  const request = (span: { start: number; end: number }) =>
    code.slice(span.start + 1, span.end - 1);
  return {
    static: runtimeImports(file)
      .map((spec) => resolve(file, spec))
      .filter((dep): dep is string => !!dep),
    dynamic: module.dynamicImports
      .map((item) => resolve(file, request(item.moduleRequest)))
      .filter((dep): dep is string => !!dep),
  };
}

function entryClosure(entry = ENTRY) {
  const closure = new Set<string>([entry]);
  const dynamic = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const found = edges(queue.shift()!);
    for (const dep of found.dynamic) dynamic.add(dep);
    for (const dep of found.static) {
      if (closure.has(dep)) continue;
      closure.add(dep);
      queue.push(dep);
    }
  }
  return { closure, dynamic };
}

function unwrapExpression(node: AstNode | null | undefined): AstNode | null {
  let current = node ?? null;
  while (
    current &&
    (current.type === "TSSatisfiesExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "ParenthesizedExpression")
  ) {
    current = (current.expression as AstNode | undefined) ?? null;
  }
  return current;
}

function dynamicImportSpecifier(node: AstNode | null | undefined): string | null {
  const expr = unwrapExpression(node);
  if (!expr) return null;
  if (expr.type === "ImportExpression") {
    const source = expr.source as AstNode | undefined;
    return source?.type === "Literal" && typeof source.value === "string" ? source.value : null;
  }
  if (expr.type === "ArrowFunctionExpression") {
    const body = expr.body as AstNode | undefined;
    if (!body) return null;
    if (body.type === "BlockStatement") {
      const statements = body.body as AstNode[];
      if (statements.length === 1 && statements[0]?.type === "ReturnStatement") {
        return dynamicImportSpecifier(statements[0].argument as AstNode | undefined);
      }
      return null;
    }
    return dynamicImportSpecifier(body);
  }
  return null;
}

function propertyName(key: AstNode | undefined): string | null {
  if (!key) return null;
  if (key.type === "Identifier" && typeof key.name === "string") return key.name;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  return null;
}

interface RegisteredSettingsPage {
  page: string;
  scope: "app" | "host" | null;
  specifier: string | null;
}

function extractRegisteredPages(file: string, code: string): RegisteredSettingsPage[] {
  const program = parseProgram(file, code);
  const loaders = new Map<string, string>();
  let registryObject: AstNode | null = null;

  walk(program, (node) => {
    if (node.type !== "VariableDeclarator") return;
    const id = node.id as AstNode | undefined;
    if (id?.type !== "Identifier" || typeof id.name !== "string") return;
    const init = unwrapExpression(node.init as AstNode | undefined);
    if (!init) return;
    const spec = dynamicImportSpecifier(init);
    if (spec) loaders.set(id.name, spec);
    if (id.name === "SETTINGS_PAGE_DESCRIPTORS" && init.type === "ObjectExpression") {
      registryObject = init;
    }
  });

  if (!registryObject) {
    throw new Error(`SETTINGS_PAGE_DESCRIPTORS not found in ${file}`);
  }

  const resolveLoaderArg = (arg: AstNode | undefined): string | null => {
    const expr = unwrapExpression(arg);
    if (!expr) return null;
    const direct = dynamicImportSpecifier(expr);
    if (direct) return direct;
    if (expr.type === "Identifier" && typeof expr.name === "string") {
      return loaders.get(expr.name) ?? null;
    }
    return null;
  };

  const entries: RegisteredSettingsPage[] = [];
  const properties = (registryObject as AstNode).properties as AstNode[];
  for (const prop of properties) {
    if (prop.type !== "Property") continue;
    const page = propertyName(prop.key as AstNode | undefined);
    if (!page) continue;
    const value = unwrapExpression(prop.value as AstNode | undefined);
    if (value?.type === "CallExpression") {
      const callee = value.callee as AstNode | undefined;
      const args = (value.arguments as AstNode[] | undefined) ?? [];
      if (
        callee?.type === "Identifier" &&
        (callee.name === "defineAppPage" || callee.name === "defineHostPage")
      ) {
        entries.push({
          page,
          scope: callee.name === "defineHostPage" ? "host" : "app",
          specifier: resolveLoaderArg(args[2]),
        });
        continue;
      }
    }
    entries.push({ page, scope: null, specifier: null });
  }
  return entries;
}

describe("Settings entry boundary", () => {
  const { closure, dynamic } = entryClosure();
  const registryCode = readFileSync(path.join(ROOT, REGISTRY_FILE), "utf8");
  const registeredPages = extractRegisteredPages(REGISTRY_FILE, registryCode);

  it("walks the real entry closure", () => {
    expect(closure).toContain("src/App.tsx");
    expect(closure).toContain("src/components/settings/SettingsDialog.tsx");
    expect(closure).not.toContain("src/components/settings/SettingsNav.tsx");
    expect(dynamic).toContain("src/components/settings/SettingsNav.tsx");
    expect(closure).toContain(REGISTRY_FILE);
    expect(closure).toContain("src/lib/daemon/hostPool.ts");
  });

  it("registers every Settings page with its matching scope and a lazy dynamic import", () => {
    expect(registeredPages.map((entry) => entry.page)).toEqual([...SETTINGS_PAGE_IDS]);
    for (const entry of registeredPages) {
      expect(entry.scope, entry.page).toBe(
        isHostSettingsTab(entry.page as (typeof SETTINGS_PAGE_IDS)[number]) ? "host" : "app",
      );
      expect(entry.specifier, `${entry.page} must register a lazy dynamic import`).toBeTruthy();
    }
  });

  it("flags an eagerly imported page registered without a dynamic import", () => {
    const eagerRegistry = `
      import GeneralSettings from "./GeneralSettings";
      export const SETTINGS_PAGE_DESCRIPTORS = {
        general: defineAppPage("general", Icon, () => Promise.resolve({ default: GeneralSettings }), (Page) => <Page />),
      };
    `;
    const parsed = extractRegisteredPages(REGISTRY_FILE, eagerRegistry);
    expect(parsed).toEqual([{ page: "general", scope: "app", specifier: null }]);
  });

  it("keeps every registered section body out of the static entry closure and reaches each through a dynamic import", () => {
    const tabModules = registeredPages.map((entry) => {
      if (!entry.specifier) {
        throw new Error(`${entry.page} is missing a dynamic import specifier`);
      }
      const resolved = resolve(REGISTRY_FILE, entry.specifier);
      if (!resolved) {
        throw new Error(`${entry.page} specifier ${entry.specifier} did not resolve`);
      }
      return resolved;
    });

    expect(new Set(tabModules).size).toBe(SETTINGS_PAGE_IDS.length);
    for (const tab of tabModules) {
      expect(closure, tab).not.toContain(tab);
      expect(dynamic, tab).toContain(tab);
    }
    for (const part of [
      "AddAccountForm.tsx",
      "DictationSettings.tsx",
      "HarnessAccountsSection.tsx",
      "HostDiagnosticsView.tsx",
      "PrimaryHostCard.tsx",
      "ProfileEditor.tsx",
      "ProfileList.tsx",
      "RemoteAccessSettings.tsx",
      "ThreadTitlesSection.tsx",
    ]) {
      expect(closure).not.toContain(`src/components/settings/${part}`);
    }
    expect(closure).not.toContain("src/lib/settings/schedulesStore.ts");
  });

  it("loads the ACP harness catalog and its icons only on demand, even from Harnesses", () => {
    const harnesses = entryClosure("src/components/settings/HarnessesSettings.tsx");
    const list = "src/components/settings/AddHarnessList.tsx";
    expect(closure).not.toContain(list);
    expect(harnesses.closure).not.toContain(list);
    expect(harnesses.dynamic).toContain(list);
    const importers = (files: Iterable<string>) =>
      [...files].filter((file) => runtimeImports(file).includes("@ren/protocol/acp-catalog"));
    expect(importers([list])).toEqual([list]);
    expect(importers([...closure, ...harnesses.closure])).toEqual([]);
  });
});
