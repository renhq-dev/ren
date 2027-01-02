import { describe, expect, it } from "vitest";
import { isBootCatalogKey } from "../../lib/i18n/namespaces.ts";
import { isNode, parseTsModule, walk } from "../ast";
import { englishCatalogCopy } from "./lib/catalogCopy";
import { collectModuleSpecifiers, resolveViteOrWorkspace } from "./lib/importGraph";
import { filesUnder, isShipped, read } from "./lib/sources";

function resolveLocal(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const resolved = resolveViteOrWorkspace(from, spec);
  if (!resolved) throw new Error(`${from} imports ${spec}, which does not resolve`);
  return resolved;
}

function staticClosure(entry: string): Set<string> {
  const closure = new Set<string>([entry]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift();
    if (!file || !/\.tsx?$/.test(file)) continue;
    const info = collectModuleSpecifiers(file, read(file));
    for (const spec of info.staticRuntimeImports) {
      const dep = resolveLocal(file, spec);
      if (dep && !closure.has(dep)) {
        closure.add(dep);
        queue.push(dep);
      }
    }
  }
  return closure;
}

describe("virtualized code/diff pane find contract", () => {
  it("keeps VIRTUAL_LINE_THRESHOLD at or below 400 lines", () => {
    const file = "src/lib/timeline/virtualLines.ts";
    const { program } = parseTsModule(file, read(file));
    let threshold: number | null = null;
    walk(program, (node) => {
      if (
        node.type === "VariableDeclarator" &&
        isNode(node.id) &&
        node.id.type === "Identifier" &&
        node.id.name === "VIRTUAL_LINE_THRESHOLD" &&
        isNode(node.init) &&
        node.init.type === "Literal" &&
        typeof node.init.value === "number"
      ) {
        threshold = node.init.value;
      }
    });
    expect(threshold).not.toBeNull();
    expect(threshold ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(400);
  });

  it("requires every createVirtualLineScroller consumer to wire createCodePaneFind, CodePaneFindBar, and rowsRef", () => {
    const consumers: string[] = [];
    const missingFind: string[] = [];

    for (const file of filesUnder("src")) {
      if (!isShipped(file)) continue;
      if (file === "src/lib/timeline/virtualLines.ts") continue;
      const source = read(file);
      if (!source.includes("createVirtualLineScroller")) continue;

      const { program } = parseTsModule(file, source);
      let callsVirtualScroller = false;
      let callsCodePaneFind = false;
      let rendersFindBar = false;
      let wiresRowsRef = false;

      walk(program, (node) => {
        if (node.type === "CallExpression" && isNode(node.callee)) {
          if (
            node.callee.type === "Identifier" &&
            node.callee.name === "createVirtualLineScroller"
          ) {
            callsVirtualScroller = true;
          }
          if (node.callee.type === "Identifier" && node.callee.name === "createCodePaneFind") {
            callsCodePaneFind = true;
          }
        }
        if (
          node.type === "JSXOpeningElement" &&
          isNode(node.name) &&
          node.name.type === "JSXIdentifier" &&
          node.name.name === "CodePaneFindBar"
        ) {
          rendersFindBar = true;
        }
        if (
          node.type === "MemberExpression" &&
          isNode(node.property) &&
          node.property.type === "Identifier" &&
          node.property.name === "rowsRef"
        ) {
          wiresRowsRef = true;
        }
      });

      if (!callsVirtualScroller) continue;
      consumers.push(file);
      const missing: string[] = [];
      if (!callsCodePaneFind) missing.push("createCodePaneFind");
      if (!rendersFindBar) missing.push("<CodePaneFindBar>");
      if (!wiresRowsRef) missing.push("rowsRef");
      if (missing.length > 0) missingFind.push(`${file} (missing: ${missing.join(", ")})`);
    }

    expect(consumers.sort()).toEqual([
      "src/components/git/FileDiff.tsx",
      "src/components/git/TurnDiffView.tsx",
      "src/components/timeline/FilePreviewView.tsx",
    ]);
    expect(missingFind).toEqual([]);
  });

  it("keeps codePaneFind, CodePaneFindBar, and pane-find catalog keys out of the initial boot and AppShell static closures", () => {
    const startup = new Set([
      ...staticClosure("src/index.tsx"),
      ...staticClosure("src/components/AppShell.tsx"),
    ]);
    expect(startup).not.toContain("src/lib/timeline/codePaneFind.ts");
    expect(startup).not.toContain("src/components/timeline/CodePaneFindBar.tsx");
    expect(startup).not.toContain("src/components/timeline/codePaneFind.css");
    expect(startup).not.toContain("src/lib/timeline/virtualLines.ts");

    const enTimelineKeys = new Set(
      englishCatalogCopy
        .filter((entry) => entry.file === "src/lib/i18n/catalogs/en/timeline.json")
        .map((entry) => entry.key),
    );
    const enGitKeys = new Set(
      englishCatalogCopy
        .filter((entry) => entry.file === "src/lib/i18n/catalogs/en/git.json")
        .map((entry) => entry.key),
    );
    const findKeys = [
      "git.file.findInputLabel",
      "git.file.findPlaceholder",
      "git.file.findRegionLabel",
      "git.diff.findInputLabel",
      "git.diff.findPlaceholder",
      "git.diff.findRegionLabel",
    ] as const;

    for (const key of findKeys) {
      expect(enGitKeys.has(key)).toBe(true);
      expect(isBootCatalogKey("git", key)).toBe(false);
    }
    for (const key of enTimelineKeys) {
      expect(key).not.toMatch(/^timeline\.preview\.find/);
    }
  });
});
