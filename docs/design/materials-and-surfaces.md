# Materials and surfaces

Use [color roles](../DESIGN_SYSTEM.md#color-and-signals) and inspect `/?design&specimen=elevation-materials` against real content.

## Depth

Light comes from above. Reserve top glints for raised surfaces. Keep grouped cards lighter than split panes and opaque sheets. Recess code with a darker fill, inset shadow and quiet border. Keep earlier messages grounded so they don't compete with selection.

On Black, shadows disappear and strong borders turn the layout into a wireframe. Leave shell, canvas and media black. Lift dialogs above the rail with fill alone. Apply `#ren-visual-theme` on Black and high-contrast modes so visuals follow the active surface and `--hairline`.

## Glass and edges

Judge the composited result. Floating overlays should sit above the composer with the queue quieter beneath it. Keep a split dialog's rail darker than its content. Keep reading surfaces, confirmations, prompts and phone sheets opaque.

Use one glass layer per surface. Choose `glassMicro` for tips and previews, `glassPill` for compact floating controls, `glassBar` for the composer and `glassSmoked` for menus, notices, search, queue and split rails.

- Give each seam one owner. Use neutral strokes on opaque surfaces and alpha rims over variable backgrounds. Separate nested cards with tone. Check rims at higher contrast with transparency on and off. Keep composited `--on-glass-*` inks and tinted-surface inks (`--*-tint-ink`, `--*-muted-ink`) at AA contrast.
- Keep structural hairlines quiet. Strengthen control edges on interaction. Keep essential unchecked strokes and scrollbar thumbs at 3:1 non-text contrast, and keep context meter arcs clearly legible against both surface and track. Outline media with `--media-ring` because inset shadows disappear beneath images.
- Fade scrolling content across the full width above the thread and below the composer. Keep the status bar and home indicator clear with an opaque safe-area fade. Phone header controls share the band. Drafts without a bar keep floating pills.

## macOS vibrancy

The shell paints a [native wash](../UPSTREAM_WORKAROUNDS.md#native-vibrancy-wash-underlay-during-live-resize) between `NSVisualEffectView` and the web view. Use `data-vibrancy-active="true"` for shell and sidebar materials. It combines native vibrancy with Slate. Outside fullscreen, expose the wash through a transparent shell while the main pane and opaque dialogs retain their fill. Fullscreen, Black and reduced transparency stay opaque. See [the shell signal](../UPSTREAM_WORKAROUNDS.md#reduced-transparency-from-the-native-shell).

## Scrollbars and forced colors

Use `--scrollbar-thumb` on both surfaces. Leave mirror layers transparent. Avoid transitioning scrollbar color in WebKit.

In forced colors restore native choice controls and explicit edges on every high-contrast surface and divider where fills and shadows disappear. Pair Highlight with HighlightText even on inherited indicators, and set `forced-color-adjust: none` with `Highlight` on meter fills. Use Mark and MarkText for search hits. Give the current hit a dashed underline as well as Highlight because system palettes can map both fills to one color.

## Media

- In drafts and sent bubbles, crop media to a wrapping strip of 56px tiles. Center a play mark on a muted video frame. Reveal details on hover or focus. Keep Save outside the bubble.
- Open queued images and locally playable video from small chips. Remote or unplayable video gets a static chip.
- In replies constrain height with `--media-stage-max-h` and scale width proportionally. Keep portrait frames tight. Preserve inline video playback, captions and Save.
- Step through mixed galleries in DOM order. Follow [host boundaries](../ARCHITECTURE.md#hosts-and-data-host-id) for file actions. Pause video on navigation or close. Keep image gestures off native playback and seek controls.
