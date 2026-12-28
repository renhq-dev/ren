# Design System

Design decisions for `ren`'s UI, and the reasons behind them. Read exact token values in `src/styles/tokens.css`, and inspect live specimens at `/?design` on a dev server (no daemon required).

- **Automated guardrails:** `stylelint.config.mjs`, `src/styles/cssInvariants.test.ts`, `src/styles/cssInvariants/designSystem.test.ts`, and `src/test/contracts/designSystem.test.ts` enforce static CSS, JSX, and primitive-catalog contracts, so mechanical checks stay in tests rather than prose. Run `pnpm run audit:design` for a read-only drift report of raw buttons, allowlist sizes, and catalog coverage.

Related: [TERMINOLOGY.md](TERMINOLOGY.md) for UI terms and copy, [ARCHITECTURE.md](ARCHITECTURE.md) for [browser support](ARCHITECTURE.md#browser-support), scrolling, layers, and springs, [UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md) for engine and dependency gaps, and [TESTING.md](TESTING.md) for visual QA.

## Overview

`ren` is a quiet, reading-first dark workspace for AI coding threads across macOS, iPadOS, and iOS. Conversation prose and active work lead; surrounding chrome recedes into a cool-neutral perceptual ladder with restrained chroma, no pure-white ink, and no decorative color.

- **Quiet chrome, clear focus:** passive reading surfaces stay calmer than active input (`Composer`), selected navigation (`--bg-active`), and transient overlays (`Popover`, `QuickSwitcher`). Hierarchy starts with ink, weight, and spacing before borders.
- **Native material honesty:** floating chrome uses calibrated glass (`glassMicro`, `glassPill`, `glassBar`, `glassSmoked`) and macOS vibrancy (`data-vibrancy-active="true"`) on `Slate`; reading surfaces, confirmations, and phone sheets stay opaque. Pure-black `Black` (`data-surface="amoled"`) replaces drop shadows and vibrancy with monotonic lifted fills.
- **Optical precision and stability:** concentric radii, optical alignment, zero layout shift on hover or pending states, instantaneous `:focus-visible` rings, and critically damped springs (`SPRING_CONTROL`) keep desktop and touch controls immediate.

## Decision Order

When two rules or patterns seem to pull in different directions, resolve them in order:

1. **Host isolation, accessibility, and motion safety:** `data-host-id` boundaries, keyboard/focus parity, AA contrast, and `prefers-reduced-motion` / `prefers-reduced-transparency` / `prefers-contrast` overrides always win.
2. **Automated guardrails:** static contracts in `src/styles/cssInvariants.test.ts`, `src/styles/cssInvariants/designSystem.test.ts`, `src/test/contracts/designSystem.test.ts`, and `stylelint.config.mjs`.
3. **Documented system rules:** explicit decisions in this hub, `docs/design/`, and [TERMINOLOGY.md](TERMINOLOGY.md).
4. **Nearest production sibling:** extend the existing primitive in `src/components/ui/` instead of forking styles or inventing one-off variants.
5. **Squint and composition check:** squint at the full view — keep one primary focal action, let ink/weight/spacing establish hierarchy before adding borders, keep outer group gaps visibly larger than inner gaps, guarantee zero layout shift on hover or pending states, and keep conversation reading prose locked to `--column-max-w` (`640px`).

## Do's and Don'ts

### Do

- **Keep attention inside the app:** surface status calmly through `StateGlyph`, `IconBadge`, and `FloatingNotice` without OS notifications, alert sounds, or Dock/app-icon badges.
- **Use tokens and shared primitives:** define named colors, radii, spacing, elevation, and z-index values in `src/styles/tokens.css`, compose `.onGlass` / `.onVibrancy` on translucent surfaces, and extend `src/components/ui/` primitives once a second caller needs a capability.
- **Reserve color for signals and prose links:** keep routine chrome neutral, use `--accent` alone for inline prose links (underlining only on hover — `link-in-text-block` stays disabled by design), and pair color cues with icons, signs, or labels.
- **Keep interactions zero-shift and keyboard-first:** reserve space for pending/footer states, open high-frequency menus immediately (`instantOpen`), route tooltips through `data-tooltip` / `TooltipHost`, and pair every drag or context-menu action with a keyboard and single-pointer path.
- **Keep click targets order-stable:** never reorder rows under pointer or focus; freeze open pickers/menus and use `<Keyed>` ([Stable Click Targets](design/controls-and-dialogs.md#stable-click-targets)).
- **Drill in instead of swapping dialogs:** subviews launched from rows with a trailing `ChevronRight` inside `SettingsDialog` / `SplitDialog` stay inside the container via `DialogTrail` (`useTrailStep` paired with `usePageCloseGuard` for `Escape`) rather than closing and replacing the dialog.
- **Rely on `Dialog` / `ReadingDialog` for modal backdrop continuity:** `<Dialog>` automatically maintains one steady shared base backdrop across dialog replacements while dimming inert lower dialogs on stacked modals (`depth >= 2`); never add per-caller scrim-suppression props or manual backdrop handoff hacks.
- **Design for localization and text expansion:** route UI copy through `src/lib/i18n/`, show language choices in native autonyms alongside localized `System language`, keep flexible widths/wrapping so `en-XA` (~35% expansion), `de`, and `fr` never clip or overflow on desktop or phone, and keep `translate="no"` on technical tokens.

### Don't

- **Don't hide a single list item.** Show it inline or under a static status heading ([Collapsed Lists](design/controls-and-dialogs.md#collapsed-lists)).
- **Don't add light mode, theme pickers, or custom app icons:** `ren` is dark-only with two cool-neutral surfaces (`Slate` and optional `Black` via `data-surface="amoled"`).
- **Don't mutate Git or turn `ren` into an IDE:** Git views stay read-only (no stage, commit, push, discard, or hunk-reject), and the app stays a single-window reading room (no multi-window manager, file editor, or embedded browser).
- **Don't add resting underlines on prose links, glass on glass, or native `title=` tooltips:** keep prose links color-only at rest, keep reading surfaces/confirmations/phone sheets opaque, never stack glass inside glass, and never put `data-tooltip` on a raw `<button disabled>` (use `BaseButton` / `aria-disabled`).
- **Don't shift layout on hover, add single-caller variants, or silence checks with allowlists:** never animate margins/padding/width on `:hover`, meet the `>= 2`-caller bar before adding a new primitive `size`/`tone`/`variant` prop (use local CSS custom properties like `--tabs-h` for single callers), and never add entries to `src/styles/cssInvariants/allowlists.ts` just to quiet a failing invariant.

## Primitives Catalog

Check this index before building a new UI primitive. Shared primitives live in `src/components/ui/` (`FactList` lives in `src/components/settings/SettingsParts.tsx`). Every exported public component in `src/components/ui/` is checked against this catalog by `src/test/contracts/designSystem.test.ts` and `pnpm run audit:design`.

- **Buttons and actions** (`/?design&specimen=variant-and-size`, `/?design&specimen=armedbutton`, `/?design&specimen=copybutton`): `Button`, `BaseButton`, `ArmedButton`, `StopButton`, `CopyButton`, `CopyIcon`, `CopyPathButton`, `FileActionsMenu` (`FileActions`), `GlassPillButton`, `InlineAction`, `InlineExternalLink`, `PaneAction`, `NoticeAction`, `NoticeDismiss`, `EditToggle`, `SectionAction`
- **Overlays, dialogs, and chrome** (`/?design&specimen=live-overlays`, `/?design&specimen=dialogheader`, `/?design&specimen=reading-dialogs`, `/?design&specimen=tooltip`): `FloatingGlass`, `MicroGlass`, `Dialog`, `DialogHeader`, `DialogFooter`, `ReadingDialog`, `ReadingHeader`, `ReadingError`, `ReadingTranscript`, `SplitDialog`, `NameDialogHost` (`NameDialog`), `Popover`, `MenuPopover`, `ContextMenuHost` (`ContextMenu`), `TooltipHost`, `LinkPreview`, `ImageLightbox`, `LazyBoundary`, `SplashScreen`
- **Status, callouts, and editorial states** (`/?design&specimen=status-dots`, `/?design&specimen=callouts-diagnostics`, `/?design&specimen=editorial-cards`, `/?design&specimen=stage`): `Pill`, `AccountTag`, `HostTag` (compact in rails), `HostLabelContext`, `StatusDot`, `LiveDot`, `IconBadge`, `Spinner`, `DelayedSpinner`, `BusyLabel`, `Shimmer`, `DiffCounts`, `Callout`, `DiagnosticBlock`, `ErrorBanner`, `FloatingNotice`, `MessagePane`, `LoadingPane`, `InlineEmpty`, `InlineLoading`, `EditorialSplitCard`, `EditorialCompactCard`, `EditorialStatus`, `EditorialPoints`, `EditorialSteps`, `EditorialList`, `EditorialCommand`
- **Lists, pickers, forms, and content** (`/?design&specimen=settings-rows`, `/?design&specimen=choicerow`, `/?design&specimen=tabs`, `/?design&specimen=markdown`, `/?design&specimen=middle-truncation`): `SettingsList`, `SplitRow`, `FactList`, `ChoiceRow`, `Switch`, `Tabs`, `Select`, `SearchField`, `PickerList`, `PickerOption`, `PickerOptionText`, `ModelPickerBody`, `FolderMenuRows`, `ApiKeyForm`, `SectionHeader`, `CollapseToggle`, `Disclosure`, `DisclosureChevron`, `DragIndicator`, `ReorderControls`, `TitleReveal`, `Kbd`, `ShortcutHint`, `FileChip`, `FileName`, `MiddleTruncate`, `Localized`, `Markdown`, `ReleaseNotesContent`, `ThreadLink`, `ImageFrame`, `ImageErrorTile`, `ImageZoomTrigger`
- **Icons and brand marks** (`/?design&specimen=thread-status`, `/?design&specimen=brand-marks`): `BrandFrame`, `HarnessIcon`, `ModelIcon`, `StateGlyph`, `AlertGlyph`, `FailedGlyph`, `UpdateGlyph`, `SubagentStatusIcon`, `HostGlyph`, `TerminalGlyph`, `LocationKindIcon`, `AttachmentKindIcon`, `PrGlyphIcon`

### Sibling-Primitive Decision Map

| Neighbor set | Choose each when | Misuse trap |
| --- | --- | --- |
| `Callout` vs `FloatingNotice` vs `EditorialCompactCard` | `Callout` for inline contextual warnings (`filled` in confirmation dialogs, `banner` via `ErrorBanner` / `TimelineNotice`); `FloatingNotice` for transient viewport-anchored action failures (`actionFailure`); `EditorialCompactCard` for structured turn failures (`TimelineNotice` `error`, `ErrorBox`) with title, prose, and optional `DiagnosticBlock`. | Never stack multiple `Callout` notes inside one card; never inline `FloatingNotice` inside a form/card; never use `MessagePane` or `InlineEmpty` to hold persistent warnings. |
| `FactList` vs `SettingsList` | `FactList` (in `SettingsParts.tsx`) for read-only label-over-value facts inside `.groupCard`; `SettingsList` for interactive rows, navigation, switches, or cards mixing facts with controls. | Never hand-roll `<dl>`/`<dt>`/`<dd>` in Settings or embed interactive controls inside `FactList`. |
| `ChoiceRow` vs `Select` vs `Tabs` | `ChoiceRow` (`card`) for 2–5 options needing descriptions or nested fields; `Select` for long or dynamic catalogs and single-line form fields; `Tabs` `rail` (`radiogroup`) for 2–4 compact values; `Tabs` `underline` (`tablist`) for view browsing. | Never use `Tabs` `rail` to browse views (except `ModelPickerBody`) and never use `ChoiceRow` for long catalogs. |
| `ContextMenu` vs `Popover` vs `QuickSwitcher` | `ContextMenu` for secondary right-click / `Shift+F10` actions; `Popover` for anchored menus (`instantOpen` on `role="menu"`) or single-purpose info panels (`UsageMenu`, `ContextMeter`); `QuickSwitcher` (`surface="glass"`) for global command and thread jumps. | `ContextMenu` is never the sole entry point for an action; `Popover` never nests, carries `×`, or grows multi-field forms. |

## Color and Signals

Exact token values live in `src/styles/tokens.css`. For surface polarity, `Black` elevation, glass tiers, border rules, vibrancy, and media, see [materials-and-surfaces.md](design/materials-and-surfaces.md) (`/?design&specimen=elevation-materials`, `/?design&specimen=border-rim-grammar`).

- **Perceptual neutral ladder:** neutral surfaces and borders step monotonically in perceptual OKLCH lightness along one cool-neutral hue with restrained chroma so darker or higher steps never drift visibly blue against the canvas. No pure white text and no saturated chrome. Surface names stay plain and material-first (`Slate`, `Black`) — never display-hardware acronyms or poetic theme names (`data-surface="amoled"` remains the stored DOM key).
- **Quiet hairlines vs. interactive control strokes:** keep structural hairlines and card borders quiet (`--border-subtle`, `--border-card`, `--code-card-border`), and route essential interactive affordance strokes (such as unchecked `ChoiceRow` radios and checkboxes) through `--border-control` (`--on-glass-border-control` on `.onGlass` / `.onVibrancy`) so form controls meet `>= 3:1` WCAG non-text contrast without making layout chrome noisy.
- **Matching boot colors:** `#ren-boot-splash`, `public/manifest.webmanifest`, `src-tauri/tauri.conf.json`, `LAUNCH_BG_RGB` (`src-tauri/src/lib.rs`), and `LaunchScreen.storyboard` stay `#000000` on both `Slate` and `Black` to prevent cold-launch color jumps. Runtime `Slate` chrome and macOS vibrancy stay synced to `--bg-shell` / `--bg-canvas` across `index.html`, `src/lib/platform/viewport.ts`, and `SHELL_BG_RGB`. On phones, `bindThemeColor` blends `#161a20` toward `#0b0d10` via `registerSheetThemeColor` (holding `#000000` under `Black`).
- **Neutral first:** routine controls and the resolved `Permissions` picker stay neutral. Each signal has one job, and every semantic hue (`--accent`, `--success`, `--warn`, `--danger`) defines the symmetric slot ladder (`-tint`, `-soft`, `-soft-hover`, `-soft-active`, `-border`):

| Hue | Primary job | Additional state & label tokens |
| --- | --- | --- |
| `--accent` | Primary action, links, selection, checks, live work | `--accent-hover`, `--accent-active` (never `filter: brightness(...)`), `--accent-border-strong`, `--accent-text` |
| `--success` | Copy ticks, confirmed results | Standard symmetric ladder |
| `--warn` | Attention, unresolved permissions | Standard symmetric ladder |
| `--danger` | Stop, destructive primaries, errors | `--danger-hover`, `--danger-active`, `--danger-text` |

- **Tokens only, multi-cue, and zero-shift syntax:** components never carry literal colors (except the syntax palette in `CodeBlock.module.css`) or ad-hoc `color-mix()` expressions; define named tokens in `src/styles/tokens.css`. Diff rows keep `+`/`-` signs (`prefers-contrast: more` switches diffs to blue and amber), and syntax highlighting changes ink only, never weight, style, or background.

## Deep-Dive Guides

Open the guide for the area you are changing:

- [Materials and Surfaces](design/materials-and-surfaces.md): surface polarity, `Black` elevation, elevation and glass tiers, border rules, macOS vibrancy, and media (`/?design&specimen=elevation-materials`, `/?design&specimen=border-rim-grammar`, `/?design&specimen=imagelightbox`).
- [Typography, Layout, and Icons](design/typography-and-layout.md): type scale, weights, `--surface-muted-ink`, color-only prose links, `MiddleTruncate`, `translate="no"`, rhythm, hover-only controls, edge fades, and icon semantics (`/?design&specimen=type-scale`, `/?design&specimen=turn-rhythm`, `/?design&specimen=middle-truncation`).
- [Controls, Dialogs, Status, and Tooltips](design/controls-and-dialogs.md): waiting states, `IconBadge`, confirmation tiers, buttons/pills/keycaps/chips, rows, Settings and `FactList`, `EditorialCard`, dialogs, Stage Back, loading delays, callouts, scroll chaining, and tooltips (`/?design&specimen=variant-and-size`, `/?design&specimen=settings-rows`, `/?design&specimen=dialogheader`, `/?design&specimen=tooltip`).
- [Keyboard and Focus](design/keyboard-and-focus.md): held-Enter safety, focus continuity, ARIA widget roles, modality/IME/Escape order, live announcements, three-tier `--ring` rings, reading regions, and scroll clearance (`/?design&specimen=focus-rings`, `/?design&specimen=live-announcements`).
- [Motion and Haptics](design/motion-and-haptics.md): motion vs. instant surfaces, `instantOpen` menus, springs (`createSpringSlot`, `SPRING_CONTROL`), hover glide, FLIP, press and state-swap feedback, reduced motion/transparency, and iPhone `haptic()` (`/?design&specimen=motion`).
- [Platform & WebKit Visual Traps](design/webkit-traps.md): browser floor baseline vs. Safari 17.0 gates, and un-tested WebKit, Safari, Chrome, macOS, and iOS traps.
- [Terms and Copy](TERMINOLOGY.md): canonical UI vocabulary, verb pairs, punctuation, pickers, and empty states.
