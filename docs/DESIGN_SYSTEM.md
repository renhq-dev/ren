# Design System

Design decisions for `ren`'s UI, and the reasons behind them. Read exact values in `src/styles/tokens.css`, and see every component at `/?design` on a dev server, which needs no daemon.

- **Automated guardrails:** `.stylelintrc.json`, `src/styles/cssInvariants.test.ts`, `src/styles/cssInvariants/designSystem.test.ts`, and `src/test/contracts/designSystem.test.ts` enforce the static CSS and JSX design-system invariants (including cross-file static class-map resolution on `<Dialog>` and checked-in drift ceilings), so rules they check live there instead of being repeated here. Run `pnpm run audit:design` (with optional `--baseline <file> --fail-on-regression`) for a read-only drift report of variant callers, raw buttons, non-token `color-mix()`, and allowlist sizes.

Related: [TERMINOLOGY.md](TERMINOLOGY.md) for terms and copy, [ARCHITECTURE.md](ARCHITECTURE.md) for how scrolling, layers, and springs work, [UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md) for WebKit gaps, and [TESTING.md](TESTING.md) for visual QA.

## Decision Order

When two rules or patterns seem to pull in different directions, resolve them in order:

1. **Host isolation, accessibility, and motion safety:** `data-host-id` boundaries, keyboard/focus parity, AA contrast, and `prefers-reduced-motion` / `prefers-reduced-transparency` / `prefers-contrast` overrides always win.
2. **Automated guardrails:** static contracts in `src/styles/cssInvariants.test.ts`, `src/styles/cssInvariants/designSystem.test.ts`, `src/test/contracts/designSystem.test.ts`, and `.stylelintrc.json`.
3. **Documented system rules:** explicit decisions in this guide and [TERMINOLOGY.md](TERMINOLOGY.md).
4. **Nearest production sibling:** extend the existing primitive in `src/components/ui/` instead of forking styles or inventing one-off variants.
5. **Squint and composition check:** squint at the full view — keep one primary focal action, let ink/weight/spacing establish hierarchy before adding borders, keep outer group gaps visibly larger than inner gaps, guarantee zero layout shift on hover or pending states, and keep conversation reading prose locked to `--column-max-w` (`640px`).

## Intentional Non-Goals

- **No notifications or app badges:** attention stays inside the app on purpose. Don't add OS notifications, alert sounds, or Dock and app-icon badges.
- **Dark only:** `ren` offers two cool neutral dark surfaces — default `Slate` and optional pure-black `Black` (`data-surface="amoled"`) in Settings. Don't add light mode, theme pickers, or custom app icons.
- **Read-only Git:** Git views inspect status and diffs without mutating the repo. Don't add stage, commit, push, discard, or hunk-reject actions.
- **Single-window reading room:** keep the app focused on conversations instead of turning it into an IDE. Don't add multi-window management, a file editor, or an embedded browser.

## Color and Signals

- **One cool neutral hue:** all neutral surfaces and borders share it. No pure white text and no saturated chrome.
- **Matching boot colors:** `--bg-shell` and `--bg-canvas` have the same values in `index.html`, `public/manifest.webmanifest`, `src/lib/platform/viewport.ts`, `src-tauri/tauri.conf.json`, `SHELL_BG_RGB` and `chrome_bg_rgb` in `src-tauri/src/lib.rs`, and `LaunchScreen.storyboard`. If one differs, the app flashes at launch. On phones, `bindThemeColor` blends `#151a20` toward `#0b0d10` across phone sheet open and drag progress via `registerSheetThemeColor` so Safari chrome matches the 50% sheet scrim without scaling `#root`. Under `Black`, `index.html` and `bindThemeColor` hold `#000000` before paint and across phone sheets, `--bg-dialog-canvas` lifts dialog reading panes above the `#000` app, `--bg-user-bubble`, `--glass-queue-bg`, `--code-card-border`, and `--border-control` separate content from interactive chrome, macOS `.onVibrancy` and pane dividers stay opaque, and `#ren-visual-theme` variables adapt client-side for both static and interactive visuals.
- **Neutral first:** routine controls and the resolved `Permissions` picker stay neutral. Each signal has one job, and every semantic hue (`--accent`, `--success`, `--warn`, `--danger`) defines the symmetric slot ladder (`-soft`, `-soft-hover`, `-soft-active`, `-border`, `-tint`):

| Hue | Primary job | Solid states | Soft / tint fills | Edge & label |
| --- | --- | --- | --- | --- |
| `--accent` | Primary action, links, selection, checks, live work | `--accent`, `--accent-hover`, `--accent-active` (never `filter: brightness(...)`) | `--accent-tint`, `--accent-soft`, `--accent-soft-hover`, `--accent-soft-active` | `--accent-border`, `--accent-border-strong`, `--accent-text` |
| `--success` | Copy ticks, working dots, confirmed results | `--success` | `--success-tint`, `--success-soft`, `--success-soft-hover`, `--success-soft-active` | `--success-border` |
| `--warn` | Attention, unresolved permissions, trimmed context | `--warn` | `--warn-tint`, `--warn-soft`, `--warn-soft-hover`, `--warn-soft-active` | `--warn-border` |
| `--danger` | Stop, destructive primaries, errors | `--danger`, `--danger-hover`, `--danger-active` | `--danger-tint`, `--danger-soft`, `--danger-soft-hover`, `--danger-soft-active` | `--danger-border`, `--danger-text` |

- **Tokens only:** components never carry literal colors (except the syntax palette in `CodeBlock.module.css`) or ad-hoc `color-mix()` expressions. Define named surface or tint tokens in `src/styles/tokens.css` instead of mixing colors inside component CSS modules.
- **Color is never the only cue:** diff rows keep their `+` and `-` signs, and `prefers-contrast: more` switches diffs to blue and amber.
- **Syntax highlighting** changes ink only, never weight, style, or background, so it can't shift the layout.

## Status and Waiting

- **`LiveDot`, `Spinner`, or `StatusDot`:** `LiveDot` (6.5px animated) shows work that goes on by itself, such as a thread, subagent, or schedule. `Spinner` shows a short wait for something the user asked for. Never show both for one state, and stop the spinner once the wait is on the user. Static status indicators use `StatusDot` (6px) across `neutral`, `accent`, `success`, `warn`, and `danger`, with optional `pulse` for recording in `DictationBar`; don't hand-roll circular `.dot` elements (except `HostGlyph`'s cutout overlay and drag-reorder end-caps).
- **Labels:** pass `label` to either one only when nothing around it names the state.
- **Thread states:** both sidebars take ink from `THREAD_STATUS_INK`, and `StateGlyph` draws the mark. Every badge shares one anchor, so a state change never moves it.
- **Hosts** get a badge only when one needs attention.
- **Reversible preferences** apply at once, and roll back with a notice on failure.
- **Round trips** show `pending` on the pressed `Button`, or `BusyLabel` on other controls. Disabling alone isn't enough feedback. Disable only the siblings that conflict.
- **Dialogs that own a write** can't be closed until it ends (`canDismiss` and `closeDisabled`). Menus stay dismissible, and a failure after they close goes to `reportActionFailure`. `actionFailure` queues concurrent failures in FIFO order (deduplicating identical messages) without auto-dismiss timers, and dismissible non-inline `FloatingNotice` pills support upward swipe-to-dismiss via `bindFloatingNoticeDrag` with downward rubber-band resistance.

