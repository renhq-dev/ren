# Typography, Layout, and Icons

Type scale, ink roles, prose links, truncation, spacing rhythm, hover-only controls, scroll fades, and icon semantics. Back to [DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md).

## Typography

Specimens: `/?design&specimen=type-scale`, `/?design&specimen=weight-roles`, `/?design&specimen=ink`, `/?design&specimen=middle-truncation`.

- Use `--text-title` for titles, `--text-base` for conversation prose and `--text-sm` for chrome, including timeline steps and status. Relax multiline descriptions to `--text-sm-prose-leading`. Scale inline monospace via `--text-code-inline` to optically match adjacent sans. Standalone code stays at `--text-sm`.
- In Markdown, third-level headings need primary ink to outrank bold lead-ins. Step deeper headings back to secondary, including in compact prose.
- Limit conversation text to `--column-max-w` (640px) and wide Settings descriptions to 60ch without narrowing cards or controls.
- **Three weights:** `600` for titles, headings, and strong text; `500` for buttons, tabs, active rows, `FactList` values, and small titles; `400` for the rest. No `600` on buttons or small chrome.
- Use primary, secondary, muted and placeholder ink. `--surface-muted-ink` adapts to raised, hover, control and active fills for readable contrast. Keep placeholders visibly quieter than populated fields on opaque and glass backgrounds. Never dim text with opacity.
- **Tracking and numerals:** `--text-sm` always comes with `--text-sm-tracking`. Monospace has no tracking. Times, counts, metrics, and Markdown tables use tabular numerals.
- Preserve Markdown cell alignment and column-header scope. Bottom-align headers and align body cells to the baseline. Keep tables within reading width.
- **Inline code and slash commands** use cool neutral monospace ink without a fill or border. Keep list markers muted and set quotes in secondary ink beside a straight 2px neutral rule. Code blocks and tool details share a `--radius-md` surface and a `--text-sm` header with a hairline divider.
- **Prose links** use `--accent` ink, including code labels. Show a wash and underline on hover or press and a ring on keyboard focus. Underline at rest in high contrast. The default relies on ink and destination marks, so the axe rule `link-in-text-block` is off.
- **Destination marks** stay with the label. Lead local files with a monochrome file-kind glyph, falling back to `File`. Use `Folder` for a trailing `/` on path or label without a line range. Lead thread mentions with one `@` and keep structured titles plain. End web links with `ExternalLink`. Omit marks for linked images, document anchors and email links.
- **Truncation:** shorten the value before the title, and put the full value in the tooltip. Breadcrumbs keep the current page whole. Paths, branches, and long filenames use `MiddleTruncate`, which preserves both leading context and trailing leaf with a single `…` (never `...`), keeps full original text selectable, copyable, and exposed to assistive technology and overflow tooltips (`data-tooltip-overflow="true"`), locks width on hover so the truncation point never jitters, and applies `translate="no"` automatically.
- **Technical tokens and missing values:** apply `translate="no"` to raw paths, branches, filenames, code blocks, keycaps, diagnostic text, and model/harness names rendered in UI chrome so browser auto-translate never corrupts them. Use `—` for unknown or empty tabular values (while optional `FactList` rows still omit absent fields).
- **Wrapping:** `pretty` for UI prose and `balance` for headings. Message Markdown keeps the default, so its lines don't reflow when a turn ends.

## Spacing and Layout

Specimens: `/?design&specimen=spacing`, `/?design&specimen=concentric-radii`, `/?design&specimen=gestalt-proximity`, `/?design&specimen=turn-rhythm`.

