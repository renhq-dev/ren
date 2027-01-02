import { describe, expect, it } from "vitest";
import { SETTINGS_PAGE_IDS } from "../../lib/settings/settingsTabs";
import { isNode, parseTsModule, propertyKeyName, staticStringValue, walk } from "../ast";
import { collectModuleSpecifiers, resolveViteOrWorkspace } from "./lib/importGraph";
import { read } from "./lib/sources";

const ENTRY = "src/index.tsx";
const REGISTRY_FILE = "src/components/settings/settingsTabs.tsx";

function resolveLocal(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const resolved = resolveViteOrWorkspace(from, spec);
  if (!resolved) throw new Error(`${from} imports ${spec}, which does not resolve`);
  return resolved;
}

function edges(file: string) {
  if (!/\.tsx?$/.test(file)) return { static: [], dynamic: [] };
  const info = collectModuleSpecifiers(file, read(file));
  const staticSet = new Set(info.staticRuntimeImports);
  const dynamicSpecs = info.runtimeImports.filter((spec) => !staticSet.has(spec));
  return {
    static: info.staticRuntimeImports
      .map((spec) => resolveLocal(file, spec))
      .filter((dep): dep is string => Boolean(dep)),
    dynamic: dynamicSpecs
      .map((spec) => resolveLocal(file, spec))
      .filter((dep): dep is string => Boolean(dep)),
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
  const { program } = parseTsModule(REGISTRY_FILE, read(REGISTRY_FILE));
  const components = new Map<string, string>();
  walk(program, (node) => {
    if (
      node.type !== "VariableDeclarator" ||
      !isNode(node.id) ||
      typeof node.id.name !== "string" ||
      !isNode(node.init) ||
      node.init.type !== "CallExpression" ||
      !isNode(node.init.callee) ||
      node.init.callee.name !== "lazy"
    ) {
      return;
    }
    let spec: string | null = null;
    walk(node.init, (inner) => {
      if (inner.type === "ImportExpression" && isNode(inner.source)) {
        spec = staticStringValue(inner.source);
      }
    });
    const file = spec ? resolveLocal(REGISTRY_FILE, spec) : null;
    if (file) components.set(node.id.name, file);
  });
  const pages = new Map<string, string>();
  walk(program, (node) => {
    if (node.type !== "Property" || !isNode(node.value)) return;
    const { callee, arguments: args } = node.value;
    if (!isNode(callee) || callee.name !== "definePage") return;
    const id = propertyKeyName(node);
    const page = Array.isArray(args) && args[1];
    const file = isNode(page) && typeof page.name === "string" && components.get(page.name);
    if (!id || !file) throw new Error(`Expected a lazy page import for ${id}`);
    pages.set(id, file);
  });
  return pages;
}

describe("Settings entry boundary", () => {
  const { closure, dynamic } = entryClosure();
  const shell = entryClosure("src/components/AppShell.tsx");
  const startup = new Set([...closure, ...shell.closure]);

  it("walks the real entry closure", () => {
    const dialogs = entryClosure("src/components/AppDialogs.tsx");
    expect(closure).toContain("src/App.tsx");
    expect(dynamic).toContain("src/components/AppShell.tsx");
    expect(dynamic).toContain("src/components/AppDialogs.tsx");
    expect(startup).not.toContain("src/components/settings/SettingsDialog.tsx");
    expect(dialogs.closure).toContain("src/components/settings/SettingsDialog.tsx");
    expect(startup).not.toContain("src/components/settings/SettingsNav.tsx");
    expect(dialogs.dynamic).toContain("src/components/settings/SettingsNav.tsx");
    expect(shell.dynamic).toContain("src/components/settings/SettingsNav.tsx");
    expect(startup).not.toContain(REGISTRY_FILE);
    expect(closure).toContain("src/lib/daemon/hostPool.ts");
    expect(closure).not.toContain("src/components/ui/Dialog.tsx");
    expect(closure).not.toContain("src/components/ui/SplitDialog.tsx");
    expect(startup).not.toContain("src/components/ui/SplitDialog.tsx");
    for (const deferred of [
      "src/components/timeline/VisualFrame.tsx",
      "src/lib/visuals/visualStore.ts",
      "src/components/rightSidebar/WorkflowSection.tsx",
      "src/components/rightSidebar/SwarmSection.tsx",
      "src/components/rightSidebar/PrWatchBackgroundRows.tsx",
      "src/components/rightSidebar/SidebarSetup.tsx",
      "src/components/timeline/WorkflowRow.tsx",
      "src/components/timeline/SwarmRow.tsx",
      "src/components/timeline/PrWatchRows.tsx",
      "src/components/timeline/TurnDiffStrip.tsx",
      "src/components/timeline/WaitingMenu.tsx",
      "src/lib/settings/scheduleCron.ts",
      "src/lib/settings/schedules.ts",
    ]) {
      expect(startup, deferred).not.toContain(deferred);
    }
  });

  it("keeps every registered section body out of the static entry closure and lazy-loads each page from Settings navigation", () => {
    const body = entryClosure("src/components/settings/SettingsNav.tsx");
    expect(body.closure).toContain(REGISTRY_FILE);
    const pages = registeredPages();
    expect([...pages.keys()]).toEqual(SETTINGS_PAGE_IDS);
    const tabModules = [...pages.values()];

    expect(new Set(tabModules).size).toBe(SETTINGS_PAGE_IDS.length);
    for (const tab of tabModules) {
      expect(startup, tab).not.toContain(tab);
      expect(body.closure, tab).not.toContain(tab);
      expect(body.dynamic, tab).toContain(tab);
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
          collectModuleSpecifiers(file, read(file)).staticRuntimeImports.includes(
            "@ren/protocol/acp-catalog",
          ),
      );
    expect(importers([list])).toEqual([list]);
    expect(importers([...startup, ...harnesses.closure])).toEqual([]);
  });
});