## Typography

- **Three sizes:** `--text-title`, `--text-base` for prose, and `--text-sm` for chrome. The exceptions are wordmarks, inputs, Markdown headings, inline prose tokens, and `xs` `Pill` tags (such as `AccountTag` and `ApiKeyTag`). Multi-line `13px` descriptions in `EditorialCard`, `SettingsParts` `.lead`, `MessagePane` `.detail`, and `Callout` relax leading to `--text-sm-prose-leading` (`1.55`) while single-line chrome rows keep `--text-sm-leading` (`1.45`).
- **Timeline chrome uses `--text-sm`.** Step headers, standalone and expanded step rows, live turn status, turn metadata, chapter rules, thread message cards, and inline `Callout` notice banners step back to `--text-sm` so primary conversation prose stays prominent at `--text-base`.
- **Three weights:** `600` for titles, headings, and strong text; `500` for buttons, tabs, active rows, `FactList` values, and small titles; `400` for the rest. No `600` on buttons or small chrome.
- **Four inks:** primary, secondary, muted, and placeholder. Keep `--text-muted` quiet on `--bg-canvas` and read `--surface-muted-ink` for contextual muted copy: containers remap it to `--text-muted-raised` on raised, group-card, and hover fills, and `--text-secondary` on control and active fills, so nested labels stay at 4.5:1 automatically. Don't put `opacity` on muted or placeholder text.
- **Tracking and numerals:** `--text-sm` always comes with `--text-sm-tracking`. Monospace has no tracking. Times, counts, metrics, and Markdown tables use tabular numerals.
- **Markdown tables:** preserve `marked`'s `align="right"` and `align="center"` cell attributes over the default left alignment, keep `th` at weight `500` with `vertical-align: bottom`, align `td` to `baseline`, and keep table width within `--column-max-w`.
- **Prose links** are marked by `--accent` alone and underline only on hover. The axe rule `link-in-text-block` is off for this reason.
- **Thread links:** inline ones show a single `@`. Structured navigation shows the plain title.
- **Truncation:** shorten the value before the title, and put the full value in the tooltip. Breadcrumbs keep the current page whole. Paths, branches, and long filenames use `MiddleTruncate`, which preserves both leading context and trailing leaf with a single `…` (never `...`), keeps full original text selectable, copyable, and exposed to assistive technology and overflow tooltips (`data-tooltip-overflow="true"`), locks width on hover so the truncation point never jitters, and applies `translate="no"` automatically.
- **Technical tokens and missing values:** apply `translate="no"` to raw paths, branches, filenames, code blocks, keycaps, diagnostic text, and model/harness names rendered in UI chrome so browser auto-translate never corrupts them. Use `—` for unknown or empty tabular values (while optional `FactList` rows still omit absent fields).
- **Wrapping:** `pretty` for UI prose and `balance` for headings. Message Markdown keeps the default, so its lines don't reflow when a turn ends.

## Spacing and Layout

- **Spacing ladder:** gaps use a ladder token or the 4px grid.
- **Turn rhythm:** what belongs to a block sits closest to it, adjacent work rows (`StepsGroup` and `TurnStatusRow`) sit tightest at `--space-1`, blocks in a turn sit further apart, and a user message opens the largest gap. The live status below an assistant reply later becomes the footer, so its gap and `--turn-footer-h` height must match or the turn jumps.
- **Markdown rhythm:** segments and blocks space themselves with margins that collapse, so a gap is the same on both sides of a segment boundary. A gap may depend on what comes before it, never on what comes after, or streaming text jumps. Numbered lists always reserve two digits for the same reason, and an item past 99 indents only itself.
- **Separation:** try proximity, then whitespace, then a hairline. No vertical `|` between inline controls. Only `.groupCard` puts lines between rows. A list under a line gets padding on every side, so highlights don't touch it.
- **Corners:** an outer radius is the inner radius plus the padding. Text buttons have rounded corners up to `md`; `lg`, phone, and glass ones are capsules. Icon buttons are circles. Use `corner-shape` only on containers that aren't pills.
- **Alignment:** borderless controls align by their ink, and bordered ones by their edge. The floating composer hangs outside the column so its controls line up with the content.
- **Icon with text:** use a two-column grid with the icon on the first line (`firstLineIcon`), not margins, for prose, callouts, wrapping inline status lines, and expandable rows whose body opens below. Settings rows — including multi-line `.groupCard` headers and `SplitRow` rows — vertically center their leading icon in the shared `18px` slot regardless of line count.
- **Focal states on the open canvas:** heavy compositions (the new-thread canvas, server setup, and empty sidebars) sit slightly above the middle (`--optical-center-top`). The boot splash wordmark sits at the full screen's optical center (`47/53`, matching `--optical-center-top`). Loading and message states center exactly in the open band between the top and bottom chrome, so a spinner never jumps when its message replaces it.
- **Touch sizes** follow width alone: below 768px, targets are 44px and Settings rows 56px. Use capability queries only for input text size, hover, and the standalone safe area.
- **Hover-only controls** belong strictly to secondary controls on clickable navigation and picker rows (`ThreadList`, `TerminalDialog`, `NewThreadLocationBar`), never to copy buttons, static info rows, or over live status and tooltips. They appear through `color`, never `opacity: 0`, which makes iOS treat the first tap as a hover. On hover-capable layouts they reserve `0px` at rest as `position: absolute` right-rail overlays aligned optically on `--pad-row-x` (`right: calc(var(--pad-row-x) - 7px)` for 26px borderless icon circles) with `color: transparent` and `pointer-events: none`; on row `:hover`, `:focus-within`, or active feedback they reveal with `pointer-events: auto` while trailing badges or checks crossfade out (`opacity: 0`) and long text fades under a right-edge `mask-image` with zero horizontal shift. Touch layouts keep those actions visible in-flow.
- **No layout shift:** reserve the space of anything that appears later, such as the turn footer or a button's label while it is pending, and never change margins, padding, or widths on `:hover`.
- **Edge fades:** bounded scrollers use `attachScrollFade`, and inline step lists and framed timelines (Peek and the subagent dialog) use `attachEdgeFade`, whose painted overlays need no mask on the scroller. Clip the frame, or the fade's 1px overbleed covers the hairline next to it.
- **Stacking:** use the `--z-*` ladders. `#root` and portals in `body` have separate ones.

## Glass, Elevation, and Vibrancy

- **Elevation:** five tiers, each with its own shadow token. Components don't write their own elevation shadows.
- **Glass is for floating chrome:** transient controls, dense overlays, and the `SplitDialog` rail. Reading surfaces, confirmations, phone sheets, `PromptCard`, and nested controls stay opaque. Never stack glass on glass.
- **Dialog surfaces** follow the job: `split` for multi-pane tools (Settings, Git, Terminals), `glass` only for the quick switcher, and `opaque` for reading and confirming. Every phone sheet is opaque.
- **Four glass tiers:**
  - `glassMicro`: tooltips and link previews.
  - `glassPill`: top chrome pills, a notice seated in the phone top bar, the jump button, the queue stack toggle, and the lightbox. It separates from the canvas through its lifted fill while sharing `glassBar`'s quiet rim and bevel. Every `glassPill` composes `.onGlass`, wires `glassSheen`, calibrates `--glass-hover`/`--glass-active` to match `--glass-tint-hover`/`--glass-tint-active` over `--glass-pill-bg` (including under reduced transparency), uses `--on-glass-text-pill` at rest rising to `--text-primary` on hover/active/expanded for interactive pills, and uses `--glass-danger-bg` + `--glass-danger-border` for danger pills.
  - `glassBar`: the composer.
  - `glassSmoked`: menus, popovers, notices, the queue, search, and the `SplitDialog` rail.
