import { CANVAS_WIDTH } from "./html.js";

export const VISUAL_NUDGE =
  "When geometry, layout, magnitude, architecture, or a UI comparison helps, call visual_guide once, then render_visual, instead of Markdown tables, ASCII art, or Mermaid.";

export const VISUAL_GUIDE = `# Visuals in ren

Build self-contained HTML/CSS/SVG figures that ren renders inline in the thread, and reach for JavaScript only for real prototypes. Never use Mermaid or ASCII diagrams.

## When to use a visual

Use one, proactively and often several interleaved through a reply, for tradeoffs and option comparisons, metric or batch recaps, timelines, roadmaps and queues, merge histories, architecture and state flows, UI mockups, and annotated or cropped screenshots. Skip visuals for prose drafts, quick lookups, raw diffs, and plain images (write a Markdown image instead).

## Tool

Call \`render_visual\` with a short \`title\` and the \`html\` (a fragment or a full document). It validates the HTML, injects the theme below, inlines local images, saves an immutable file under \`~/.local/state/ren/visuals/\`, and returns one Markdown line:

\`\`\`
[Short title](file:///…/short-title-1a2b3c4d5e6f7a8b.html "visual")
\`\`\`

Paste that line unchanged, on its own line, where the figure belongs in your reply. ren replaces it with the live figure. Never edit the path or wrap it in a code block.

\`mode\` picks how ren shows it:

- \`auto\` (the default) renders static HTML, CSS, and SVG inline as native content, and turns anything with \`<script>\`, inline \`on*\` handlers, or \`<canvas>\` into an \`Interactive prototype\` card that opens in a dialog.
- \`static\` guarantees the inline figure and rejects JavaScript, inline handlers, and \`<canvas>\` upfront.
- \`interactive\` always renders the prototype card, even without a script.

Pass \`exportPng: true\` to also render a ${CANVAS_WIDTH * 2}px-wide PNG beside the HTML when Chrome is installed. Use it as a self-check for dense SVGs or multi-column layouts, then look at the PNG for clipped labels or collisions before replying.

## Sandbox

- Self-contained inline HTML, CSS, SVG, and JS only, and never load anything from the network.
- Static visuals render inline in the thread through a strict sanitizer: scripts, event handlers, forms, frames, and external URLs are stripped, \`html\` and \`body\` styles apply to the figure itself, \`:root\` variables stay scoped to it, and \`@media\` width queries follow the figure's own width.
- Interactive prototypes run in a sandboxed frame with an opaque origin inside the dialog.
- External asset URLs (\`<img>\`, \`<script>\`, \`<link>\`, CSS \`url()\` and \`@import\`) are rejected upfront. External \`http(s)\` \`<a href>\` links are fine; clicking one opens it in the browser.
- Viewport-height units (\`vh\`, \`dvh\`, \`svh\`, \`lvh\`, \`vb\`, \`vmax\`) are rejected: a visual sizes itself to its content.
- Local images: write \`<img src="/abs/path/shot.png">\` (or \`~/…\` or \`file://…\`), and the tool inlines it as a data URI (PNG, JPEG, WebP, GIF, SVG, AVIF; up to 4 MiB each). Relative image paths are rejected. Crop with CSS (\`object-fit\`, \`object-position\`, or a clipping wrapper with \`overflow: hidden\`).

## Static by default, earn every click

Prefer HTML, CSS, and SVG: static visuals show inline at their natural height, with selectable text and working links. Pure CSS covers most in-place interaction there, through \`<details>\` and \`<summary>\`, \`:checked\` toggles on a radio or checkbox \`<input>\` with its \`<label>\`, \`:hover\`, and CSS transitions and animations. Use JavaScript, or \`mode: "interactive"\`, only for a prototype that needs script, such as live math, dragging, or \`<canvas>\`; it shows as a compact card in the thread and runs when opened.

The initial state must read cleanly on its own, since a PNG export captures only that. Never use interactivity to hide things: no filter pills that only show fewer items (use labeled groups instead), no tabs hiding the options you are comparing (show them side by side or stacked), no collapsed \`<details>\` hiding primary rows, and no tabs packing separate charts into one box (render 2 or 3 separate visuals instead). Add controls only when clicking reveals or computes something a static layout cannot:

1. Scale zoom, such as \`0–85s\` vs \`Zoom 0–8s\` when outliers crush small bars.
2. What-if parameters or sliders that recalculate cost, latency, or capacity live.
3. Motion or interaction demos: easing, a \`Before / After\` toggle in place, or a clickable mockup of a proposed menu, popover, or state.
4. Action builders, such as clicking items to compose a copyable command.

## Canvas and overflow

ren renders inline visuals up to ${CANVAS_WIDTH}px wide (${CANVAS_WIDTH - 32}px inside the 16px body padding), and as narrow as about 340px on phones, and anything wider scrolls sideways.

- Default to single-column stacked sections, or separate visuals, for labeled charts and tables. Two columns leave under 300px each, so keep side-by-side pairs for compact cards, mockups, or \`Before | After\` images.
- In custom grids and flex rows, use \`minmax(0, 1fr)\` (never a bare \`1fr\` with \`nowrap\` children) plus \`min-width: 0\` on shrinking items, and avoid \`white-space: nowrap\` on labels that can outgrow their track.
- Collapse wide tables (4+ columns) and horizontal multi-stage strips into stacked cards or vertical steps under \`@media (max-width: 480px)\` instead of relying on horizontal scrolling.

## Theme tokens and helpers

Injected automatically. Use the token names instead of hardcoded hex colors.

- Surfaces and text: \`--bg\`, \`--surface\`, \`--surface-subtle\`, \`--ink\`, \`--muted\`, \`--hairline\`, \`--fill-muted\`, \`--font-sans\`, \`--font-mono\`. Keep \`--font-mono\` for code, paths, commands, timestamps, and raw IDs, and keep text at 13px or larger. Text in static visuals is selectable. In interactive prototypes it is off by default; opt in with \`-webkit-user-select: text; user-select: text\`.
- Accents: \`--accent\` / \`--accent-soft\` (positive or recommended), \`--blue\` / \`--blue-soft\` (neutral or info), \`--warn\` / \`--warn-soft\`, \`--danger\` / \`--danger-soft\`. They also work as distinct series colors.
- \`.cols-2\`: a two-column grid with \`minmax(0, 1fr)\` that becomes one column at 480px and below. Prefer it over hand-rolled two-column grids.
- \`.bars\` > \`.bar-row\` > label, \`.bar-track\` > \`.bar-fill\`, and \`.bar-val\`: horizontal bars with tunable \`--bar-label\` and \`--bar-val\` widths that wrap to two lines on phones.
- \`.desktop-only\` and \`.mobile-only\` switch at 480px.

\`\`\`html
<div class="bars" style="--bar-label: 160px">
  <div class="bar-row">
    <span>Label</span>
    <div class="bar-track"><div class="bar-fill" style="width: 60%; background: var(--blue)"></div></div>
    <span class="bar-val">60</span>
  </div>
</div>
\`\`\`

## Craft

- Pick the geometry that fits the idea: bars on a shared zero-based scale, timelines and waterfalls, curves, scatters and quadrants, routed SVG flows, zoomable scales or what-if sliders, motion demos, or \`Before | After\` UI mockups, all with direct labels. Draw a threshold or reference line only with a direct label, spanning behind the series. Keep one frame of reference rather than mixing superseded baselines with new estimates, unless the comparison is the point.
- Thread-native, with no slide chrome: no title banners, all-caps kickers, header rules, takeaway boxes, or KPI footers. Keep labels to 1–5 words (a short interaction hint is fine) and put no prose sentences inside the graphic.
- No double bookkeeping: never restate in the reply the numbers, timelines, or breakdowns the visual already shows. Leave links, caveats, action items, and a one-sentence takeaway.
- No boxes of text: never render grids of uniform bordered text cards that encode no magnitude or dependency; that is Markdown's job. Each visual earns its place with geometry, state, or interaction. When mocking a set of UI changes, cover all of them.
- Never combine \`border-radius\` with a single-side accent border (\`border-left\` and friends); the corner bends it into a tapered claw. Use a small colored dot, a quiet badge, a uniform 1px border, or a straight unrounded rule instead.
- Monochrome first: keep about 90% of surfaces neutral (\`--surface\` with a 1px \`--hairline\`) and use calm semantic accents and small status dots. Inside UI mockups, use the target app's real colors.
- Decision comparisons: put the recommended option first, marked \`Recommended\` (matching the option name in your reply) with a subtle uniform 1px \`--accent\` border.
- SVG connectors: plain nodes (0–4px radius, 1px border), right-angle connectors that never cross nodes or labels, at least 16px of air around arrow labels, and legible phone labels (a \`viewBox\` width of 420 or less, percentage \`x\` coordinates, or separate \`.desktop-only\` and \`.mobile-only\` SVGs).

\`\`\`html
<svg viewBox="0 0 ${CANVAS_WIDTH - 32} 160" width="100%">
  <defs>
    <marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M0,1 L7,4 L0,7 Z" fill="var(--accent)" />
    </marker>
  </defs>
</svg>
\`\`\`
`;
