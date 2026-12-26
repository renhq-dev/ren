# Typography, Layout, and Icons

Type scale, ink roles, prose links, truncation, spacing rhythm, hover-only controls, scroll fades, and icon semantics. Back to [DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md).

## Typography

Specimens: `/?design&specimen=type-scale`, `/?design&specimen=weight-roles`, `/?design&specimen=ink`, `/?design&specimen=middle-truncation`.

- **Three sizes:** `--text-title`, `--text-base` for prose, and `--text-sm` for chrome. The exceptions are wordmarks, inputs, Markdown headings, inline prose tokens, and `xs` `Pill` tags (such as `AccountTag` and `ApiKeyTag`). Inline monospace tokens scale via `--text-code-inline` (`0.875em`, clamped to `12px`–`18px`) so inline code and inline mono step/error tokens match adjacent sans text optically while standalone code blocks stay at `--text-sm`. Multi-line `13px` descriptions in `EditorialCard`, `SettingsParts` `.lead` and `.sectionNote`, `SettingsList` `.subtitle`, `ChoiceRow` `.description`, `FormControls` `.hint`, `ExplainerHeading`, `OptionsPicker` `.desc`, `PermissionsPicker` `.note`, `MessagePane` `.detail`, and `Callout` relax leading to `--text-sm-prose-leading` (`1.55`) while single-line chrome rows keep `--text-sm-leading` (`1.45`).
- **Markdown heading hierarchy:** in `.prose`, `h3` sits at `--text-base` (`16px`) `--text-primary` (`line-height: 1.4`) so it outranks bold lead-ins beneath it, while `h4`–`h6` step down to `--text-prose-h3` (`15px`) `--text-secondary`. In `.proseCompact`, `h3` stays `--text-primary` while `h4`–`h6` step back to `--text-secondary`.
- **Measure:** conversation reading prose locks to `--column-max-w` (`640px`), and wide `13px` Settings prose blocks (`SettingsParts` `.lead`/`.sectionNote`, `FormControls` `.hint`, `ChoiceRow` `.description`) cap at `max-width: 60ch` without narrowing `.groupCard` containers or controls.
- **Timeline chrome uses `--text-sm`.** Step headers, standalone and expanded step rows, live turn status, turn metadata, chapter rules, thread message cards, and inline `Callout` notice banners step back to `--text-sm` so primary conversation prose stays prominent at `--text-base`.
- **Three weights:** `600` for titles, headings, and strong text; `500` for buttons, tabs, active rows, `FactList` values, and small titles; `400` for the rest. No `600` on buttons or small chrome.
- **Four inks:** primary, secondary, muted, and placeholder. Keep `--text-muted` quiet on `--bg-canvas` and read `--surface-muted-ink` for contextual muted copy: containers remap it to `--text-muted-raised` on raised, group-card, and hover fills, and `--text-secondary` on control and active fills, so nested labels stay at 4.5:1 automatically. Keep `--text-placeholder` (and `--on-glass-text-placeholder`) clearly readable over both opaque wells and glass inputs while preserving visible separation below `--text-muted` so empty fields never read as populated. Don't put `opacity` on muted or placeholder text.
- **Tracking and numerals:** `--text-sm` always comes with `--text-sm-tracking`. Monospace has no tracking. Times, counts, metrics, and Markdown tables use tabular numerals.
- **Markdown tables:** preserve `marked`'s `align="right"` and `align="center"` cell attributes over the default left alignment, keep `th` at weight `500` with `vertical-align: bottom`, align `td` to `baseline`, and keep table width within `--column-max-w`.
- **Prose links** are marked by `--accent` alone and underline only on hover. The axe rule `link-in-text-block` is off for this reason.
- **Thread links:** inline ones show a single `@`. Structured navigation shows the plain title.
- **Truncation:** shorten the value before the title, and put the full value in the tooltip. Breadcrumbs keep the current page whole. Paths, branches, and long filenames use `MiddleTruncate`, which preserves both leading context and trailing leaf with a single `…` (never `...`), keeps full original text selectable, copyable, and exposed to assistive technology and overflow tooltips (`data-tooltip-overflow="true"`), locks width on hover so the truncation point never jitters, and applies `translate="no"` automatically.
- **Technical tokens and missing values:** apply `translate="no"` to raw paths, branches, filenames, code blocks, keycaps, diagnostic text, and model/harness names rendered in UI chrome so browser auto-translate never corrupts them. Use `—` for unknown or empty tabular values (while optional `FactList` rows still omit absent fields).
- **Wrapping:** `pretty` for UI prose and `balance` for headings. Message Markdown keeps the default, so its lines don't reflow when a turn ends.

## Spacing and Layout

