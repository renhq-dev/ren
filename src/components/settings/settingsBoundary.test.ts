import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const ENTRY = "src/index.tsx";

const TAB_MODULES = [
  "src/components/settings/GeneralSettings.tsx",
  "src/components/settings/InstructionsSettings.tsx",
  "src/components/settings/HostsSettings.tsx",
  "src/components/settings/HarnessesSettings.tsx",
  "src/components/settings/ProfilesSettings.tsx",
  "src/components/settings/ProjectsSettings.tsx",
  "src/components/settings/SkillsSettings.tsx",
  "src/components/settings/schedules/SchedulesSettings.tsx",
  "src/components/settings/ShortcutsView.tsx",
  "src/components/settings/AboutView.tsx",
];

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

describe("Settings entry boundary", () => {
  const { closure, dynamic } = entryClosure();

  it("walks the real entry closure", () => {
    expect(closure).toContain("src/App.tsx");
    expect(closure).toContain("src/components/settings/SettingsDialog.tsx");
    expect(closure).toContain("src/components/settings/SettingsNav.tsx");
    expect(closure).toContain("src/components/settings/settingsTabs.ts");
    expect(closure).toContain("src/lib/daemon/hostPool.ts");
  });

  it("keeps every section body out of the static entry closure and reaches each through a dynamic import", () => {
    for (const tab of TAB_MODULES) {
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
