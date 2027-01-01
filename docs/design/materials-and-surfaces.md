# Materials and Surfaces

Surface polarity, elevation, translucent glass tiers, border grammar, macOS vibrancy, and media framing. See [DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md#color-and-signals) for the neutral ladder, boot-color synchronization, and semantic signal hues.

## Surface Polarity and Black Elevation

- Keep grouped cards lighter than split-dialog panes and opaque sheets. Recessed wells (`--bg-surface`) must stay distinct from soft and raised cards. Keep past messages grounded on `--bg-user-bubble` so they don't compete with selected rows.
- On pure black, shadows disappear and strong borders create wireframes. Keep shell, canvas and media black. Lift the dialog canvas above the rail through fill alone. Exclude Black from vibrancy remaps and dividers. Let higher contrast strengthen glass rims on either surface.
- Apply `#ren-visual-theme` tokens at presentation time so saved visuals inherit the current surface.

## Glass, Elevation, and Vibrancy

Specimens: `/?design&specimen=elevation-materials`, `/?design&specimen=border-rim-grammar`, `/?design&specimen=dialog-edges`.

- Light comes from above. Use elevation tokens and reserve top glints for raised and floating surfaces. Code wells use a darker fill, recessed shadow and quiet border.
- Judge the composited result. Floating overlays sit above the composer, with the queue quieter beneath it. A split dialog's rail sits darker than its content pane. Keep reading surfaces, confirmations, prompt cards and phone sheets opaque. Reserve glass dialogs for the quick switcher.
- Use one glass layer per surface. Choose by role.
  - `glassMicro`: tooltips and link previews.
  - `glassPill` for compact floating controls, top chrome and the media viewer. Use `.onGlass` with `glassSheen`, matching hover and active tints even under reduced transparency. Interactive ink rises from `--on-glass-text-pill` to primary.
  - `glassBar`: the composer.
  - `glassSmoked`: menus, popovers, notices, the queue, search, and the `SplitDialog` rail.
- Give each seam one owner. Prefer solid neutral strokes on opaque surfaces. Reserve alpha rims for variable backgrounds such as glass and media. Separate nested cards with tonal fill to avoid doubled edges.
- Use subtle hairlines for structure and recessed surfaces, default borders for controls and icon wells, stronger strokes on interaction and `--border-control` for essential unchecked controls. Dashed drop zones turn accent when active.
- Keep the smoked rim and bevel over opaque `--window-edge` on every dialog and sheet. Desktop and iPad dialogs also get a pointer glint. Check higher contrast with transparency both on and off.
- Media needs translucent outlines or overlay rings because inset shadows disappear under images. See [focus rings](keyboard-and-focus.md#focus-rings) for keyboard edges.
- **Callers never paint the dialog shell.** They pick a body with `tone` and a size with `--dialog-w`, `--dialog-h`, and `--sheet-h`. `--dialog-w` applies only to centered dialogs, because sheets always span the phone.
- **On glass or vibrancy,** compose `.onGlass` or `.onVibrancy` for fills and inks. Don't paint opaque fills there.
- **Stage header and bottom fade:** every thread uses a full-width masked progressive blur and opaque safe-area canvas fade (`--glass-header-blur`, `--edge-fade-top-mask`, and `--edge-fade-top-bg`) with no hard middle-only hairline, mirrored below the composer (`--edge-fade-bottom-mask` and `--edge-fade-bottom-bg`) so scrolled content dissolves smoothly at both edges without smudging the status bar or home indicator; phone headers un-frost their corner capsules directly onto that band and stack the title over a quiet centered subtitle, while bar-less drafts keep floating corner pills.
- **macOS vibrancy:** the macOS shell paints the translucent `--bg-shell` wash natively between `NSVisualEffectView` and the web view when vibrancy is enabled outside fullscreen. The web view exposes it through a transparent `.shell` only on windowed `Slate` (`data-vibrancy-active="true"`). Everything between `.shell` and the window stays transparent, while `.main` and opaque dialogs keep their own fill. Fullscreen, reduced transparency, and `Black` (`data-surface="amoled"`) stay opaque.

## Scrollbars and Forced Colors

- Use `--scrollbar-thumb` for visible scrollers, including on Black. Keep mirror layers transparent. Never transition `scrollbar-color` in WebKit. Forced colors resets it automatically.
- In forced colors, use system colors. Restore native choice controls and hide custom checks. Give frames, pills, links and dividers explicit edges when shadows and background fills disappear.
- Keep indicators and active rows visible against system fills. Where `forced-color-adjust: none` is necessary, pair Highlight with HighlightText, including inherited indicator ink, and preserve a contrasting focus outline.
- Pair Mark/MarkText for search matches with Highlight/HighlightText and a dashed underline on the current match. Some palettes map both fills to the same color.

## Media

Specimens: `/?design&specimen=mediaviewer`, `/?design&specimen=mediaviewer-linked-file`.

- Crop drafts and user-bubble media into one wrapping strip of 56px tiles with concentric corners. Use a centered play mark over a muted video frame. Keep controls, filenames and Save out of the bubble. Reveal file details on hover or focus.
- Open queued images and locally playable video from small file chips. Use a static video chip when remote or unplayable.
- In assistant prose cap media at `--media-stage-max-h` and shrink width proportionally. Keep portrait frames tight, without distortion or pillarboxes. Videos retain inline playback, captions and Save.
- `MediaViewer` steps through mixed galleries in DOM order. Respect [host isolation](../ARCHITECTURE.md#hosts-and-data-host-id) for paths and file actions. Pause video on navigation or close and disable image gestures over native playback and seek controls.
