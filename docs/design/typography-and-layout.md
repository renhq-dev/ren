# Typography, layout and icons

Compare `/?design&specimen=type-scale`, `/?design&specimen=turn-rhythm` and `/?design&specimen=concentric-radii` with a live thread.

## Typography

Use base type for conversation and small type for chrome, including work and status. Give multiline descriptions more leading. Scale inline monospace to match surrounding sans optically. Keep standalone code small.

- Reserve the strongest weight for titles, headings and emphasis. Medium weight distinguishes actions, selections and fact values. Use `--surface-muted-ink` on changing fills. Keep placeholders visibly quieter than entered text.
- Limit prose to `--column-max-w` and wide UI descriptions to `--measure-ui` (60ch) without narrowing controls. Balance headings and use `--text-sm-prose-leading` with pretty wrapping for multiline UI prose. Leave message wrapping alone so lines don't reflow when a turn ends.
- In Markdown give third-level headings primary ink to outrank bold lead-ins. Step deeper headings back to secondary. Use quiet list markers and a straight neutral rule beside quotes. Keep inline code and slash commands unboxed.
- Use tabular numerals for times, metrics and tables. Pass `aligned` with a shared `--diff-del-col` width to `DiffCounts` in multi-row file lists. Preserve column alignment, bottom-align headers and align body cells on the baseline. Use `—` for unknown table values and omit absent optional facts.
- Prose links use accent even for code labels. Pair a wash and underline on hover or press. Underline at rest in high contrast. Ordinary links rely on ink and destination marks.
- Keep marks with their labels. Lead files with a file-kind glyph, directories with `Folder` and thread mentions with one `@`. End web links with `ExternalLink`. Skip marks on linked images, anchors and email.
- Shorten a value before its title. Preserve the current breadcrumb. [MiddleTruncate](../../src/components/ui/MiddleTruncate.tsx) isolates bidi runs, keeps both ends of paths, branches and filenames, locks width during hover and preserves the full value for selection, copy, tooltips and screen readers. Protect technical identifiers and diagnostics from browser translation, and wrap dynamic user-named titles, hosts, projects and peers in `<bdi>`. Keep buttons non-selectable in reset.css.

## Spacing and layout

**Reading rhythm.** Keep adjacent work rows close, leave more space between blocks and the largest gap before a user message. Match the live status slot and final footer height and gap so completion doesn't move the turn.

Make Markdown gaps depend only on preceding content. Use collapsing margins across segment boundaries so a new segment doesn't move existing text. Reserve two digits for ordered lists and indent only the item that needs a third.

**Optical centering.** Divide open space 47/53 above and below the focal element with `--optical-center-top` and `--optical-center-bottom`. Use this for drafts, setup, empty panes, splash and loading states. Keep the spinner centered when its caption appears below it.

**Alignment.** Try proximity, then whitespace, then a hairline. Give highlights breathing room beside dividers. Add padding to the inner radius for concentric outer corners. Align filled controls by their edges and outset borderless icons so the ink lines up.

Center leading sidebar icons in `--sidebar-icon-slot`. Align icons and status dots with the first text line on wrapping status, callouts and expandable rows using an explicit `firstLineIcon` slot wrapper rather than `> :first-child { height: 1lh }`. In Settings center them vertically across the full row. Avoid per-glyph nudges.

**Touch.** Width determines sizing. Below 768px use 44px targets and 56px Settings rows. Expanded steps use contiguous 36px rows. Turn footer targets are 40px wide with 8px before the timestamp. Use input capability for hover and keyboard behavior.

**Hover.** Give each trailing slot one owner and never reserve empty resting width beside visible badges, metrics or labels. On rows with hover actions, omit redundant provenance, move essential metadata to line 2 or swap in-slot only for passive clues. Never hide nav arrows in-flow at `opacity: 0`: keep them quiet in `--text-muted` or mobile-only drill-in. Pre-mount a no-op `mask-image` at rest, disable `pointer-events` on hidden transparent actions and keep static utilities, copy buttons and touch actions in flow ([first-tap behavior](webkit-traps.md)).

**Disclosures.** Keep the summary stationary. Preserve line count, padding and trailing controls. Rotate the chevron in place and give the expanding body its own top spacing.

**Scroll fades.** Use `attachScrollFade` for bounded scrollers and `attachEdgeFade` for steps and framed timelines. Clip overbleed before it hits the hairline. Without a footer, add the safe inset beyond the ramp as a transparent floor and collapse it proportionally near scroll end.

## Icons

Inspect `/?design&specimen=thread-status` and `/?design&specimen=brand-marks`. Preserve one meaning per mark.

- Distinguish a worktree (`FolderTree`), main checkout (`FolderGit2`), directory (`Folder`), branch (`GitBranch`), changes (`GitCompareArrows`) and unpushed commit (`CloudUpload`).
- Use `Split` for a fork, `Workflow` for a subagent, `BellOff` for muted updates, `Eye` for a PR watch and `Play` for an interactive visual. A step gets one icon or dot.
- Use `SquareCode` for harnesses, `KeyRound` for API keys, `CircleUser` for subscription accounts and `ArrowRightLeft` for a staged harness switch.
- Fill the stop square so it can't read as a checkbox. Distinguish failure (`CircleExclamationPoint`) from warning (`TriangleExclamationPoint`). Reserve filled `CircleX` for clearing search. Use `X` to dismiss.
- A trailing `ChevronRight` opens a page in place. `ArrowUpRight` jumps elsewhere inside ren. `ExternalLink` leaves the app. A rotating chevron opens a picker. Fixed chevrons step or reorder.

Place disclosure chevrons after a row label, at the far edge of cards and before scannable log text. Keep them visible when they're the only clue that details open, including top-level steps and collapsed sidebar sections. Quiet inner rows can reveal on hover or focus. Always show them on touch.
