# Design system

Let the conversation and active work lead. A busy workspace should still have one clear primary action. Try ink, weight and proximity before adding a border or another color.

## Decision order

1. Protect [host isolation](ARCHITECTURE.md#hosts-and-data-host-id), keyboard access, AA contrast and preferences for motion, transparency and contrast.
2. Look at the nearest production sibling and the [UI primitives](../src/components/ui/). Extend a primitive when a second caller needs the capability. Keep one-off sizing local.
3. Compare the composition at full width and on a phone. Group related controls more tightly than adjacent groups. Watch [click targets](design/controls-and-dialogs.md#stable-click-targets) while live data changes.
4. Check [localized copy](TERMINOLOGY.md) with `en-XA`, German and French. Keep language names in their own language alongside localized System language.

Keep status inside the app. Avoid OS notifications, sounds and Dock badges. Keep Git read-only and the app single-window. File editing, an embedded browser, a window manager, light mode and custom app icons are out of scope.

## Choosing a primitive

Inspect live examples at `/?design` on a dev server without a daemon.

- Use `Callout` for contextual warnings, `FloatingNotice` for failures outside the active view and `EditorialCompactCard` for turn failures with diagnostics. Keep one note per card.
- In [Settings](../src/components/settings/SettingsParts.tsx), use `FactList` for read-only facts and `SettingsList` when rows include navigation or controls.
- Use `ChoiceRow` for a few options with descriptions or nested fields, `Select` for long or dynamic lists and a `Tabs` rail for two to four compact values. Underlines signal view navigation. The model picker uses a rail for browsing.
- Use a popover for one level of anchored choices or information. Keep forms and drill-ins in dialogs. Reserve the quick switcher for global commands and jumps.

## Color and signals

Use [neutral tokens](../src/styles/tokens.css) for routine actions and resolved permissions. Reserve accent for primary actions, links, selection and live work, success for confirmed results, warning for attention and unresolved permissions, and danger for stopping, destruction and errors.

Pair color with a mark or label. Preserve diff signs when higher contrast changes red and green to amber and blue. Syntax highlighting should change ink alone so tokens never move.

Keep the cold launch black on both surfaces to prevent flashes. Match runtime Slate chrome to `--bg-shell` on wide screens and `--bg-canvas` on phones. Sync [initial paint](../index.html), [themeColor.ts](../src/lib/platform/themeColor.ts) and native `SHELL_BG_RGB`. Sheet transitions blend the phone color on Slate and hold black on Black. The [bridge contract](../src/test/contracts/nativeBridge.test.ts) checks the web and native launch assets.

## Design guides

- [Materials and surfaces](design/materials-and-surfaces.md) covers elevation, vibrancy, forced colors and media.
- [Typography and layout](design/typography-and-layout.md) covers reading rhythm, spacing, truncation and icon meanings.
- [Controls and dialogs](design/controls-and-dialogs.md) covers feedback, confirmations, Settings and navigation.
- [Keyboard and focus](design/keyboard-and-focus.md) covers held keys, focus ownership, IME and scroll clearance.
- [Motion and haptics](design/motion-and-haptics.md) covers timing, interruption and iPhone feedback.
- [WebKit traps](design/webkit-traps.md) covers platform behavior beyond [automated QA](TESTING.md).
