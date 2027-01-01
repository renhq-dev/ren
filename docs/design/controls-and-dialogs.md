# Controls, Dialogs, Status, and Tooltips

See the [design system](../DESIGN_SYSTEM.md#choosing-a-primitive) for primitive selection and [keyboard and focus](keyboard-and-focus.md) for widget roles, focus return and held keys.

## Status and Waiting

- Use `<StatusDot pulse="live" />` for work that continues by itself, `Spinner` for a short wait the user initiated and `StatusDot` for standalone indicators. Recording can pulse. Don't double up for one state. Stop spinning when it's the user's turn. Label a signal only if its surroundings don't name it.
- A circular dot on an icon always means background work. Use a cutout `IconBadge` mark for attention, waiting, failure or an update. Indicate occupied controls through their own shape and ink, such as the lit terminal cursor. Badge a host only when it needs attention.
- Both sidebars share `THREAD_STATUS_INK` and `StateGlyph`. Keep one badge anchor across states so the mark never moves.
- **Reversible preferences** apply at once, and roll back with a notice on failure.
- **Round trips** show `pending` on the pressed `Button`, or `BusyLabel` on other controls. Disabling alone isn't enough feedback. Disable only the siblings that conflict.
- Lock dismissal during a dialog-owned write. Menus remain dismissible. Report late failures through `reportActionFailure`, keeping distinct failures in order until dismissed. Floating notices swipe up to dismiss and resist downward drags.
- Delay pending feedback. If the spinner appears, hold it briefly before swapping in the inline result. Never slow down fast responses or cover newly arrived pane content. Keep a stalled `LoadingPane` centered when adding its caption below, and move the accessible label to the caption. Center `InlineLoading` in both axes. For a single line use a centered inline-flex spinner slot.

### Host connectivity

1. Announce once in the single top-layer global notice host above dialogs and backdrops, anchored in the stage's notice spot. Prioritize the primary connection, then the active foreground surface's remote host, then action failures. Suppress the offline pill on Settings → Hosts or when an empty pane explains the disconnect in a `MessagePane`.
2. Keep ambient status on the host identity. Update the existing glyph, dot or retry time in place. Sections never add an offline banner or repeat a host tag.
3. Keep cached rows and counts in place. Guard mutations immediately with focusable `aria-disabled` controls and a tooltip identifying the primary or peer disconnect. After the shared reconnect delay, freeze clocks, motion and live emphasis together. Respect the minimum visible time on recovery. Reserve error and retry controls for genuine failures.

## Confirmations

Choose the least disruptive confirmation that protects the user.

- Reversible or urgent actions happen immediately, including stopping a thread and discarding dictation.
- Arm in place with `createArmConfirm` and `ArmedButton`. A tap reveals and announces `Confirm <verb>`, hides the tooltip and starts a short expiry. Never require a hold or let one held key confirm twice. Inline danger stays soft through the icon-to-label change.
- For unsaved edits reveal a strip in `DialogFooter` without changing its height. Escape keeps editing.
- For rewind and archive or removal with warnings, use an opaque dialog with one filled danger callout. Use a solid destructive primary here and in the footer strip so destructive confirmation carries the same weight as a normal primary.

## Controls and Dialogs

### Buttons and rows

- Active toggles and picker triggers can use accent or warning tones. Secondary buttons carry an edge and ghost buttons stay borderless. Promote creation actions on empty screens. Keep retry and recovery secondary. When setup is blocked, name one action that fixes it. Disabled primaries turn neutral unless busy.
- Keep icon-only `CopyButton` actions permanently in flow, quiet at rest and brighter on row hover or focus. Never cover text or replace status to fit one. Use `BaseButton` for a monospace copy target such as a branch or commit ID. Reserve `Pill` for passive tags and counts. A muted pill has an outline.
- Keep reference keycaps visible on touch. Hide interactive `ShortcutHint` hints without hover. Use plain sans hints for suggestions. Brighten keycaps on active rows.
- Use medium `FileChip` for drafts and sent files and the small size for the queue. Keep open and remove actions separate and keyboard accessible.
- A quiet row acts as one button. A navigation row also shows a trailing arrow. Static information rows keep selectable values and permanent, focusable utility controls. Move secondary actions into an overflow menu on phones. Never nest controls inside a row button.
- Align diff counts and the primary label on line one. Indent secondary metrics beneath the label and collapse to one line when clean. On clickable rows [hover actions](typography-and-layout.md#spacing-and-layout) share the trailing slot, but armed confirmation pills move back into flow.
- **No dead gaps:** in a stacked list, each clickable row extends its `::after` by half the gap, so the pointer never falls between rows. Sibling actions sit above it with `z-index: 1`.
- Selected rails use `--bg-active` and get an edge only on glass or active vibrancy. On an inactive window soften selection to `--bg-hover` and drop the edge. Popover rows have larger corners and no edge shadow.

### Settings

- Keep the intro and cross-link outside section cards. Let `.groupCard` own insets, separators and hover fill. Keep leading icons secondary to titles. Tighten read-only reference rows and center an empty message without a card.
- Use `HeaderAddButton` for things people create. Keep it visible while disconnected and icon-only on phones. Add catalog choices and entries within a subsection from the last row of their card.
- Use [the appropriate list](../DESIGN_SYSTEM.md#choosing-a-primitive) inside the card. Give long facts such as paths a full row. Keep single facts inline and a schedule's prompt above its facts without a label.
- Separate editorial bodies, asides, footers and attached lists by tonal fill. Bring back hairlines at higher contrast. Align mixed-size title text on the baseline.
- **Settings forms** put the label above the field and help below it, tied with `aria-describedby`, inside the shared `.form` padding. Only a live preview, such as a schedule's next run, sits beside a label. Side labels belong only to the compact location picker, where height is scarce.
- Turn off autocorrect, autocomplete and spellcheck for technical values, credentials, secret replies and search. Keep OS correction for natural language. Match `enterkeyhint` to the action, including search, navigation and sending. The composer inserts a newline. Omit hints on non-submitting fields and ordinary multiline text.
- Switches and pickers apply immediately. Loose fields reveal Discard and Save only when dirty. Object editors keep a footer and guard unsaved edits on Cancel.
- **Reorderable rows** use `ReorderRow`. The row is a fixed slot, and only its content and hairline move, so the hover fill and the card's corners stay put. Edit mode adds a leading `GripVertical` drag handle alongside `ReorderControls`.

### Dialogs and navigation

- **Dialog actions** live in four places: the header's right side (two at most), the pinned `DialogFooter`, inside a `.groupCard` row, or below the section card. In the footer, a destructive action goes on the left, and `Cancel` and the primary action on the right.
- **Dialog headers** use `DialogHeader`. Its buttons are centered vertically, also beside a two-line title, where their gap to the top edge is wider than the one to the side (`--dialog-corner-inset`). Don't pin them to the corner. Inline title-and-meta groups align on `baseline`.
- Use `ReadingDialog` for content opened from a thread. Keep the shared height and vary the width. A small `ReadingHeader` names the content. Actions, places and split windows keep the larger title. Match the timeline's recessed code pane and raised visual canvas.
- Phone sheets reach past the physical bottom with `--sheet-overshoot`. Give the home indicator clearance exactly once. `DialogFooter` absorbs `--sheet-safe-bottom`. Scrollers above pinned footers, terminal keybars and active peek prompts stop at the hairline. Only bottommost scrollers add the safe inset to their inner scroll padding. The inset collapses when the keyboard opens.
- Keep popovers single-level, without forms or a close button. Name things in `NameDialog`. Associate async save failures with the input via `aria-describedby` and reserve `aria-invalid` for validation.
- Use `DialogTrail` with `useTrailStep` and `usePageCloseGuard` for trailing-chevron navigation. Stay inside the dialog and step back on Escape. On phones, step through Git files in display order by pathname. Return to the list if the file disappears and restore focus on back.
- Route explicit attention jumps to the child that needs input. Ordinary clicks select the clicked row. Keep thread actions in `ThreadActions`. Put Back in `ThreadTitleMenu`. Hide a parent return when the right sidebar is docked (where `Started by` links back), but always show one-shot link and peek returns.
- Show model, harness and account in Settings. Compact triggers omit the harness unless `shouldShowHarnessPrefix` requires it. Ambient lists show just the icon. Show Default only for multiple enabled accounts and host tags only outside the host's own context with peers configured.
- Use `bindOverlay` for Escape and outside clicks. Let `DialogBackdrop` maintain one scrim across replacements and stacks, above inert lower dialogs. Never coordinate scrims between callers.
- Keep error explanations readable and technical details selectable in `DiagnosticBlock`. Use neutral diagnostics beneath a card or pane title. Reserve danger diagnostics for standalone errors.
- Allow nested vertical step and tool scrollers to chain back to the timeline at their edges. Contain scrolling in sidebars, dialogs and popovers. Restrict `wheelPassthroughRef` to macOS drag bands and the pointer-blocking frosted stage header sibling (never on scrollers or their ancestors). JS wheel locks and non-passive listeners on scrollers break native momentum.

## Collapsed Lists

A toggle costs a row. Only collapse a list, show an overflow button, or fold a gap when it hides at least two items (`shouldCollapseList` in `src/lib/collapsibleList.ts`).

- Append a single peer to its list without a divider. Use `partitionCollapsibleList` for secondary groups and `effectiveVisibleLimit` for local pagination.
- Keep a distinct status such as Completed or Inactive under a muted, static heading with the row visible. Omit the count and chevron.
- Decide when pinning the list ([Stable Click Targets](#stable-click-targets)). Reapply the threshold to search results.

Detail disclosures, user-managed folders and sections, decks with a visible front item, and remote pagination with an unknown remaining count are outside this rule. Start card and row detail disclosures collapsed by default, keep them [zero-CLS](typography-and-layout.md#spacing-and-layout), and never auto-collapse a card a user already opened or while pointer or focus is inside its container.

## Stable Click Targets

Never move a target under a pointer or keyboard focus.

- Freeze menus, pickers and switchers on open with `createStableOrder` or `createOpenSnapshot`. Update metadata in place. Avoid insertions or removals that shift targets. Track selection by stable key and render with `<Keyed>`.
- Sort management lists by durable keys such as name or user order. Pin status groups for the session. Don't let polling, toggles or new banners move existing actions.
- Preserve concurrent upload order. A late autocomplete probe must never prepend a submit action above suggestions.
- Only the left sidebar's live thread list reorders continuously. Protect the selected row in attention sort. Pause inspector and diff reorders while hovered or focused. Freeze a popover inspector on open.

## Tooltips

Use `data-tooltip` and `TooltipHost`, including in rendered Markdown. Avoid native title tooltips.

- Explain icon-only actions, unstated status, blocked controls, relative dates and clipped identifiers. Skip visible labels, home-path expansion and per-row paths inside dropdowns. Use overflow-only text or detail when a clipped control also needs an action label.
- Keep the first line to a verb, noun or full value. Put state, current value or a second action in the detail. Omit periods and shortcuts. Move long descriptions into a two-line preview or a detail view.
- Make accessible labels specific (`Remove foo.png`) and tooltips short (`Remove`). For panes use `Toggle <pane>` and name the actual action in the accessible label. Hide redundant tips while a popup is open or a confirmation armed.
- Keep blocked controls reachable with `BaseButton` and guarded `aria-disabled`. Never leave critical information only on a non-focusable target.
- Tooltips and link previews must remain hoverable without intercepting clicks or WebKit scroll latching. Keep `pointer-events: none` and track the bubble and transit area at document level. Retain while focused or hovered. Consume Escape before underlying overlays.
- Dismiss on scroll or wheel and suppress reopening until scrolling settles. Warm instant-open applies to compact controls and links. Overflow rows always wait the full hover delay.