Specimens: `/?design&specimen=spacing`, `/?design&specimen=concentric-radii`, `/?design&specimen=gestalt-proximity`, `/?design&specimen=turn-rhythm`.

- **Spacing ladder:** gaps use a ladder token or the 4px grid.
- **Turn rhythm:** what belongs to a block sits closest to it, adjacent work rows (`StepsGroup` and `TurnStatusRow`) sit tightest at `--space-1`, blocks in a turn sit further apart, and a user message opens the largest gap. The live status below an assistant reply later becomes the footer, so its gap and `--turn-footer-h` height must match or the turn jumps.
- **Markdown rhythm:** segments and blocks space themselves with margins that collapse, so a gap is the same on both sides of a segment boundary. A gap may depend on what comes before it, never on what comes after, or streaming text jumps. Numbered lists always reserve two digits for the same reason, and an item past 99 indents only itself.
- **Separation:** try proximity, then whitespace, then a hairline. No vertical `|` between inline controls. Only `.groupCard` puts lines between rows. A list under a line gets padding on every side, so highlights don't touch it.
- **Corners:** an outer radius is the inner radius plus the padding. Text buttons have rounded corners up to `md`; `lg`, phone, and glass ones are capsules. Icon buttons are circles. Use `corner-shape` only on containers that aren't pills.
- **Alignment:** keep structural container rails tokenized and align row internals by fixed slots rather than per-glyph ink chasing:
  - *Container rails:* use `--pad-row-x` for hover and active pill bleed in quiet lists, `--pad-card-frame` for the floating composer overhang so its controls align with reading prose, `--pad-dialog-x` for Settings card-edge alignment, and `--icon-btn-outset-xs` (`6px`, applied negatively as `calc(-1 * var(--icon-btn-outset-xs))` or subtracted from `--pad-row-x`) for edge-flush `xs` (`26px`) borderless icon buttons. Bordered and filled controls align by their outer edge.
  - *Row internals:* give leading icons a shared `--sidebar-icon-slot` (`18px`) centered slot plus `--gap-row` (`10px`) (while list disclosures sit flush left with a trailing chevron), align trailing icons and actions on one consistent trailing slot, and never couple top-bar chrome button centers across breakpoints to row-internal icons or sprinkle per-glyph negative pixel nudges.
- **Icon with text:** use a two-column grid with the icon on the first line (`firstLineIcon`), not margins, for prose, callouts, wrapping inline status lines, and expandable rows whose body opens below. Settings rows — including multi-line `.groupCard` headers and `SplitRow` rows — vertically center their leading icon in the shared `18px` slot regardless of line count.
- **Focal states on the open canvas:** heavy compositions (the new-thread canvas, server setup, and empty sidebars) sit slightly above the middle (`--optical-center-top`). The boot splash wordmark sits at the full screen's optical center (`47/53`, matching `--optical-center-top`). Loading and message states center exactly in the open band between the top and bottom chrome, so a spinner never jumps when its message replaces it.
- **Touch sizes** follow width alone: below 768px, targets are 44px and Settings rows 56px. Use capability queries only for input text size, hover, and the standalone safe area.
- **Hover-only controls** belong strictly to secondary controls on clickable navigation and picker rows (`ThreadList`, `TerminalDialog`, `NewThreadLocationBar`), never to copy buttons, static info rows, or over live status and tooltips. They appear through `color`, never `opacity: 0`, which makes iOS treat the first tap as a hover. On hover-capable layouts they reserve `0px` at rest as `position: absolute` right-rail overlays aligned optically on `--pad-row-x` (`right: calc(var(--pad-row-x) - var(--icon-btn-outset-xs))` for 26px borderless icon circles) with `color: transparent` and `pointer-events: none`; on row `:hover`, `:focus-within`, or active feedback they reveal with `pointer-events: auto` while trailing badges or checks crossfade out (`opacity: 0`) and long text fades under a right-edge `mask-image` with zero horizontal shift. Touch layouts keep those actions visible in-flow.
- **No layout shift:** reserve the space of anything that appears later, such as the turn footer or a button's label while it is pending, and never change margins, padding, or widths on `:hover`.
- **Edge fades:** bounded scrollers use `attachScrollFade`, and inline step lists and framed timelines (Peek and the subagent dialog) use `attachEdgeFade`, whose painted overlays need no mask on the scroller. Clip the frame, or the fade's 1px overbleed covers the hairline next to it.
- **Stacking:** use the `--z-*` ladders. `#root` and portals in `body` have separate ones.

## Icons

Specimens: `/?design&specimen=thread-status`, `/?design&specimen=status-marks`, `/?design&specimen=brand-marks`.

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
