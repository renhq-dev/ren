import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenTool, RenToolContext } from "../tools.js";
import { VISUAL_GUIDE } from "./guide.js";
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

  it("renders a themed visual and returns the line to paste", async () => {
    const png = vi.fn();
    const render = tool(createVisualTools({ dir: () => dir, png }), "render_visual");
    const result = await call(render, { title: "Queue depth", html: "<p>depth</p>" });
    const content = result.structuredContent as { path: string; markdown: string };
    expect(result.isError).toBeUndefined();
    expect(result.text?.split("\n")[0]).toBe(content.markdown);
    expect(content.markdown).toBe(`[Queue depth](file://${content.path} "visual")`);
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

  it("rejects interactive HTML in static mode as a tool error without writing a file", async () => {
    const render = tool(createVisualTools({ dir: () => dir }), "render_visual");
    const result = await call(render, { title: "x", html: "<canvas></canvas>", mode: "static" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("A static visual can't contain");
    expect(await readdir(dir)).toEqual([]);
    await expect(
      render.input.parseAsync({ title: "x", html: "<p>x</p>", mode: "dynamic" }),
    ).rejects.toThrow(/Invalid option|static|interactive/i);
  });

  it("marks interactive prototypes and leaves auto visuals for ren to classify", async () => {
    const render = tool(createVisualTools({ dir: () => dir }), "render_visual");
    const forced = await call(render, { title: "Proto", html: "<p>x</p>", mode: "interactive" });
    const auto = await call(render, { title: "Auto", html: "<p>x</p>" });
    const read = async (result: typeof forced) =>
      readFile((result.structuredContent as { path: string }).path, "utf8");
    expect(await read(forced)).toContain('<meta name="ren-visual-mode" content="interactive">');
    expect(await read(auto)).not.toContain("ren-visual-mode");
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
  });
});