- **Border-once rule:** use solid opaque neutral borders (`--border-subtle`, `--border-default`, `--border-strong`) on opaque surfaces by default, and reserve translucent alpha borders/rims (`--glass-rim-*`, `--on-glass-border-*`, `--media-ring`, `--*-border`) strictly for varying glass, vibrancy, shadows, or media. Never overlap two alpha seams directly on top of each other: separate nested containers with tonal fill or give ownership of the hairline to a single layer (for example, lists nested inside a `ChoiceRow` card drop their inner border and shadow).
- **Edges:** four border rules cover every surface:
  1. **Flat hairlines and recessed containers** use `--border-subtle` (and `--border-card` / `--border-divider` on `.groupCard`, which stays quiet at default contrast). `prefers-contrast: more` steps the neutral border ladder up globally. Sidebar dividers carry the only non-glass glint.
  2. **Controls, seated/code cards, and icon wells** use `--border-default`, rising to `--border-strong` on hover/active; neutral icon wells (`EditorialCard`, `MessagePane`) pair `--icon-well-bg` (falling back to `--bg-control`) with `--border-default`. Resting dashed dropzones share `1px dashed var(--border-strong)` and active drop targets switch to `--accent`.
  3. **Machined glass and dialog rims** give floating glass an even rim (`--glass-rim-*` + `--glass-bevel`), and every dialog and phone sheet shares the smoked rim and bevel over opaque `--window-edge` with a pointer glint on desktop and iPad dialogs. `prefers-contrast: more` steps `--glass-rim-micro`, `--glass-rim-pill`, `--glass-rim-smoked`, and `--on-glass-border-*` up to crisp high-contrast edges even while transparency remains on, while preserving opaque resets when reduced transparency is also enabled.
  4. **Media, semantic, and focus edges** give media translucent `outline` or `::after` rings (`--media-ring`, `--media-ring-hover`) because inset shadows don't show over an image, use `--accent-border`, `--accent-border-strong`, `--warn-border`, and `--danger-border` for semantic borders, and follow the three-tier `--ring` focus grammar in [Keyboard and Focus](#keyboard-and-focus) (`2px solid var(--ring)` for controls/rows/regions, unified inner stroke on text inputs and compound search shells while the floating glass `Composer` keeps its quiet `--glass-border-focus` / `--glass-bevel-bar-focus` focus treatment, and `1.5px solid var(--ring)` strictly for inline prose links).
- **Callers never paint the dialog shell.** They pick a body with `tone` and a size with `--dialog-w`, `--dialog-h`, and `--sheet-h`. `--dialog-w` applies only to centered dialogs, because sheets always span the phone.
- **On glass or vibrancy,** compose `.onGlass` or `.onVibrancy` for fills and inks. Don't paint opaque fills there.
- **Composer and top fades:** the bottom and the desktop top are plain canvas gradients, invisible over the bare canvas, and the phone top is a progressive blur.
- **macOS vibrancy:** the macOS shell paints the translucent `--bg-shell` wash natively between `NSVisualEffectView` and the web view when `data-vibrancy="true"` is set outside fullscreen, and `.shell` stays transparent. Everything between `.shell` and the window stays transparent, while `.main` and opaque dialogs keep their own fill. Fullscreen and reduced transparency go back to opaque.

## Confirmations

Use the lowest tier that fits:

- **Immediate:** reversible or urgent actions.
- **Arm in place** (`createArmConfirm` + `ArmedButton`): the button changes to `Confirm <verb>`, drops its tooltip, announces the armed label through `useArmAnnouncement`, and resets after a moment. `ArmedButton` stays soft-tinted (`--danger-soft` / `variant="danger"`) for both text buttons in Settings (`ghost` → `danger`) and compact icon-to-label morphs (shared with `StopButton`), keeping tap-to-arm rather than hold-to-delete and latching repeated `Enter` keys (`blockRepeatedEnter` / `ignoreHeldKey`) so one held press cannot both arm and confirm. Stopping a thread and discarding a dictation skip this step.
- **Inline strip** in `DialogFooter`: a dialog with unsaved edits. It fades in without changing the height, uses a solid destructive primary (`variant="primary"` + `tone="danger"`, `--danger` fill with `--danger-hover` / `--danger-active` and `--text-on-accent` ink) for its confirm action, and Escape keeps editing.
- **Dialog:** `RewindDialog`, and archiving or removing something with warnings through `ArchiveWarningDialog`. Both are opaque, share one width and one danger callout (`--danger-soft` with primary text and a `--danger` icon), and use the solid destructive primary (`variant="primary"` + `tone="danger"`, `>= 4.5:1` AA contrast across rest, hover, and active) for their destructive confirmation button so destructive primaries never sit weaker than neutral accent primaries.

## Icons

Strokes are `1.85` at 13–16px and on 18px empty and error states, `2` at 12px and below, on other 17–18px icons, and on checkmarks, and `1.75` on 20px pane toggles. The default size is 14px.

Each icon has one meaning:

- **Git and places:** `FolderTree` worktree, `FolderGit2` main checkout, `Folder` directory or sidebar folder, `GitBranch` branch, `GitCommitHorizontal` commits, `GitCompareArrows` Git changes, `CloudUpload` unpushed commit, `git-pull-request*` and `git-merge` pull request states, `Server` host.
- **Threads and tools:** `ArrowUp` sends a message, `Split` forked thread, `Workflow` subagent, `BellOff` subagent that sends no updates, `Clock` waiting step or background wait, `Eye` pull request watch, `Play` interactive visual, `ScrollText` draft instructions, `Puzzle` skills.
- **Accounts and settings:** `SquareCode` harnesses, `KeyRound` API key state, `CircleUser` a plan the user signs in with, `Lock` HTTPS, `TimerReset` usage reset, `Gauge` empty usage trigger, `ArrowRightLeft` staged harness switch, `SlidersHorizontal` options, viewport steps, or empty profiles, `MonitorSmartphone` remote access.
- **State:** `CircleExclamationPoint` failed step, `TriangleExclamationPoint` warning. Every stop is a filled `Square`, because an outline looks like a checkbox.
- **Dismiss:** `X` closes, dismisses, removes, or cancels a switch. Filled `CircleX` only clears a `SearchField`.
- **Moving around:** trailing `ChevronRight` opens a page in the same container, `ArrowUpRight` jumps elsewhere in the app, `ExternalLink` leaves `ren`, `Maximize2` opens a bigger view, leading `ChevronLeft` goes back, and `ArrowRightToLine` accepts a prediction on touch.
- **Chevrons:** a rotating `ChevronDown` opens a picker, fixed `ChevronUp` and `ChevronDown` step or reorder, and `GripVertical` drags to reorder.

A step shows an icon or a dot, never both. New brand logos go through `BrandFrame`. `ReasoningIcon` is the only hand-drawn gauge.