- **Spacing ladder:** gaps use a ladder token or the 4px grid.
- **Turn rhythm** keeps adjacent work rows (`StepsGroup` and `TurnStatusRow`) `--space-2` apart on desktop and `--space-4` apart below 768px for touch. Leave more space between blocks and the largest gap before a user message. The live status below an assistant reply later becomes the footer, so its gap and `--turn-footer-h` height must match or the turn jumps.
- **Markdown rhythm:** segments and blocks space themselves with margins that collapse, so a gap is the same on both sides of a segment boundary. A gap may depend on what comes before it, never on what comes after, or streaming text jumps. Numbered lists always reserve two digits for the same reason, and an item past 99 indents only itself.
- **Separation:** try proximity, then whitespace, then a hairline. No vertical `|` between inline controls. Only `.groupCard` puts lines between rows. A list under a line gets padding on every side, so highlights don't touch it.
- **Corners:** an outer radius is the inner radius plus the padding. Text buttons have rounded corners up to `md`; `lg`, phone, and glass ones are capsules. Icon buttons are circles. Use `corner-shape` only on containers that aren't pills.
- Use `--pad-row-x` for row highlights, `--pad-card-frame` to align composer controls with prose and `--pad-dialog-x` for Settings edges. Outset borderless small icon buttons with `--icon-btn-outset-xs`. Align filled or bordered controls by their outer edge.
- Center leading icons in `--sidebar-icon-slot` with `--gap-row`. Give trailing actions a consistent slot. Avoid per-glyph nudges or coupling top-bar centers to list icons across breakpoints.
- **Icon with text:** use a two-column grid with the icon on the first line (`firstLineIcon`), not margins, for prose, callouts, wrapping inline status lines, and expandable rows whose body opens below. Settings rows — including multi-line `.groupCard` headers and `SplitRow` rows — vertically center their leading icon in the shared `18px` slot regardless of line count.
- **Focal states on the open canvas:** focal compositions (the new-thread canvas, server setup, empty sidebars, the boot splash wordmark, and `LoadingPane` / `MessagePane` states) share the same `47/53` optical center (`--optical-center-top` / `--optical-center-bottom`) inside their open band, so a spinner stays optically balanced when its slow caption appears below it and never jumps when a message replaces it.
- **Touch sizes** follow width alone: below 768px, targets are 44px and Settings rows 56px. Expanded step lists use contiguous full-width 36px rows. Turn footer actions use adjacent 40px-wide targets with 8px before the timestamp. Use capability queries only for input text size, hover, and the standalone safe area.
- Reveal only secondary actions on clickable navigation or picker rows on hover. Keep copy buttons and static utilities present and never obscure live status. Hide actions with transparent ink and disabled pointer events. Zero opacity can turn the first iOS tap into hover. On hover, focus within or active feedback, reveal over the trailing slot and fade long text underneath without shifting it. On touch keep actions visible in flow.
- **No layout shift:** reserve the space of anything that appears later, such as the turn footer or a button's label while it is pending, and never change margins, padding, or widths on `:hover`.
- **Zero-CLS disclosures:** expanding or collapsing a card or row must keep its summary header pixel-stationary (`0px` shift on icons, labels, metadata, actions, and chevron). Keep summary height, padding, line count, and trailing controls identical across both states, rotate the chevron in place with `transform` only, and mount `Disclosure` strictly below the summary with its own top spacing instead of hiding summary lines or changing parent gaps.
- Use `attachScrollFade` on bounded scrollers. For inline steps and framed timelines use `attachEdgeFade` to avoid masking the scroller. Clip the frame so overbleed misses the hairline. Above a home indicator with no footer, add the safe inset beyond the standard ramp as a transparent floor. Collapse it proportionally at scroll end, including in reading transcripts.
- **Stacking:** use the `--z-*` ladders. `#root` and portals in `body` have separate ones.

## Icons

Specimens: `/?design&specimen=thread-status`, `/?design&specimen=status-marks`, `/?design&specimen=brand-marks`.

Strokes are `1.85` at 13–16px and on 18px chrome toggles, empty and error states, and `2` at 12px and below, on 17px icons, and on checkmarks. The default size is 14px.

Each icon has one meaning:

- **Git and places:** `FolderTree` worktree, `FolderGit2` main checkout, `File` local file, `Folder` directory or sidebar folder, `GitBranch` branch, `GitCommitHorizontal` commits, `GitCompareArrows` Git changes, `CloudUpload` unpushed commit, `git-pull-request*` and `git-merge` pull request states, `Server` host.
- **Threads and tools:** `ArrowUp` sends a message, `Split` forked thread, `Workflow` subagent, `BellOff` subagent that sends no updates, `Clock` waiting step or background wait, `Eye` pull request watch, `Play` interactive visual, `ScrollText` draft instructions, `Puzzle` skills.
- **Accounts and settings:** `SquareCode` harnesses, `KeyRound` API key state, `CircleUser` a plan the user signs in with, `Lock` HTTPS, `TimerReset` usage reset, `Gauge` empty usage trigger, `ArrowRightLeft` staged harness switch, `SlidersHorizontal` options, viewport steps, or empty profiles, `MonitorSmartphone` remote access.
- **State:** `CircleExclamationPoint` failed step, `TriangleExclamationPoint` warning. Every stop is a filled `Square`, because an outline looks like a checkbox.
- **Dismiss:** `X` closes, dismisses, removes, or cancels a switch. Filled `CircleX` only clears a `SearchField`.
- **Moving around:** trailing `ChevronRight` opens a page in the same container, `ArrowUpRight` jumps elsewhere in the app, `ExternalLink` leaves `ren`, `Maximize2` opens a bigger view, leading `ChevronLeft` goes back, and `ArrowRightToLine` accepts a prediction on touch.
- **Chevrons:** a rotating `ChevronDown` opens a picker, fixed `ChevronUp` and `ChevronDown` step or reorder, and `GripVertical` drags to reorder.

A step shows an icon or a dot, never both. New brand logos go through `BrandFrame`. `ReasoningIcon` is the only hand-drawn gauge.

The position of a `DisclosureChevron` carries meaning: after the text for rows and list toggles, at the right edge pointing down for cards, and before the text for logs that people scan. Top-level timeline step headers, standalone step rows, interactive `StatusRow` controls, and collapsed sidebar sections always show it at rest because nothing else on the row marks that details can open. Quiet inner rows (such as expanded steps) show it only on hover or focus. Touch layouts always show it.
