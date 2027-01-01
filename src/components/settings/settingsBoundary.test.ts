import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SETTINGS_PAGE_IDS } from "../../lib/settings/settingsTabs";
import { isNode, parseTsModule, propertyKeyName, walk } from "../../test/ast";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const ENTRY = "src/index.tsx";
const REGISTRY_FILE = "src/components/settings/settingsTabs.tsx";

function parse(file: string) {
  const code = readFileSync(path.join(ROOT, file), "utf8");
  return { code, ...parseTsModule(file, code) };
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

function runtimeImports(module: ReturnType<typeof parse>["module"]): string[] {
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
    static: runtimeImports(module)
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

function registeredPages() {
  const { module, program } = parse(REGISTRY_FILE);
  const components = new Map<string, string>();
  for (const item of module.staticImports) {
    const file = resolve(REGISTRY_FILE, item.moduleRequest.value);
    if (!file) continue;
    for (const entry of item.entries)
      if (!entry.isType && entry.importName.kind === "Default")
        components.set(entry.localName.value, file);
  }
  const pages = new Map<string, string>();
  walk(program, (node) => {
    if (node.type !== "Property" || !isNode(node.value)) return;
    const { callee, arguments: args } = node.value;
    if (!isNode(callee) || callee.name !== "definePage") return;
    const id = propertyKeyName(node);
    const page = Array.isArray(args) && args[1];
    const file = isNode(page) && typeof page.name === "string" && components.get(page.name);
    if (!id || !file) throw new Error(`Expected a static page import for ${id}`);
    pages.set(id, file);
  });
  return pages;
}

describe("Settings entry boundary", () => {
  const { closure, dynamic } = entryClosure();
  const shell = entryClosure("src/components/AppShell.tsx");
  const startup = new Set([...closure, ...shell.closure]);

  it("walks the real entry closure", () => {
    expect(closure).toContain("src/App.tsx");
    expect(dynamic).toContain("src/components/AppShell.tsx");
    expect(closure).toContain("src/components/settings/SettingsDialog.tsx");
    expect(startup).not.toContain("src/components/settings/SettingsNav.tsx");
    expect(dynamic).toContain("src/components/settings/SettingsNav.tsx");
    expect(startup).not.toContain(REGISTRY_FILE);
    expect(closure).toContain("src/lib/daemon/hostPool.ts");
  });

  it("keeps every registered section body out of the static entry closure and loads them together with Settings navigation", () => {
    const body = entryClosure("src/components/settings/SettingsNav.tsx");
    expect(body.closure).toContain(REGISTRY_FILE);
    const pages = registeredPages();
    expect([...pages.keys()]).toEqual(SETTINGS_PAGE_IDS);
    const tabModules = [...pages.values()];

    expect(new Set(tabModules).size).toBe(SETTINGS_PAGE_IDS.length);
    for (const tab of tabModules) {
      expect(startup, tab).not.toContain(tab);
      expect(body.closure, tab).toContain(tab);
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
      expect(startup).not.toContain(`src/components/settings/${part}`);
    }
    expect(startup).not.toContain("src/lib/settings/schedulesStore.ts");
  });

  it("loads the ACP harness catalog and its icons only on demand, even from Harnesses", () => {
    const harnesses = entryClosure("src/components/settings/HarnessesSettings.tsx");
    const list = "src/components/settings/AddHarnessList.tsx";
    expect(startup).not.toContain(list);
    expect(harnesses.closure).not.toContain(list);
    expect(harnesses.dynamic).toContain(list);
    const importers = (files: Iterable<string>) =>
      [...files].filter(
        (file) =>
          /\.tsx?$/.test(file) &&
          runtimeImports(parse(file).module).includes("@ren/protocol/acp-catalog"),
      );
    expect(importers([list])).toEqual([list]);
    expect(importers([...startup, ...harnesses.closure])).toEqual([]);
  });
});