The position of a `DisclosureChevron` carries meaning: after the text for rows and list toggles, at the right edge pointing down for cards, and before the text for logs that people scan. Top-level timeline step headers, standalone step rows, interactive `StatusRow` controls, and collapsed sidebar sections always show it at rest because nothing else on the row marks that details can open. Quiet inner rows (such as expanded steps) show it only on hover or focus. Touch layouts always show it.

## Primitives Catalog

Check this index before building a new UI primitive (shared primitives live in `src/components/ui/`, with `FactList` in `src/components/settings/SettingsParts.tsx`):

- **Buttons and actions:** `Button`, `BaseButton`, `ArmedButton`, `StopButton`, `CopyButton`, `CopyIcon`, `GlassPillButton`
- **Glass and overlays:** `FloatingGlass`, `MicroGlass`, `Dialog`, `ReadingDialog`, `SplitDialog`, `Popover`, `ContextMenu`
- **Status, badges, and callouts:** `Pill`, `AccountTag`, `StatusDot`, `LiveDot`, `Spinner`, `Shimmer`, `DiffCounts`, `Callout`, `DiagnosticBlock`, `ErrorBanner`, `FloatingNotice`, `MessagePane`, `LoadingPane`, `InlineEmpty`, `InlineLoading`
- **Lists, forms, and chrome:** `SettingsList`, `SplitRow`, `FactList`, `ChoiceRow`, `Switch`, `Tabs`, `Select`, `SearchField`, `SectionHeader`, `CollapseToggle`, `DisclosureChevron`, `DragIndicator`, `ReorderControls`, `TitleReveal`, `Kbd`, `ShortcutHint`, `FileChip`, `MiddleTruncate`, `InlineExternalLink`, `ImageErrorTile`, `ImageZoomTrigger`, `BrandFrame`

Authoring rules for shared primitives:

- **Extend, don't fork:** if a shared primitive is missing a capability, add it to the primitive instead of building a one-off copy in a feature folder.
- **≥2-caller bar for new variants:** don't add a new `size`, `tone`, or `variant` prop to `src/components/ui/` for a single caller — use a local CSS custom property override (like `--tabs-h`) until a second surface needs it, and never add an entry to a `src/styles/cssInvariants/allowlists.ts` allowlist just to silence a failing check.

### Sibling-Primitive Decision Map

| Neighbor set | Choose each when | Misuse trap |
| --- | --- | --- |
| `Callout` vs `FloatingNotice` vs `EditorialCompactCard` | `Callout` for inline contextual warnings (`filled` in confirmation dialogs, `banner` via `ErrorBanner` / `TimelineNotice`); `FloatingNotice` for transient viewport-anchored action failures (`actionFailure`); `EditorialCompactCard` for structured turn failures (`TimelineNotice` `error`, `ErrorBox`) with title, prose, and optional `DiagnosticBlock`. | Never stack multiple `Callout` notes inside one card; never inline `FloatingNotice` inside a form/card; never use `MessagePane` or `InlineEmpty` to hold persistent warnings. |
| `FactList` vs `SettingsList` | `FactList` (in `SettingsParts.tsx`) for read-only label-over-value facts inside `.groupCard`; `SettingsList` for interactive rows, navigation, switches, or cards mixing facts with controls. | Never hand-roll `<dl>`/`<dt>`/`<dd>` in Settings or embed interactive controls inside `FactList`. |
| `ChoiceRow` vs `Select` vs `Tabs` | `ChoiceRow` (`variant="card"`) for 2–5 options needing descriptions or nested fields; `Select` for long or dynamic catalogs and single-line form fields; `Tabs` `rail` (`radiogroup`) for 2–4 compact values; `Tabs` `underline` (`tablist`) for view browsing. | Never use `Tabs` `rail` to browse views (except `ModelPickerBody`) and never use `ChoiceRow` for long catalogs. |
| `ContextMenu` vs `Popover` vs `QuickSwitcher` | `ContextMenu` for secondary right-click / `Shift+F10` actions; `Popover` for anchored menus (`instantOpen` on `role="menu"`) or single-purpose info panels (`UsageMenu`, `ContextMeter`); `QuickSwitcher` (`surface="glass"`) for global command and thread jumps. | `ContextMenu` is never the sole entry point for an action; `Popover` never nests, carries `×`, or grows multi-field forms. |

## Controls and Dialogs

