import fs from "node:fs";
import path from "node:path";
import solid from "@solidjs/vite-plugin";
import { build, type Plugin } from "vite";
import { describe, expect, it } from "vitest";
import { createLucideIconPlugin, findBundleLucideRuntimeLeaks } from "./lucideIconPlugin.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const ICONS_DIR = path.join(ROOT, "node_modules/@lucide/solid/dist/source/icons");

describe("lucideIconPlugin", () => {
  const plugin = createLucideIconPlugin(ROOT);

  it("transforms every canonical @lucide/solid icon and skips re-exports and index", () => {
    const files = fs.readdirSync(ICONS_DIR).filter((name) => name.endsWith(".jsx"));
    expect(files.length).toBeGreaterThan(2000);

    let transformed = 0;
    let skipped = 0;
    const unexpected: string[] = [];

    for (const file of files) {
      const fullPath = path.join(ICONS_DIR, file);
      const source = fs.readFileSync(fullPath, "utf8");
      const result = plugin.transform(source, fullPath);
      if (
        file === "index.jsx" ||
        /import \{ default as default2 \} from "\.\/[^"]+";/.test(source)
      ) {
        if (result !== null) unexpected.push(`should skip ${file}`);
        skipped++;
        continue;
      }
      if (!result?.code.includes("createLucideIcon(")) {
        unexpected.push(`failed to transform ${file}`);
        continue;
      }
      if (result.code.includes("vectorEffect") || result.code.includes("useLucideIcon")) {
        unexpected.push(`residual lucide runtime in ${file}`);
        continue;
      }
      transformed++;
    }

    expect(unexpected).toEqual([]);
    expect(transformed).toBeGreaterThan(2000);
    expect(skipped).toBeGreaterThan(300);
  });

  it("preserves aliases and non-24 viewBox size when present", () => {
    const id = path.join(ICONS_DIR, "custom.jsx");
    const sample = `
import useLucideIcon from "../useLucideIcon";
var iconData = { name: "custom", size: 16, aliases: ["old-custom"] };
var Custom = (props) => {
  const icon = useLucideIcon(props, iconData);
  const elements = [
    <path vector-effect={icon.vectorEffect()} d={"M0 0h16"} />,
    <circle vector-effect={icon.vectorEffect()} cx={"8"} cy={"8"} r={"4"} />
  ];
  return <svg {...icon.attributes()}>{[...elements, props.children]}</svg>;
};
export { Custom as default };
`;
    const result = plugin.transform(sample, id);
    expect(result?.code).toContain(
      'export default /* @__PURE__ */ createLucideIcon("custom", "<path d=\\"M0 0h16\\"/><circle cx=\\"8\\" cy=\\"8\\" r=\\"4\\"/>", "lucide-old-custom", 16);',
    );
  });

  it("falls back to null for non-lucide paths or unsupported dynamic icon markup", () => {
    expect(plugin.transform("export default 1;", "/tmp/other.jsx")).toBeNull();

    const id = path.join(ICONS_DIR, "unsupported.jsx");
    const dynamicAttr = `
import useLucideIcon from "../useLucideIcon";
var iconData = { name: "unsupported", size: 24 };
var Unsupported = (props) => {
  const icon = useLucideIcon(props, iconData);
  const elements = [
    <path vector-effect={icon.vectorEffect()} d={props.d} />
  ];
  return <svg {...icon.attributes()}>{[...elements, props.children]}</svg>;
};
export { Unsupported as default };
`;
    expect(plugin.transform(dynamicAttr, id)).toBeNull();
  });

  it("fails minified production Vite builds when a skipped icon leaks mangled Lucide runtime into entry or lazy chunks", async () => {
    const entryId = path.join(ROOT, "src/__virtual_lucide_entry__.tsx");
    const lazyId = path.join(ROOT, "src/__virtual_lucide_lazy__.tsx");
    const virtualSources = new Map<string, string>([
      [
        lazyId,
        [
          'import Plus from "@lucide/solid/icons/plus";',
          "export default function LazyPanel() { return <Plus size={16} strokeWidth={1.85} />; }",
        ].join("\n"),
      ],
      [
        entryId,
        [
          'import Check from "@lucide/solid/icons/check";',
          `const loadLazy = () => import(${JSON.stringify(lazyId)});`,
          "function Entry() { return <Check size={16} strokeWidth={2} />; }",
          "Object.assign(globalThis, { __lucideFixture: [Entry, loadLazy] });",
        ].join("\n"),
      ],
    ]);
    const virtualFixture: Plugin = {
      name: "test:virtual-lucide-fixture",
      enforce: "pre",
      resolveId(id) {
        return virtualSources.has(id) ? id : null;
      },
      load(id) {
        return virtualSources.get(id) ?? null;
      },
    };

    const buildWith = (extraPlugins: Plugin[], includeGuard: boolean) => {
      const lucide = createLucideIconPlugin(ROOT);
      const lucidePlugin: Plugin = {
        name: lucide.name,
        enforce: "pre",
        transform: lucide.transform,
        ...(includeGuard ? { generateBundle: lucide.generateBundle } : {}),
      };
      return build({
        root: ROOT,
        configFile: false,
        logLevel: "silent",
        plugins: [virtualFixture, ...extraPlugins, lucidePlugin, solid()],
        build: {
          write: false,
          minify: true,
          rolldownOptions: { input: entryId },
        },
      });
    };

    const cleanResult = await buildWith([], true);
    const cleanOutput = Array.isArray(cleanResult) ? cleanResult[0] : cleanResult;
    expect(cleanOutput && "output" in cleanOutput).toBe(true);

    const breakLazyIconTransform: Plugin = {
      name: "test:break-plus-icon-transform",
      enforce: "pre",
      transform(code, id) {
        if (/[\\/]@lucide[\\/]solid[\\/]dist[\\/]source[\\/]icons[\\/]plus\.jsx(?:$|\?)/.test(id)) {
          return code.replace(/\bvar iconData\b/, "const iconData");
        }
        return null;
      },
    };

    const unguarded = await buildWith([breakLazyIconTransform], false);
    const unguardedOutput = Array.isArray(unguarded) ? unguarded[0] : unguarded;
    if (!unguardedOutput || !("output" in unguardedOutput)) {
      throw new Error("Expected RollupOutput from Vite build");
    }
    const bundleRecord = Object.fromEntries(
      unguardedOutput.output.map((item) => [item.fileName, item]),
    );
    const emittedJs = unguardedOutput.output
      .filter((item) => item.type === "chunk")
      .map((item) => item.code)
      .join("\n");
    expect(/\buseLucideIcon\b/.test(emittedJs)).toBe(false);
    expect(findBundleLucideRuntimeLeaks(bundleRecord)).toEqual(
      expect.arrayContaining([expect.stringMatching(/useLucideIcon\.jsx \(\d+ B\)$/)]),
    );

    await expect(buildWith([breakLazyIconTransform], true)).rejects.toThrow(
      /lucideIconPlugin: @lucide\/solid runtime leaked into built chunks[\s\S]*useLucideIcon\.jsx/,
    );
  });
});
