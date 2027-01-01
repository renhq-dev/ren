import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenTool, RenToolContext } from "../tools.js";
import { VISUAL_GUIDE } from "./guide.js";
import { buildVisualHtml } from "./html.js";
import { createVisualTools } from "./tools.js";

const context: RenToolContext = { agentId: "t1", signal: new AbortController().signal };

function tool(tools: RenTool[], name: string): RenTool {
  const found = tools.find((entry) => entry.name === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
}

async function call(definition: RenTool, input: unknown) {
  return definition.execute(await definition.input.parseAsync(input), context);
}

describe("visual tools", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-visuals-tools-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("renders a themed static visual by default and returns the line to paste", async () => {
    const png = vi.fn();
    const render = tool(createVisualTools({ dir: () => dir, png }), "render_visual");
    const result = await call(render, { title: "Queue depth", html: "<p>depth</p>" });
    const content = result.structuredContent as { path: string; markdown: string; mode: string };
    expect(result.isError).toBeUndefined();
    expect(result.text?.split("\n")[0]).toBe(content.markdown);
    expect(content.markdown).toBe(`[Queue depth](file://${content.path} "visual")`);
    expect(content.mode).toBe("static");
    expect(result.text).not.toContain("Interactive prototype");
    expect(await readFile(content.path, "utf8")).toContain('<style id="ren-visual-theme">');
    expect(png).not.toHaveBeenCalled();
  });

  it("reports sandbox violations as tool errors without writing a file", async () => {
    const render = tool(createVisualTools({ dir: () => dir }), "render_visual");
    const result = await call(render, { title: "x", html: '<img src="https://cdn.test/a.png">' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("External asset URLs are blocked");
    expect(await readdir(dir)).toEqual([]);
  });

  it("rejects interactive HTML by default and in explicit static mode without writing a file", async () => {
    const render = tool(createVisualTools({ dir: () => dir }), "render_visual");
    const defaulted = await call(render, { title: "x", html: "<script>1</script>" });
    expect(defaulted.isError).toBe(true);
    expect(defaulted.text).toContain("A static visual can't contain");
    const result = await call(render, { title: "x", html: "<canvas></canvas>", mode: "static" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("A static visual can't contain");
    expect(await readdir(dir)).toEqual([]);
    await expect(
      render.input.parseAsync({ title: "x", html: "<p>x</p>", mode: "dynamic" }),
    ).rejects.toThrow(/Invalid option|static|interactive/i);
  });

  it("marks explicit interactive prototypes and warns when auto mode classifies HTML as interactive", async () => {
    const render = tool(createVisualTools({ dir: () => dir }), "render_visual");
    const forced = await call(render, { title: "Proto", html: "<p>x</p>", mode: "interactive" });
    const autoStatic = await call(render, { title: "Auto", html: "<p>x</p>", mode: "auto" });
    const autoInteractive = await call(render, {
      title: "Scripted",
      html: "<script>1</script>",
      mode: "auto",
    });
    const read = async (result: typeof forced) =>
      readFile((result.structuredContent as { path: string }).path, "utf8");
    expect(await read(forced)).toContain('<meta name="ren-visual-mode" content="interactive">');
    expect(forced.structuredContent).toMatchObject({ mode: "interactive" });
    expect(forced.text).toContain("Interactive prototype card");
    expect(await read(autoStatic)).not.toContain("ren-visual-mode");
    expect(autoStatic.structuredContent).toMatchObject({ mode: "static" });
    expect(autoStatic.text).not.toContain("Interactive prototype");
    expect(await read(autoInteractive)).not.toContain("ren-visual-mode");
    expect(autoInteractive.structuredContent).toMatchObject({ mode: "interactive" });
    expect(autoInteractive.text).toContain("Interactive prototype card");
    expect(autoInteractive.text).toContain("Remove them if this should render inline");
  });

  it("rejects a missing title or HTML through the input schema", async () => {
    const render = tool(createVisualTools({ dir: () => dir }), "render_visual");
    await expect(render.input.parseAsync({ title: "", html: "<p>x</p>" })).rejects.toThrow(
      /Too small|title|>=1/i,
    );
    await expect(render.input.parseAsync({ title: "x" })).rejects.toThrow(
      /Invalid input|html|string/i,
    );
  });

  it("exports a PNG on request and keeps the visual when the export fails", async () => {
    const png = vi.fn(async (htmlPath: string) => ({
      path: htmlPath.replace(/\.html$/, ".png"),
      width: 1,
      height: 1,
    }));
    const render = tool(createVisualTools({ dir: () => dir, png }), "render_visual");
    const ok = await call(render, { title: "a", html: "<p>a</p>", exportPng: true });
    const okContent = ok.structuredContent as { path: string; pngPath: string };
    expect(png).toHaveBeenCalledWith(okContent.path, context.signal);
    expect(okContent.pngPath).toBe(okContent.path.replace(/\.html$/, ".png"));
    expect(ok.text).toContain(`PNG: ${okContent.pngPath}`);

    png.mockRejectedValueOnce(new Error("no chrome"));
    const failed = await call(render, { title: "b", html: "<p>b</p>", exportPng: true });
    expect(failed.isError).toBeUndefined();
    expect(failed.text).toContain("PNG export failed: no chrome");
    expect(failed.structuredContent).toMatchObject({ pngError: "no chrome" });
  });

  it("serves the full playbook from visual_guide", async () => {
    const guide = tool(createVisualTools({ dir: () => dir }), "visual_guide");
    const result = await call(guide, {});
    expect(result.text).toBe(VISUAL_GUIDE);
    expect(VISUAL_GUIDE.length).toBeGreaterThan(6000);
    expect(VISUAL_GUIDE).toContain("render_visual");
    expect(VISUAL_GUIDE).toContain('`mode: "interactive"`');
    expect(VISUAL_GUIDE).toContain("`<details>` and `<summary>`");
    expect(VISUAL_GUIDE).toContain("`:checked` toggles");
    expect(VISUAL_GUIDE).toContain("Missing vs. observed zero");
    expect(VISUAL_GUIDE).toContain("Denominator and rate honesty");
    expect(VISUAL_GUIDE).toContain("Square data marks");
    expect(VISUAL_GUIDE).toContain("Interactive prototype state");
    expect(VISUAL_GUIDE).toContain("Reject generated-design reflexes");
    expect(VISUAL_GUIDE).toContain('refX="0"');
    expect(VISUAL_GUIDE).toContain("data-ren-draft");
    expect(VISUAL_GUIDE).toContain("dataset.renDraft");
  });

  it("documents every injected theme token and public class with no stale symbols", async () => {
    const themed = await buildVisualHtml("<p>x</p>");
    const style = /<style id="ren-visual-theme">([\s\S]*?)<\/style>/.exec(themed)?.[1] ?? "";
    expect(style.length).toBeGreaterThan(0);

    const rootBlock = /:root\s*\{([^}]*)\}/.exec(style)?.[1] ?? "";
    const declaredTokens = new Set<string>();
    for (const [, name] of rootBlock.matchAll(/(--[a-z][a-z0-9-]*)\s*:/g)) {
      if (name) declaredTokens.add(name);
    }
    const tunableTokens = new Set<string>();
    const unbackedRefs: string[] = [];
    for (const [, name, fallback] of style.matchAll(
      /var\(\s*(--[a-z][a-z0-9-]*)\s*(?:,([^)]+))?\)/g,
    )) {
      if (!name) continue;
      if (fallback !== undefined && !declaredTokens.has(name)) {
        tunableTokens.add(name);
      } else if (!declaredTokens.has(name)) {
        unbackedRefs.push(name);
      }
    }
    expect(unbackedRefs).toEqual([]);

    const themeTokens = new Set([...declaredTokens, ...tunableTokens]);
    const themeClasses = new Set<string>();
    const selectorsOnly = style.replace(/\{[^{}]*\}/g, " ");
    for (const [, name] of selectorsOnly.matchAll(/\.([a-z][a-z0-9-]*)/g)) {
      if (name) themeClasses.add(`.${name}`);
    }
    expect(declaredTokens.size).toBeGreaterThan(0);
    expect(themeClasses.size).toBeGreaterThan(0);

    const helpersSection =
      /## Theme tokens and helpers([\s\S]*?)## Craft/.exec(VISUAL_GUIDE)?.[1] ?? "";
    expect(helpersSection.length).toBeGreaterThan(0);

    const missingTokens = [...themeTokens].filter(
      (token) => !helpersSection.includes(`\`${token}\``),
    );
    const missingClasses = [...themeClasses].filter(
      (cls) => !helpersSection.includes(`\`${cls}\``),
    );
    expect(missingTokens).toEqual([]);
    expect(missingClasses).toEqual([]);

    const referencedTokens = new Set<string>();
    for (const [, name] of VISUAL_GUIDE.matchAll(/`(--[a-z][a-z0-9-]*)`/g)) {
      if (name) referencedTokens.add(name);
    }
    for (const [, name] of VISUAL_GUIDE.matchAll(/var\(\s*(--[a-z][a-z0-9-]*)\b/g)) {
      if (name) referencedTokens.add(name);
    }
    for (const [, name] of VISUAL_GUIDE.matchAll(/style="[^"]*(--[a-z][a-z0-9-]*)\s*:/g)) {
      if (name) referencedTokens.add(name);
    }

    const referencedClasses = new Set<string>();
    for (const [, name] of VISUAL_GUIDE.matchAll(/`(\.[a-z][a-z0-9-]*)`/g)) {
      if (name) referencedClasses.add(name);
    }
    for (const [, rawList] of VISUAL_GUIDE.matchAll(/\bclass="([^"]+)"/g)) {
      if (!rawList) continue;
      for (const cls of rawList.trim().split(/\s+/)) {
        if (cls) referencedClasses.add(`.${cls}`);
      }
    }

    const staleTokens = [...referencedTokens].filter((token) => !themeTokens.has(token));
    const staleClasses = [...referencedClasses].filter((cls) => !themeClasses.has(cls));
    expect(staleTokens).toEqual([]);
    expect(staleClasses).toEqual([]);
  });
});