- **Buttons and copy controls:** active tinted toggles and picker triggers use `Button` with `tone="accent" | "warn"` (mapping to `--*-soft`, `--*-soft-hover`, `--*-soft-active`, and `--*-border` with no per-component `color-mix()` rules): `variant="secondary"` carries the tone border automatically, while `variant="ghost"` stays borderless. Solid destructive confirmation primaries use `Button` with `variant="primary"` and `tone="danger"` (`--danger` / `--danger-hover` / `--danger-active` over `--text-on-accent`), reserving soft `variant="danger"` (`--danger-soft`) for inline triggers and `ArmedButton`. Text buttons use `sm` (`28px`), `md` (`32px`), or `lg` (`38px`); `xs` (`26px`) is icon-only. Empty-state creation screens promote `PaneAction` to `variant="primary"`, while `Retry` and recovery actions keep the default `secondary`. Icon-only copy actions use `CopyButton` (`14px` icon, optional shared `feedback`/`copyKey`, `Button` ghost hover fill), always rendered permanently in-flow in a reserved slot (never hover-replacing status or masking text) with quiet resting ink (`--text-placeholder` on metadata rails, stepping up to `--text-muted-raised` on row hover, `:focus-within`, and `prefers-contrast: more`, `--text-primary` on button hover, and `--success` check on copy), while monospace value copy-chips (`BranchPill`, `CommitsPane` SHA, `CopyPathButton`) build on `BaseButton`.
- **Pills:** static inline tags, badges, and counts use `Pill` (`xs` 18px/11px for micro-tags like `AccountTag` and `ApiKeyTag`, `sm` 22px/13px for status and counts) in six tones — borderless filled `neutral`, `accent`, `success`, `warn`, and `danger`, with a hairline outline only on `muted`. Interactive pill controls stay distinct: `BranchPill` keeps its bordered monospace copy button, while composer accent pills (`WakePill` and active `OptionsPicker` triggers) share `--accent-soft` and `--accent-border`.
- **Keycaps and shortcut hints:** render every `<kbd>` through `Kbd` (`sm` 20px for menus and the quick switcher, `md` 24px for the Settings shortcuts reference, where keycaps stay visible even on touch devices). Inline interactive shortcut affordances use `ShortcutHint` in `caps` (`QuickSwitcher`, `ThreadActions`) or quiet sans `plain` (`SuggestionPopover`, never `--font-mono`), hiding uniformly under `@media (any-hover: none)`. Active rows brighten keycaps via `--kbd-ink`.
- **File chips:** attachment and file chips across `ComposerAttachments`, `QueueBar`, and `TimelineMedia` share `FileChip` and `AttachmentKindIcon` in `md` (28px, `--radius-md`) for composer drafts and sent timeline files and `sm` (24px, `--radius-sm`, optional 18px image thumbnail) for queued messages. Clickable chips and trailing remove actions render through `BaseButton` with standard focus rings and paired `aria-disabled` styling.
- **Rows** are one of four kinds: a quiet row that is one button; a navigation row with a visible trailing arrow; a static info row with a selectable value (`data-selectable="true"`), persistent hoverable and keyboard-focusable trailing status, and permanent in-flow utility icons on the right ink rail (sharing one layout across desktop and touch); or an action row with secondary controls, which move into an `Ellipsis` menu on phones. When a quiet row carries secondary metrics such as diff stats or a second scope, it uses the two-column icon grid with the icon aligned to line 1, primary label and right-rail count on line 1, and secondary metrics indented on line 2 at `--text-sm` with a `var(--gap-list)` row gap, collapsing back to a single 32px/44px row when empty or clean. Hover-only trailing actions on clickable navigation and picker rows swap over the right ink rail without shifting layout, while armed confirmation pills (`Confirm <verb>`) step back into flow. Never nest interactive elements in the row's button.
- **No dead gaps:** in a stacked list, each clickable row extends its `::after` by half the gap, so the pointer never falls between rows. Sibling actions sit above it with `z-index: 1`.
- **Selected rows:** persistent rails and sidebars use `--bg-active` and `--radius-md` with `--shadow-row-edge` only on translucent glass or active vibrancy, dim to `--bg-hover` without the edge when the window is inactive, and step to `--bg-surface-3` on press. Popover menus stay `--radius-lg` with no edge shadow.
- **Settings lists:** a page is an intro, then sections, each an optional heading (`SectionHeader` at weight `500`, muted) and a `.groupCard`. Every row sits in a card, which gives it its inset, hairlines, and hover fill. Leading `SettingsList` icons step back to `--text-secondary` so `13px` row titles stay primary. The intro and the cross link stay outside. Lists nested inside a `ChoiceRow` card drop their inner border and shadow so separation comes from tonal fill alone. Read-only reference lists (`ShortcutsView`) tighten rows below interactive heights. A page with nothing to list shows its centered message and no card.
- **Adding to a Settings list:** what the user creates (profiles, schedules, projects, hosts) uses `HeaderAddButton`, which shows only its icon on phones and is disabled, not hidden, while disconnected. What they pick from a catalog (harnesses, instructions by harness or model) uses the last row of the card, and so does a list that is one section of a page, such as a harness's accounts.
- **Details:** a page or block that only states facts (a remote host, a schedule, a skill) puts a `FactList` in a `.groupCard`. The card owns the inset, and callers never set its padding, columns, or inks. `FactList` renders a two-column label-over-value grid (collapsing to one column on narrow widths) with `500`-weight values (and `400`-weight secondary details) so values scan ahead of muted labels, with `full` for long values such as paths; single-fact context such as a project path renders inline without a card, and a schedule's prompt sits above its `FactList` without a label. A card that mixes facts with controls, such as a harness or the primary host, keeps its rows.
- **Editorial cards:** `EditorialCard` separates `--bg-raised` bodies from `--bg-surface` asides, footers, and attached compact lists through tonal fill alone at default contrast (matching `PromptCard`), restoring `1px solid var(--border-subtle)` seams under `prefers-contrast: more`. Mixed-size horizontal title rows align text on `baseline`.
- **Settings forms** put the label above the field and help below it, tied with `aria-describedby`, inside the shared `.form` padding. Only a live preview, such as a schedule's next run, sits beside a label. Side labels belong only to the compact location picker, where height is scarce.
- **Reorderable rows** use `ReorderRow`. The row is a fixed slot, and only its content and hairline move, so the hover fill and the card's corners stay put. Edit mode adds a leading `GripVertical` drag handle alongside `ReorderControls`.
- **Choosing a control:** `Tabs underline` browses (`tablist`), `Tabs rail` picks one compact value (`radiogroup`), and `ChoiceRow` (`variant="card"` with optional children) picks an engine or mode that needs a description or fields. `Off` is one of the choices. `ModelPickerBody` is the one place a rail browses. See [Keyboard and Focus](#keyboard-and-focus) for composite widget roles (`role="menu"`, `role="listbox"`, `role="dialog"`, and `role="tree"`).
- **Dialog actions** live in four places: the header's right side (two at most), the pinned `DialogFooter`, inside a `.groupCard` row, or below the section card. In the footer, a destructive action goes on the left, and `Cancel` and the primary action on the right.
- **Dialog headers** use `DialogHeader`. Its buttons are centered vertically, also beside a two-line title, where their gap to the top edge is wider than the one to the side (`--dialog-corner-inset`). Don't pin them to the corner. Inline title-and-meta groups align on `baseline`.
- **Reading dialogs** show one piece of content opened from a thread: a subagent, a thread peek, a visual, or a file. They share `ReadingDialog`, which owns the frame, the height, and the canvas body, so they differ only in width. Their title is the content's own name, so `ReadingHeader` uses the small size (`sm`). Dialogs named after an action or a place, and split windows, keep the 16px title. Code keeps its `--bg-surface` pane and visuals their raised canvas, because that is the fill each has in the timeline. On phones the body runs under the home indicator, and its last line adds `--reading-safe-bottom` to scroll clear.
- **Popovers** have no `×`, don't nest, and don't grow forms.
- **Naming something** uses `NameDialog`, not an input inside a sidebar or rail.
- **Drill-ins** use `trail`, and Escape goes back. In `GitDialog` on phones, `GitStepper` steps through Uncommitted, Branch, and Commit files in `orderFilesForLayout` sequence anchored by pathname, falling back cleanly to the file list if a live change removes the current file and restoring focus on back.
- **Context menus** never hide right-click-only actions: every `ContextMenuAction` and `onContextMenu` row pairs with a visible trigger or keyboard path (`Shift+F10` / `ContextMenu` key or dedicated shortcut).
- **Attention routing:** explicit attention jumps (`findNextAttentionTarget` via `⌥⇧U` and `QuickSwitcher`) land directly on the owning child subagent when `needs_input` originates from a subagent, while ordinary sidebar clicks keep selecting the clicked row.
- **Blocked setup:** show one primary action that names the fix. A disabled primary button turns neutral rather than a dimmed accent, unless it is busy.
- **Saving:** switches and pickers apply at once. Loose fields show `Discard` and `Save` only when changed. Object editors keep their footer, and `Cancel` guards unsaved edits.
- **Showing a model:** settings show model, harness, and account tag. Compact triggers show the model and tag, and the harness only when `shouldShowHarnessPrefix` says so. Ambient lists show only the icon.
- **Nothing to choose, nothing shown:** the `Default` tag needs more than one enabled account, and host UI needs an added host. A host tag appears only away from that host's own context.
- **Thread actions** live in `ThreadActions`, not in the right sidebar.
- **Overlays** use `bindOverlay` for Escape and outside clicks.
- **Loading:** spinners wait before they appear (`ACTION_PENDING_DELAY_MS`, 400ms for button round trips), and stale content stays visible meanwhile. Once an in-place action spinner actually appears, hold it briefly (`createDelayedPending` with `minVisibleMs: PENDING_MIN_VISIBLE_MS`) and commit its inline result after the hold so a response landing just past the delay never micro-flashes; never add a blanket minimum wait to fast actions that resolve before the spinner appears, or hold spinners over newly arrived pane content. A `LoadingPane` that stalls adds its label as a caption outside the layout, so the spinner stays put, and the spinner drops its own label.
- **Callouts and diagnostics:** inline callouts go through `Callout` (`danger` and `warn` tones) in two explicit variants — `filled` (borderless `--*-soft` with `--text-primary` prose and a tinted icon, used in destructive confirmation dialogs such as `RewindDialog` and `ArchiveWarningDialog`) and `banner` (bordered strip with optional action or dismiss controls, used by `ErrorBanner` and `TimelineNotice` `info`/`warning` levels). Timeline turn failures (`TimelineNotice` `error` level) and `ErrorBox` render as `EditorialCompactCard` (`tone="danger"`). Technical error text goes through `DiagnosticBlock` (`neutral` inside `EditorialCompactCard` and `MessagePane`; `danger` only for standalone inline technical errors without an editorial card header), always with `data-selectable="true"`.
- **Error details:** `MessagePane` keeps readable prose under the title and moves technical text into a selectable `DiagnosticBlock`.
- **Wheel events:** `bindWheelPassthrough` belongs only on the macOS drag bands.

## Media

Images and videos share one role-based hierarchy across input chrome, reading surfaces, and the full-screen stage:

- **Input and user-bubble tiles (`56×56px`):** `ComposerAttachments` (`previews`), `UserImage`, and `UserVideo` share one wrapping `56×56px` cropped strip (`object-fit: cover`, `--media-ring` rising to `--media-ring-hover` on hover, and concentric `calc(var(--radius-bubble) - 10px)` inside user bubbles or `--radius-lg` in the composer). User bubbles never embed inline `<video controls>`, inline filenames, or inline `Save` buttons; video tiles paint a centered dark circular play indicator over a muted frame or `--bg-media` fallback with no overlaid duration badge, and move filename and size to `data-tooltip` / `data-tooltip-detail`.
- **Queue chips (`24px`):** `QueueBar` renders queued images and locally playable videos as `sm` `FileChip` controls with an `18×18px` thumbnail or play badge that opens the lightbox; remote or non-playable videos fall back to a static `FileChip` with `AttachmentKindIcon` (`kind="video"`).
- **Assistant reading stage (`--media-stage-max-h`):** `StandaloneImage`, inline Markdown images, and `StandaloneVideo` cap height at `--media-stage-max-h` (`420px`) while shrinking width proportionally so portrait captures keep tight `--radius-lg` and `--media-ring` edges without pillarboxes or distortion. `StandaloneVideo` keeps inline playback controls, caption, and `Save` in the reading flow.
- **Unified Media Lightbox:** `ImageLightbox` steps across mixed image and video galleries in DOM order with a shared `X / N` counter, filename pill (`CopyPathButton` and `FileActionsMenu` for local files), `Save`, and `Close`. Video slides pause on slide change or close, disable image zoom/pan gestures, keep native `<video controls>` pointer and seek interactions intact, and respect `data-host-id` isolation.

## Tooltips

Tooltips come from `data-tooltip` and `TooltipHost`, never native HTML `title=` attributes (including in rendered Markdown links and images). A control earns one in four cases, and a label that is fully visible and explains itself never does:

- **Icon-only actions.**
- **Compact controls and badges** whose state isn't spelled out: the state goes in `data-tooltip-detail`, with a `warn` or `danger` tone when it needs attention.
- **Shortened single-line identifiers:** clipped paths, titles, branches, or commands with `data-tooltip-overflow="true"`, and the full date behind a relative one.
- **Blocked controls:** the reason, such as `Reconnect before forking`.

Rules for all of them:

- **Pass-through surfaces:** `TooltipHost` and `LinkPreview` stay strictly pass-through (`pointer-events: none`) in every state so they never swallow clicks or hijack WebKit scroll latching; document-level pointer tracking over the rendered bubble rectangle and trigger-to-bubble transit bridge keeps them hoverable without capturing pointer events.
- **Scroll suppression and warm timing:** `scroll` and `wheel` events dismiss active tooltips and link previews immediately and suppress reopening during the scroll cooldown. Warm instant-open (`SHARED_WARM_MS`) applies only to compact controls and links, never to `data-tooltip-overflow="true"` list rows, which always wait for the cold hover delay (`TOOLTIP_HOVER_DELAY_MS`).
- **No prose paragraphs:** tooltips are for short labels, states, and single-line identifiers — never multi-sentence prose, descriptions, notes, or message bodies. Put long descriptions in 2-line inline previews (`.subtitleClamp2`) or click-to-open detail views instead.
- **No duplicate visible info:** never fire a tooltip solely to expand `~` to a home path, repeat a visible button or picker label, or stack per-row path tooltips over items inside an open dropdown menu. When a control needs an action or hidden state at full width and its full label only when clipped or collapsed, use `data-tooltip-overflow-text` or `data-tooltip-overflow-detail`.
- **Two lines, two ideas:** the first line is a short verb, a noun, or the full value. The current value, status, or second action (`Copy branch`) goes in the detail. Don't join two ideas with `:`, `/`, or `.`. No periods, and no shortcuts.
- **Hidden when redundant:** `TooltipHost` hides the tooltip of an open popup's trigger. Drop it yourself once an armed button shows `Confirm <verb>`.
- **`aria-label` is specific, the tooltip is short:** `Close settings` and `Close`, `Remove foo.png` and `Remove`, `Copy branch feat/x` and `Copy branch`, then `Copied`.
- **Pane toggles** say `Toggle <pane>`, and the `aria-label` names what happens: `Open` or `Close`, `Show` or `Hide`.
- **Hoverable and dismissible:** tooltips and link previews stay visible while focused or while the pointer stays over the trigger, rendered bubble rectangle, or transit bridge (keeping `pointer-events: none` pass-through for clicks and scrolling), and dismiss on the first `Escape` before any underlying overlay (WCAG 1.4.13). Never place critical status or error copy solely on `data-tooltip` over a non-focusable element or native `disabled` button.
- **Disabled controls keep their tooltip** only through `BaseButton`, which `Button` and the other shared buttons use. It swaps `disabled` for `aria-disabled` so hover and focus still reach it. Don't put `data-tooltip` on a raw `<button disabled>`. Style the state with `:is(:disabled, [aria-disabled="true"])`, and check it with `isDisabled`.

## Keyboard and Focus

Keyboard navigation, focus ownership, and assistive-technology parity are structural invariants enforced alongside the CSS and TSX contract suites (`src/test/contracts/` and `src/styles/cssInvariants.test.ts`):

- **Single physical actuation and held-Enter safety:** one physical `Enter` must never trigger two decisions across request replacements, row removals, armed confirmations, form submissions, or terminal focus returns. Latch held keys until `keyup` with `ignoreHeldKey` and `blockRepeatedEnter` rather than time-based click debounces, and move focus to a neutral heading or group with `tabIndex={-1}` when a replacement prompt takes over.
- **Focus continuity and ownership:** track focus ownership across async pending, failure, row removal, and drill-back transitions (`focusHandoff.ts`, `createListFocusPreserve`, `createRailReturn`). Never let a native `disabled` toggle drop focus onto `document.body`: use `aria-disabled="true"` with an action guard (`BaseButton`) or restore focus to an owned neighbor or container, and remember `ArmedButton` clears `data-tooltip` while armed. Never steal focus if the user has already moved focus elsewhere.
- **Composite widget and ARIA choice guide:**
  - Native `<textarea>` keeps its implicit textbox role — never add `role="combobox"`; announce suggestions politely instead.
  - Simple choice lists use `role="listbox"` wrapping only `option` and `group` descendants (never direct `role="alert"`, `ErrorBanner`, search chrome, or empty-state wrappers directly on `<Popover role="listbox">`).
  - Action menus use `role="menu"` with an explicit non-empty `aria-label` or `aria-labelledby`, single roving `tabIndex` via `attachRovingTabIndex`, and nearest-edge scroll reveal (`reveal: true`). Attach `attachRovingTabIndex` reactively when a container's role can change dynamically rather than inside a one-shot JSX `ref`.
  - Multi-part popovers containing tabs, search fields, or status chrome use `role="dialog"` with `aria-haspopup="dialog"` on the trigger.
  - Menus and context menus opened from inside a modal use `portal="dialog"` so focus trapping and Escape layering stay inside the active dialog.
  - Hierarchical file trees (`FileTree`) own each expanded branch `role="group"` from its folder `treeitem` via `aria-owns`.
- **Modality, IME, and overlay precedence:** decouple keyboard intent (`byKeyboard` and `isKeyboardActivation`) from `isCoarsePointer()` so iPad + hardware keyboard gets full focus entry, `motion="none"`, and focus return while touch taps still suppress unwanted software keyboards. Guard every keyboard handler with `isImeKeyEvent` (or `isImeComposing`) so both `isComposing` and `keyCode === 229` are ignored during composition. The topmost active layer consumes one `Escape` at a time in strict order: tooltip → armed confirm → popover → modal → drill-in.
- **Live announcements and non-visual parity:** route announcements through the shared global announcers — `CopyAnnouncer` via `createCopyFeedback()`, the pre-mounted polite region via `announcePolite`, and `useArmAnnouncement` for armed confirmations. Never hide `role="status"`, `aria-live`, or `BusyLabel` inside `display: none` or `aria-hidden="true"`, and never rely solely on `data-tooltip` over a static non-focusable element (`<span>`, `<div>`, `<label>`, `<p>` without `data-tooltip-overflow="true"` or `tabIndex`) or native `disabled` button to convey critical status or error copy.
- **Three-tier focus ring system:** focus indicators appear instantaneously (`0ms`, never transitioning `outline`, `outline-width`, `outline-offset`, or focus `box-shadow`), trigger strictly on `:focus-visible` (or composite `:has(:focus-visible)`), step up `--ring` under `prefers-contrast: more`, and keep a `Highlight` fallback via `--focus-region-outline` under `forced-colors: active`:
  - **Tier 1 (standalone controls, rows, and links):** `2px solid var(--ring)` with `outline-offset: 2px` in open space matching the element's `border-radius` and `corner-shape`; switch to inset `outline-offset: -2px` (or wrapper `box-shadow: inset 0 0 0 2px var(--ring)` on rounded row wrappers like `ThreadList`, `SplitRow`, and `ChoiceRow`, clearing `outline: none` on the inner button) wherever an outward ring would clip in an `overflow: hidden`/`auto` ancestor or collide with adjacent edges (list/menu/rail rows, media tiles, collapsed `TopChrome` pills and `.mobileSlot`, expanded `StepsGroup` rows). Underline `Tabs` keep vertical separation above the active indicator; inline prose links stay `1.5px solid var(--ring)` with `--radius-2xs`.
  - **Tier 2 (text inputs & compound input shells):** `FormControls` and `SearchField` share one crisp `2px` inner `--ring` signature (`border-color: var(--ring)` + `box-shadow: inset 0 0 0 1px var(--ring)`, inset `2px` contour on glass `SearchField` `bar`, and a concentric inset `::after` ring on `strip`) with exact container `border-radius` and zero layout shift. The floating glass `Composer` shell intentionally uses its quiet `--glass-border-focus` border and `--glass-bevel-bar-focus` inner bevel instead, keeping its machined glass sheen rim intact and preserving `--focus-region-outline` under `forced-colors: active`.
  - **Tier 3 (scrollable reading & pane regions):** full-bleed dialog scroll panes wrap a `.focusPane` scroller in a non-scrolling `.focusFrame` overlay (`inset: var(--space-1)`, concentric with `--radius-xl`, painted above edge fades so `attachScrollFade` masks and rounded dialog corners never clip or double-paint the ring); the main timeline frames the visible reading band between `TopBar` and `Composer` clear of edge fades; bounded card/box scrollers (`.focusRegion`) keep rounded corners and horizontal breathing room.
- **Reading regions, scroll clearance, and non-drag parity:**
  - Scrollable reading and warning containers expose named keyboard-focusable regions (`focusFrame`/`focusPane`, `focusRegion`, or `attachScrollFade` `focusLabel`).
  - Floating chrome (`jumpBtn`, `WorktreeSetupBanner`, `FloatingNotice`, `TimelineSearchBar`) is accounted for in `--timeline-scroll-pad-top`, `--timeline-scroll-pad-bottom`, and `searchViewport()` so focused elements and search matches never scroll underneath overlays (WCAG 2.4.11).
  - Widgets that capture `Tab` or `Escape` (such as live terminals) visibly disclose their exit chord (`Ctrl+Shift+Esc` or `F6`) while focused on fine pointers or whenever entered or used from a keyboard, including coarse-pointer devices with hardware keyboards (WCAG 2.1.2).
  - Every drag gesture (list reorder, sidebar resize, sheet/notice dismiss, lightbox pan/zoom) pairs with both a keyboard path and a single-pointer alternative (WCAG 2.5.7).
  - Hover and focus tooltips (`TooltipHost`) and `LinkPreview` stay pass-through (`pointer-events: none`) for clicks and scrolling while tracking the rendered bubble rectangle and transit bridge so they remain hoverable and dismiss on the first `Escape` (WCAG 1.4.13).

## Motion

- **What moves:** tooltips, pointer-opened rich popover panels, dialogs, sheets, panes, pointer drill-ins, and new timeline items. Pointer-opened list menus and pickers appear at once and fade out; high-frequency command surfaces (`QuickSwitcher`, `SuggestionPopover`), keyboard-opened overlays (`byKeyboard` / `motion="none"`), keyboard pane toggles (`⌘B` / `⌥⌘B`), keyboard drill-ins, cached switches, drafts, tab bodies, filters, keyboard moves in the lightbox, disclosure height, list edits, and inline errors change at once.
- **Menus and pickers vs. popover cards:** every list menu and single-choice picker (`Popover` with `instantOpen`) appears immediately with no entrance travel or scale and exits with a short opacity fade on pointer open, whether triggered from a right-click, an `Ellipsis` button, a title chevron, or a picker trigger (keyboard-opened overlays stay instant on close too via `motion="none"`). High-frequency menus are tools people reach for reflexively, so animating their entrance slows scanning and creates a mismatch when the same menu opens from both right-click and an overflow button. Immediate in-place command items (`createMenuSelectionBlink`, `MENU_SELECTION_BLINK_MS`) hold an active tint briefly on selection before closing so the user sees which row fired, while items that open another surface hand off right away and value pickers close immediately because the trigger updates in place; `prefers-reduced-motion` skips the blink. Rich popover panels (`UsageMenu`, `RightSidebarButton`, `WaitingMenu`, `ExplainerHeading`, `ContextMeter`) keep the entrance spring on pointer open.
- **Speed:** pointer overlays start fast with no slow onset, settle under 250ms on open, and exit shorter than they enter.
- **Interruptible:** every animation can be reversed midway and keeps its velocity.
- **Focus:** a closing popover returns focus right away, not after its exit animation.
- **Entering:** `createEnterPhase` mounts closed and then opens. `@starting-style` is used only in `Disclosure.module.css`.
- **Modal lock:** use `aria-hidden` on `#root`. `inert` on an exiting overlay or on the first frame of a drawer restyles the whole page. Set `inert` only once a drawer or drag has settled, or for `⌘A` and `⌘F`, which would otherwise reach the page behind a dialog.
- **Status text** holds briefly before it changes (`createStatusHold`).
- **Springs** run in a `createSpringSlot`, which holds one animation at a time. `play()` stops the one before it, so read `stop()` first to keep its velocity. The slot also covers a zero-length spring, which calls `onRest` before `play()` returns. A direct `animateSpring` call has to handle that itself: declare the handle before the call, and check `isRunning()` afterwards. Keep `requestAnimationFrame` for scrolling, drags, and pointer tracking.
- **Hover glide and standalone hover:** `attachHoverGlide` stays on sidebars, `QuickSwitcher`, and menus/pickers (`attachMenuGlide`), unified with warm `TooltipHost` glides on one critically damped `SPRING_CONTROL` preset (`stiffness: 1100`, zero overshoot) so hover travel feels immediate and consistent everywhere. Standalone `Button` controls and non-glided interactive rows illuminate immediately on `:hover` (`0ms` in for background, color, and border) and ease out over `--dur-press` (`150ms`).
- **Reordering and chip removal:** FLIP (`captureRects` / `playFlip`) runs only for a pin, move, reorder, or `ComposerAttachments` `FileChip` removal the user made, never for typing, sorting, collapsing, or syncing.
- **Press:** large surfaces and text-only ghost buttons change only their fill (`transform: none`), while solid/tonal buttons, icon-only ghost buttons (`.ghost.icon`), and unarmed `ArmedButton` controls also scale with `--press-control`. Neither fades.
- **State swaps:** `CopyIcon`, `ArmedButton`, `Button` `pending`/`done` overlays, and `BusyLabel` crossfade with opacity, `--swap-scale`, and `--swap-blur` (`blur(2px)`). `.onGlass` clears `--swap-blur` to `none` so blur never runs on or above `backdrop-filter` glass surfaces, and `prefers-reduced-motion` clears both `--swap-blur` and `--swap-scale` to an opacity-only crossfade.

### Hover and Motion Decision Matrix

| Interaction | Surfaces | Motion rule | Reduced motion / glass rule |
| --- | --- | --- | --- |
| Glided hover | Sidebars, `QuickSwitcher`, menus/pickers (`attachHoverGlide` / `attachMenuGlide`), warm `TooltipHost` | Critically damped `SPRING_CONTROL` (`stiffness: 1100`, `ζ = 1.00`, zero overshoot) | Hover glide detaches under `prefers-reduced-motion` and touch; falls back to instant row fill |
| Standalone hover | `Button`, non-glided rows and controls | `0ms` in (`background`, `color`, `border-color`), `150ms` (`--dur-press`) `--ease-out` out | Gated with `@media (any-hover: hover)` |
| Command & menu open | `QuickSwitcher`, `SuggestionPopover`, `<Popover role="menu" instantOpen>` | `0ms` instant open; pointer-opened list menus fade out cleanly, keyboard-opened overlays stay instant (`motion="none"`) | Instant open and close under `prefers-reduced-motion` |
| Press feedback | Solid/tonal `Button`, `.ghost.icon`, unarmed `ArmedButton` vs text-only `.ghost` and large rows | `--press-control` scale on solid/tonal/icon buttons; fill-only (`transform: none`) on text-only `.ghost` and large rows | `--press-control: none` under `prefers-reduced-motion` |
| State swap | `CopyIcon`, `ArmedButton`, `Button` `pending`/`done`, `BusyLabel` | Crossfade with opacity, `--swap-scale`, and `--swap-blur` (`blur(2px)`) | `.onGlass` sets `--swap-blur: none`; `prefers-reduced-motion` clears both `--swap-blur` and `--swap-scale` |
- **Reduced motion** removes travel, scale, shimmer, and springs, keeping opacity fades and direct dragging; popovers and desktop dialogs exit immediately rather than fading out (phone sheets still fade briefly), regardless of Web Animations API support. **Reduced transparency** only makes materials opaque.
- **Compositing:** no `will-change: opacity` above an element with `backdrop-filter`.

## Haptics

Haptics play only in the iPhone app. Code names the moment with `haptic()` (`src/lib/platform/platform.ts`), which picks the strength:

| Moment | Strength | When |
| --- | --- | --- |
| `select` | selection tick | a switch, toggle, rail, choice, or picker changes a value, a row moves one step, or an action arms |
| `commit` | light | the user hands something over: a message sent or queued, `Send now`, an answer to a prompt, or a finished dictation |
| `record` | medium | the microphone opens |
| `confirm` | medium | work stops, a dictation is discarded, or an action takes effect after its [confirmation](#confirmations) |

- **On the press:** play it when the tap is accepted, not when the server answers. Results, failures, and anything the user didn't start stay silent, for the same reason `ren` has no notifications.
- **Silent:** navigating, opening and closing, `Tabs underline`, scrolling, dragging, typing, terminal keys, accepting a text suggestion, copying, picking the current value again, and immediate actions that can be undone. The screen already answers those.
- **Shared controls play their own:** `Switch`, `Tabs rail`, `ChoiceRow`, `Select`, `PickerOption`, `FolderMenuRows`, `ReorderControls`, `createArmConfirm`, and the `DialogFooter` strip. Don't add a second one in their handlers. A rail ticks even where it only browses, in `ModelPickerBody`, so every rail feels the same. When the server's answer arms an action, use `arm()`, which is silent, instead of `press()`.
- **Never the only cue:** the iPad, the Mac, and the browser have none, and people can turn them off in iOS.
- **Adding a moment:** reuse a strength the shell already accepts (`HapticStyle` in `src-tauri/src/native.rs`). A new one needs a native build, and older apps ignore it.

## Platform & WebKit Visual Traps

No test covers these:

- **Built CSS:** the minifier adds and drops prefixes for `build.cssTarget`. Look at the built CSS after touching them.
- **Composer glass:** don't blur the composer's `.card` itself, which would trap the popovers inside it.
- **`mask-image`** never goes on a scroller that uses `bindBottomAnchor`.
- **Page pinning:** pin only `body`, never `html`. The boot splash has no safe-area padding.
- **Released drags** keep an inline `transition: none` until the spring's `onfinish`.
- **Sheet heights:** any override of height, max height, or bottom padding includes `var(--sheet-overshoot)`.
- **Reduced transparency** never matches in WebKit on macOS. Key vibrancy on `data-vibrancy="true"`.
- **Hover on iPad:** use `@media (any-hover: hover)`, because its primary pointer stays coarse and hoverless even with a trackpad.
- **Copying after a wait:** pass a pending `ClipboardItem` inside the tap (`copyPendingText`). Keep copy and download as separate taps. The native iOS clipboard goes first, to avoid the paste bubble.
- **Context menu:** the macOS app hides WebKit's `Reload` item outside fields, selections, links, and terminals.
- **Resize corners:** Chrome ignores `::-webkit-resizer` once `scrollbar-color` is set, so paint a grip over the corner.
