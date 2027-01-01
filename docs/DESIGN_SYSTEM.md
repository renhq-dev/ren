# Design System

Conversation and active work lead. Keep the surrounding chrome quiet so people can scan a busy workspace without losing their place. Use ink, weight and spacing to make one primary action clear before adding a border or color.

## Decision Order

1. Protect [host boundaries](ARCHITECTURE.md#hosts-and-data-host-id), keyboard access, AA contrast and user preferences for motion, transparency and contrast.
2. Check the relevant guide below and the nearest production sibling. Extend a shared primitive when a second caller needs the same capability. Use local CSS custom properties for one-off sizing. Fix invariant failures at the source.
3. Inspect the composition at full width and on a phone. Group related controls more tightly than adjacent groups. Keep hover, focus, loading and pending feedback free of layout shifts. Check [stable click targets](design/controls-and-dialogs.md#stable-click-targets) during live updates.
4. Exercise [localized copy](TERMINOLOGY.md) through `src/lib/i18n/`. Test expansion with `en-XA`, German and French. Keep language names in their own language alongside localized `System language`. Protect technical values with `translate="no"`.

Keep status inside the app. Avoid OS notifications, sounds and Dock badges. Keep Git views read-only and the app single-window. File editing, an embedded browser, a window manager, light mode and custom app icons are out of scope.

## Primitives Catalog

Keep domain-free primitives in `src/components/ui/`. Put domain widgets in their owning feature, moving them to `src/components/shared/` when multiple features use them. Global overlay hosts live in `src/components/shell/`.

Look up `uiPrimitives` in [FEATURE_MAP.json](FEATURE_MAP.json) for exported components and their source files, including internal helpers. Run `pnpm run feature-map` after changing exports. Verification checks catalog drift, raw buttons and CSS exceptions. Inspect live examples at `/?design` on a dev server without a daemon.

### Choosing a primitive

- **Feedback.** Use `Callout` for contextual warnings (filled in confirmations, banner for a strip). Use `FloatingNotice` for transient failures outside the current view and `EditorialCompactCard` for turn failures with a title, explanation and optional diagnostics. Keep one note per card.
- **Settings.** For read-only facts use `FactList` in `src/components/settings/SettingsParts.tsx`. Use `SettingsList` for navigation or anything mixing facts and controls.
- **Selection.** Use a `ChoiceRow` card for a few options needing descriptions or nested fields, `Select` for a long or dynamic list and `Tabs` rail for 2–4 compact values. Underlined tabs browse views. Only `ModelPickerBody` uses a rail for browsing.
- **Overlays.** A `ContextMenu` supplements a visible action or keyboard path. Use `Popover` for anchored menus or single-purpose information. Keep forms and drill-ins inside dialogs. Reserve `QuickSwitcher` for global commands and jumps.

## Color and Signals

Read exact values in [tokens.css](../src/styles/tokens.css). Keep neutral surfaces and borders monotonic in OKLCH lightness with low chroma and a consistent cool hue. Avoid pure-white ink. The two dark surfaces are Slate and Black (`data-surface="amoled"`).

- Use neutral ink for routine actions and resolved permissions. Reserve `--accent` for primary actions, links, selection and live work, `--success` for confirmed results, `--warn` for attention and unresolved permissions, and `--danger` for stopping, destructive actions and errors.
- Choose a named tint, soft fill or border from the same hue family. Keep structural hairlines quiet. Essential control strokes need 3:1 contrast even on glass.
- Pair state color with a mark, label or sign. Keep diff signs when higher contrast changes red and green to amber and blue. Syntax highlighting changes ink alone so tokens never move.
- Prevent cold-launch flashes by keeping `#ren-boot-splash`, `public/manifest.webmanifest`, `src-tauri/tauri.conf.json`, `LAUNCH_BG_RGB` and `LaunchScreen.storyboard` black on both surfaces. Match runtime Slate chrome and vibrancy to `--bg-shell` and `--bg-canvas` across `index.html`, `src/lib/platform/viewport.ts` and `SHELL_BG_RGB`. Phone sheet transitions blend the theme color on Slate and hold black on Black.

## Deep-Dive Guides

- [Materials and surfaces](design/materials-and-surfaces.md) covers elevation, glass, vibrancy, forced colors and media.
- [Typography, layout and icons](design/typography-and-layout.md) covers reading rhythm, ink, truncation, hover and edge fades.
- [Controls and dialogs](design/controls-and-dialogs.md) covers status, confirmations, Settings, sheets, navigation and tooltips.
- [Keyboard and focus](design/keyboard-and-focus.md) covers held keys, focus ownership, ARIA, IME and scroll clearance.
- [Motion and haptics](design/motion-and-haptics.md) covers instant actions, springs, reduced motion and iPhone feedback.
- [WebKit traps](design/webkit-traps.md) covers platform checks beyond [automated QA](TESTING.md). Record external fixes in [upstream workarounds](UPSTREAM_WORKAROUNDS.md).
