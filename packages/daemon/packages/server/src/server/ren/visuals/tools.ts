import type { VisualMode } from "@ren/protocol/ren/visual-policy";
import { z } from "zod";
import { defineRenTool, type RenTool } from "../tools.js";
import { VISUAL_GUIDE } from "./guide.js";
import { buildVisual, VisualValidationError } from "./html.js";
import { exportPng, type PngExporter } from "./png.js";
import { defaultVisualsDir, storeVisual } from "./store.js";

interface VisualToolOptions {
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
      "Save a self-contained inline HTML/CSS/SVG figure (or an explicit interactive prototype) and return the Markdown line that embeds it in the thread. Call visual_guide first for the sandbox rules, theme tokens, and craft.",
    input: z.object({
      title: z.string().min(1).max(200).describe("Short title, shown as the figure's label"),
      html: z.string().min(1).describe("HTML fragment or full document, self-contained"),
      exportPng: z
        .boolean()
        .optional()
        .describe("Also render a PNG beside the HTML to check the layout"),
      mode: z
        .enum(["static", "interactive", "auto"])
        .optional()
        .describe(
          "static (default) renders HTML/CSS/SVG inline and rejects <script>, on* handlers, <canvas>, and interactive SVG animations; pass interactive only for a prototype that genuinely needs JavaScript or <canvas> in a dialog; auto classifies from the HTML",
        ),
    }),
    async execute({ title, html, exportPng: wantsPng, mode }, { signal }) {
      const requestedMode = mode ?? "static";
      let built: { html: string; mode: VisualMode };
      try {
        built = await buildVisual(html, requestedMode);
      } catch (error) {
        if (error instanceof VisualValidationError) return { isError: true, text: error.message };
        throw error;
      }
      const stored = await storeVisual(title, built.html, dir());
      const pasteHint =
        built.mode === "interactive"
          ? requestedMode === "auto"
            ? 'Rendered as an Interactive prototype card (opens in a dialog) because the HTML contains script, inline event handlers, <canvas>, interactive SVG animation, or ren-visual-mode="interactive". Remove them if this should render inline. Paste the line above unchanged, on its own line, where the figure belongs.'
            : "Rendered as an Interactive prototype card (opens in a dialog). Paste the line above unchanged, on its own line, where the figure belongs."
          : "Paste the line above unchanged, on its own line, where the figure belongs.";
      const lines = [stored.markdown, "", pasteHint];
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
          mode: built.mode,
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
