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

- \`static\` (the default) guarantees an inline HTML, CSS, and SVG figure at its natural height and rejects \`<script>\`, inline \`on*\` handlers, \`<canvas>\`, and interactive SVG animations upfront.
- \`interactive\` renders a compact \`Interactive prototype\` card that opens in a dialog; pass it explicitly only when the figure genuinely needs JavaScript or \`<canvas>\`.
- \`auto\` classifies from the HTML instead of rejecting scripts; prefer omitting \`mode\` so stray scripts never demote an inline figure into a dialog card.

Pass \`exportPng: true\` to also render a ${CANVAS_WIDTH * 2}px-wide PNG beside the HTML when Chrome is installed. Use it as a self-check for dense SVGs or multi-column layouts, then look at the PNG for clipped labels or collisions before replying.

## Sandbox

- Self-contained inline HTML, CSS, SVG, and JS only, and never load anything from the network.
- Static visuals render inline in the thread through a strict sanitizer: scripts, event handlers, forms, frames, and external URLs are stripped, \`html\` and \`body\` styles apply to the figure itself, \`:root\` variables stay scoped to it, and \`@media\` width queries follow the figure's own width.
- Interactive prototypes run in a sandboxed frame with an opaque origin inside the dialog.
- External asset URLs (\`<img>\`, \`<script>\`, \`<link>\`, CSS \`url()\` and \`@import\`) are rejected upfront. External \`http(s)\` \`<a href>\` links are fine; clicking one opens it in the browser.
- Viewport-height units (\`vh\`, \`dvh\`, \`svh\`, \`lvh\`, \`vb\`, \`vmax\`) are rejected: a visual sizes itself to its content.
- Local images: write \`<img src="/abs/path/shot.png">\` (or \`~/…\` or \`file://…\`), and the tool inlines it as a data URI (PNG, JPEG, WebP, GIF, SVG, AVIF; up to 4 MiB each). Relative image paths are rejected. Crop with CSS (\`object-fit\`, \`object-position\`, or a clipping wrapper with \`overflow: hidden\`).

## Static by default, earn every click

Always prefer inline static HTML, CSS, and SVG: it shows right in the thread at its natural height, with selectable text, working links, and zero extra click. Comparison tables, charts, timelines, flows, and static UI mockups must stay inline — never pass \`mode: "interactive"\` or add JS for them. Pure CSS covers most in-place interaction inline, through \`<details>\` and \`<summary>\`, \`:checked\` toggles on a radio or checkbox \`<input>\` with its \`<label>\`, \`:hover\`, and CSS transitions and animations, and \`data-ren-draft\` handles 1-click option choices without JS. Opt into \`mode: "interactive"\` with JavaScript only for a real prototype that needs script, such as live math, dragging, or \`<canvas>\`; it collapses to a compact card in the thread and only runs when opened.

The initial state must read cleanly on its own, since a PNG export captures only that. Never use interactivity to hide things: no filter pills that only show fewer items (use labeled groups instead), no tabs hiding the options you are comparing (show them side by side or stacked), no collapsed \`<details>\` hiding primary rows, and no tabs packing separate charts into one box (render 2 or 3 separate visuals instead). Add controls only when clicking reveals or computes something a static layout cannot:

1. Scale zoom, such as \`0–85s\` vs \`Zoom 0–8s\` when outliers crush small bars.
2. What-if parameters or sliders that recalculate cost, latency, or capacity live.
3. Motion or interaction demos: easing, a \`Before / After\` toggle in place, or a clickable mockup of a proposed menu, popover, or state.
4. Action builders, such as clicking items to compose a copyable command.

### Draft buttons

Put \`data-ren-draft="plain text"\` on any \`<button type="button">\` to append that text to the active thread's composer draft when clicked (joined with a blank line when the draft already has text; never auto-sent). Works both inline in static visuals (for 1-click option choices such as \`<button type="button" data-ren-draft="Use option B">Use B</button>\`) and inside interactive prototypes (update \`btn.dataset.renDraft\` on input or in the button's own click handler before bubbling). Place the button where it belongs in the figure; ren adds no extra dialog or composer chrome. In Peek or read-only views, clicking copies the text to the clipboard instead.

## Canvas and overflow

ren renders inline visuals up to ${CANVAS_WIDTH}px wide (${CANVAS_WIDTH - 32}px inside the 16px body padding), and as narrow as about 340px on phones, and anything wider scrolls sideways.

- Default to single-column stacked sections, or separate visuals, for labeled charts and tables. Two columns leave under 300px each, so keep side-by-side pairs for compact cards, mockups, or \`Before | After\` images.
- In custom grids and flex rows, use \`minmax(0, 1fr)\` (never a bare \`1fr\` with \`nowrap\` children) plus \`min-width: 0\` on shrinking items, and avoid \`white-space: nowrap\` on labels that can outgrow their track.
- Collapse wide tables (4+ columns) and horizontal multi-stage strips into stacked cards or vertical steps under \`@media (max-width: 480px)\` instead of relying on horizontal scrolling.

## Theme tokens and helpers

Injected automatically. Use the token names instead of hardcoded hex colors.

- Surfaces, ink, and layout: \`--canvas-width\` (${CANVAS_WIDTH}px), \`--bg\`, \`--surface\`, \`--surface-subtle\`, \`--ink\`, \`--muted\`, \`--hairline\`, \`--fill-muted\`, \`--ring\` (focus outline), \`--font-sans\`, \`--font-mono\` (also applied by \`.mono\`). Keep \`--font-mono\` for code, paths, commands, timestamps, and raw IDs, and keep text at 13px or larger. Text in static visuals is selectable. In interactive prototypes it is off by default; opt in with \`-webkit-user-select: text; user-select: text\`.
- Signals and series: \`--accent\` / \`--accent-soft\` (blue, default series, primary actions, links, and recommended highlights), \`--success\` / \`--success-soft\` (green, positive gains or passing states), \`--warn\` / \`--warn-soft\`, \`--danger\` / \`--danger-soft\`, and \`--blue\` / \`--blue-soft\` (aliases of \`--accent\` / \`--accent-soft\`). Use \`--fill-muted\` for neutral baselines alongside semantic series colors.
- \`.cols-2\`: a two-column grid with \`minmax(0, 1fr)\` that becomes one column at 480px and below. Prefer it over hand-rolled two-column grids.
- \`.bars\` > \`.bar-row\` > label, \`.bar-track\` > \`.bar-fill\`, and \`.bar-val\`: horizontal bars locked onto one shared CSS \`subgrid\` track so long value labels never shift individual bars off the zero-based scale. Tune \`--bar-label\` (default \`116px\`) and minimum \`--bar-val\` (default \`68px\`). Marks are square (\`border-radius: 0\`) and default to \`--accent\` blue; rows wrap cleanly to two lines on phones (\`<= 480px\`).
- \`.table-wrap\` and semantic \`<table>\`: horizontal overflow guard with clean dark borders, \`th\` bottom-aligned at weight \`500\`, \`td\` baseline-aligned with \`tabular-nums\`, \`.num\` for right-aligned nowrap numbers, and \`align="left" | "center" | "right"\` support on \`th\`/\`td\`.
- \`.stat-strip\` > \`.stat\` (\`.stat-label\`, \`.stat-value\`, \`.stat-note\`): hairline-bounded metric strip with \`tabular-nums\` that stacks vertically at 480px and below.
- \`.deltas\` > \`.delta-row\` (\`.delta-label\`, \`.delta-before\`, \`.delta-arrow\`, \`.delta-after\`, optional \`.delta-diff\`): before-to-after comparison rows with a shared \`subgrid\` and a dedicated centered \`24px\` arrow lane; stacks the label above the values on phones.
- \`.ref-line\` (vertical), \`.ref-line-h\` (horizontal), and \`.ref-label\`: centered 1px dashed threshold or event line spanning behind data marks (\`z-index: 0\` in positioned HTML containers such as \`.bar-track\` or plot frames, and \`stroke-dasharray\` on SVG \`<line>\`).
- Native dark controls: \`input\`, \`select\`, \`textarea\`, \`button\`, \`.field-unit\` (inline input + \`.unit\` suffix/prefix), \`aria-invalid="true"\` danger border, and \`--ring\` \`:focus-visible\` outlines styled automatically for interactive prototypes.
- \`.desktop-only\` and \`.mobile-only\` switch at 480px.

\`\`\`html
<div class="bars" style="--bar-label: 160px">
  <div class="bar-row">
    <span>Baseline</span>
    <div class="bar-track"><div class="bar-fill" style="width: 80%; background: var(--fill-muted)"></div></div>
    <span class="bar-val">420 ms</span>
  </div>
  <div class="bar-row">
    <span>After cache</span>
    <div class="bar-track">
      <div class="ref-line" style="left: 50%"></div>
      <div class="bar-fill" style="width: 34%"></div>
    </div>
    <span class="bar-val">180 ms</span>
  </div>
</div>
\`\`\`

## Craft

- Pick the geometry that fits the idea: bars on a shared zero-based scale, timelines and waterfalls, curves, scatters and quadrants, routed SVG flows, zoomable scales or what-if sliders, motion demos, or \`Before | After\` UI mockups, all with direct labels. Draw a threshold or event line centered on its coordinate behind the marks, with a direct label. Keep one frame of reference rather than mixing superseded baselines with new estimates, unless the comparison is the point.
- Missing vs. observed zero: show missing or unmeasured data as \`—\` in tables and readouts, breaks/gaps in line charts, and dashed empty cells in grids — never \`0\`, \`N/A\`, \`null\`, or a silent blank. Reserve \`0\` strictly for an observed zero.
- Denominator and rate honesty: always state the denominator (\`n = …\`, sample window, or unit base) next to percentages and rates, and never mix incompatible denominators on one scale.
- Square data marks: keep \`border-radius: 0\` on quantitative bars, stacked segments, and columns; reserve border radius for containers, badges, and controls.
- Interactive prototype state: store one canonical state in full floating-point precision and format only on render (never re-parse formatted output back into state). When the user types an empty, partial, or invalid value, preserve their raw input string, flag it with \`aria-invalid="true"\` and an inline hint, and keep showing the last valid result instead of silently clamping or overwriting the field.
- Thread-native, with no slide chrome: no title banners, all-caps kickers, header rules, takeaway boxes, or KPI footers. Keep labels to 1–5 words (a short interaction hint is fine) and put no prose sentences inside the graphic.
- No double bookkeeping: never restate in the reply the numbers, timelines, or breakdowns the visual already shows. Leave links, caveats, action items, and a one-sentence takeaway.
- No boxes of text: never render grids of uniform bordered text cards that encode no magnitude or dependency; that is Markdown's job. Each visual earns its place with geometry, state, or interaction. When mocking a set of UI changes, cover all of them.
- Never combine \`border-radius\` with a single-side accent border (\`border-left\` and friends); the corner bends it into a tapered claw. Use a small colored dot, a quiet badge, a uniform 1px border, or a straight unrounded rule instead.
- Monochrome first: keep about 90% of surfaces neutral (\`--surface\` with a 1px \`--hairline\`) and use calm semantic accents and small status dots. Inside UI mockups, use the target app's real colors.
- Decision comparisons: put the recommended option first, marked \`Recommended\` (matching the option name in your reply) with a subtle uniform 1px \`--accent\` border.
- SVG connectors: plain nodes (0–4px radius, 1px border), right-angle connectors that never cross nodes or labels, at least 16px of air around arrow labels, proportional arrowheads (\`3×\` stroke width wide by \`4×\` stroke width long, with the line ending at the arrowhead base so the stroke never pokes through the tip), and legible phone labels (a \`viewBox\` width of 420 or less, percentage \`x\` coordinates, or separate \`.desktop-only\` and \`.mobile-only\` SVGs).

\`\`\`html
<svg viewBox="0 0 ${CANVAS_WIDTH - 32} 160" width="100%">
  <defs>
    <marker id="arr" viewBox="0 0 4 3" refX="0" refY="1.5" markerWidth="4" markerHeight="3" orient="auto">
      <path d="M0,0 L4,1.5 L0,3 Z" fill="var(--accent)" />
    </marker>
  </defs>
  <line class="ref-line" x1="304" y1="16" x2="304" y2="144" />
  <line x1="120" y1="80" x2="298" y2="80" stroke="var(--accent)" stroke-width="1.5" marker-end="url(#arr)" />
</svg>
\`\`\`

## Reject generated-design reflexes

- No rounded bars or quantitative data marks (\`border-radius: 0\` on bars and segments).
- No green-by-default bars (default series is \`--accent\` blue or \`--fill-muted\`; reserve \`--success\` green for positive outcomes).
- No per-row bar widths (keep every bar on one shared zero-based track inside \`.bars\`).
- No decorative KPI boxes (use \`.stat-strip\` with hairlines instead of grids of boxed metric cards).
- No invented metrics, placeholder numbers, or fabricated states (use \`—\` for missing values and label hypothetical inputs explicitly).
`;
