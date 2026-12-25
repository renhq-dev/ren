import { z } from "zod";
import { defineRenTool, type RenTool } from "../tools.js";
import { VISUAL_GUIDE } from "./guide.js";
import { buildVisualHtml, VisualValidationError } from "./html.js";
import { exportPng, type PngExporter } from "./png.js";
import { defaultVisualsDir, storeVisual } from "./store.js";

export interface VisualToolOptions {
  dir?: () => string;
  png?: PngExporter;
}

export function createVisualTools(options: VisualToolOptions = {}): RenTool[] {
  const dir = options.dir ?? (() => defaultVisualsDir());
  const png = options.png ?? exportPng;

  const renderVisual = defineRenTool({
    name: "render_visual",
    title: "Render visual",
    description:
      "Save a self-contained HTML/CSS/SVG/JS figure and return the Markdown line that embeds it in the thread. Call visual_guide first for the sandbox rules, theme tokens, and craft.",
    input: z.object({
      title: z.string().min(1).max(200).describe("Short title, shown as the figure's label"),
      html: z.string().min(1).describe("HTML fragment or full document, self-contained"),
      exportPng: z
        .boolean()
        .optional()
        .describe("Also render a PNG beside the HTML to check the layout"),
      mode: z
        .enum(["auto", "static", "interactive"])
        .optional()
        .describe(
          "auto (default) renders HTML/CSS/SVG inline and JS as a prototype card; static rejects JS, on* handlers, and <canvas>; interactive always opens as a prototype in a dialog",
        ),
    }),
    async execute({ title, html, exportPng: wantsPng, mode }, { signal }) {
      let built: string;
      try {
        built = await buildVisualHtml(html, mode ?? "auto");
      } catch (error) {
        if (error instanceof VisualValidationError) return { isError: true, text: error.message };
        throw error;
      }
      const stored = await storeVisual(title, built, dir());
      const lines = [
        stored.markdown,
        "",
        "Paste the line above unchanged, on its own line, where the figure belongs.",
      ];
      let pngPath: string | undefined;
      let pngError: string | undefined;
      if (wantsPng) {
        try {
          pngPath = (await png(stored.path, signal)).path;
          lines.push(`PNG: ${pngPath}`);
        } catch (error) {
          pngError = error instanceof Error ? error.message : String(error);
          lines.push(`PNG export failed: ${pngError}`);
        }
      }
      return {
        text: lines.join("\n"),
        structuredContent: {
          path: stored.path,
          url: stored.url,
          markdown: stored.markdown,
          ...(pngPath ? { pngPath } : {}),
          ...(pngError ? { pngError } : {}),
        },
      };
    },
  });

  const visualGuide = defineRenTool({
    name: "visual_guide",
    title: "Visual guide",
    description:
      "Read the playbook for ren visuals: when to use one, sandbox rules, theme tokens, layout, and craft.",
    input: z.object({}),
    execute: async () => ({ text: VISUAL_GUIDE }),
  });

  return [renderVisual, visualGuide];
}
