# Controls and dialogs

See [primitive choices](../DESIGN_SYSTEM.md#choosing-a-primitive) and [keyboard behavior](keyboard-and-focus.md).

## Status and waiting

- A pulsing dot means work continues on its own. A spinner acknowledges a short wait the user started. Stop it when the user needs to act. Use one signal per state and label it only if the surroundings don't.
- A dot on an icon means background work. Use a cutout `IconBadge` for attention, waiting, failure or an update. Keep the badge anchored across states. Show occupancy through the control itself, as with the lit terminal cursor. Badge hosts only for attention.
- Apply reversible preferences immediately and roll back with a notice on failure. For round trips show pending feedback on the pressed control. Disable only conflicting siblings.
- Delay the spinner and hold it briefly once visible. Fast results should feel instant. Never cover newly arrived content. Add a slow caption below a stationary loader and transfer the accessible label to the caption.
- Lock dismissal during a dialog-owned write. Menus stay dismissible. Send late failures to `reportActionFailure` so distinct failures remain in order until dismissed.

### Host connectivity

Keep cached rows and counts visible. Guard writes immediately and explain the affected host on the focusable control. After the reconnect delay freeze clocks, motion and live emphasis together. Respect minimum visible time on recovery. Reserve error and retry controls for genuine failures.

Announce once above dialogs, prioritizing primary connectivity, then the foreground peer, then action failures. Let [the active modal](../ARCHITECTURE.md#state) suppress duplicate notices on `Settings › Hosts` or when an empty pane explains the disconnect. Update ambient status on the host glyph or retry time in place.

## Confirmations

Choose the least disruptive protection that fits the consequence.

1. Act immediately for reversible or urgent actions, including stopping a thread and discarding dictation.
2. Arm a compact destructive action in place. Reveal and announce `Confirm <verb>` briefly. Keep danger soft through the icon-to-label change. Never require a hold or let a held key confirm twice.
3. For unsaved edits, reveal a strip within the existing footer height. Escape keeps editing.
4. For rewind or an archive or removal with warnings, use an opaque dialog with one filled danger callout. Give the destructive primary the same solid weight here and in the footer strip as any primary action.

## Buttons and rows

Promote creation on empty screens using `PaneAction` inside `MessagePane`. Keep retry secondary. If setup is blocked, name one action that fixes it. Disabled primaries turn neutral unless busy. Give secondary buttons an edge and keep ghost buttons borderless. Use `ButtonLink` for link-styled buttons and `external` on external-URL buttons so destination marks stay consistent.

- A quiet clickable row acts as one button. Add a trailing arrow for navigation. Keep sibling actions independent and move secondary ones into overflow on phones. Extend the hit area halfway across a stacked gap and layer adjacent actions above it.
- Preserve selectable values and permanent utilities on static rows. Keep copy buttons quiet but in flow. Use a monospace copy target for a branch or commit ID. Reserve pills for passive tags and counts.
- Align diff counts with the primary label. Indent secondary metrics below it and collapse to one line when clean. [Hover actions](typography-and-layout.md#spacing-and-layout) share the trailing slot. Return armed pills to flow.
- Keep reference keycaps on touch but hide interactive shortcut hints without hover. Use plain sans hints for suggestions. Keep file open and remove actions independently reachable.

## Settings

- Keep introductions and cross-links outside cards (`EditorialSplitCard` `asideFooter` for split cards). Let the card own insets, separators and hover fill, and keep trailing `.state` values vertically centered beside chevrons as direct `.row` siblings. Give long paths a full row. Keep a single fact inline and a schedule prompt above its facts without a label.
- Use `HeaderAddButton` for user-created objects. Keep it visible offline and a peer ghost `xs` icon button on phones. Add catalog choices and subsection entries from the card's last row.
- Put labels above fields and help below, associated through `aria-describedby`. Only live previews belong beside a label. Side labels save height in the compact location picker.
- Preserve correction for natural language. Disable correction, completion and spelling for technical values, credentials, secret replies and search. Set explicit `type`, `name`, `enterkeyhint` and password `autocomplete` on text inputs. Match the return key to the action. The composer inserts a newline.
- Use `OfflinePane` for offline Settings views and pair warning or danger meter percentages with a non-color status icon (`TriangleExclamationPoint` or `CircleExclamationPoint`). Hide empty `ChoiceRow` card bodies.
- Switches and pickers apply immediately. Loose fields reveal Discard and Save only when dirty. Object editors keep a footer and guard unsaved edits on Cancel.
- During reorder, keep the row slot and hover fill fixed. Move content and hairline together so the card corners stay put. Pair the drag handle with step controls.

## Dialogs and navigation

- Put at most two header actions, vertically centered and matched to `--dialog-close-size` beside close, with top inset wider than side inset. Put contextual actions in or below the card, and in a pinned footer put destruction left with Cancel and primary right.
- Overlay dismissal has three tiers: modals (`Dialog`, sheets, mobile drawer) dim, trap focus and absorb taps; popovers (`Popover`, `MenuPopover`) absorb taps with a transparent backdrop (subtle phone scrim on large panels like right sidebar) while keeping Tab exit and Escape; passthrough layers (`SuggestionPopover` with `backdrop="none"`, `TimelineSearchBar`, dictation) have no backdrop.
- Give reading views a quiet header and steady height, varying width by content. Match recessed code and raised visuals in the timeline; use larger titles for actions, places and split views.
- Clear the home indicator once (`DialogFooter` absorbs `--sheet-safe-bottom`). Scrollers above footers, keybars and peek prompts stop at the hairline; only bottommost scrollers add the inset and collapse it when the keyboard opens.
- Use `NameDialog` for naming; associate failed saves with the field and reserve `aria-invalid` for validation. Keep technical detail selectable in `DiagnosticBlock`, and use danger only for standalone errors.
- Use `DialogTrail` for same-dialog navigation (Escape steps back). In Git on phones, step through files by pathname, return to the list if a file disappears and restore focus on back.
- Attention jumps open the child needing input; ordinary clicks select the row. Keep Back in `ThreadTitleMenu`; a docked right sidebar has Started by, while one-shot link and peek returns stay available.
- Show model, harness and account in Settings, following `shouldShowHarnessPrefix` on compact triggers and showing Default only with multiple enabled accounts.
- Hide host tags in single-host sessions except orphaned remote targets. Prefer custom label, daemon hostname, then `formatHostTargetLabel`, keeping raw targets in tooltips and Settings › Hosts.
- Use `HostTag` for remote anchors, mixed lists and cross-host exceptions; skip it when a visible picker, rail or group header identifies a healthy host. Keep tags hoverable beside row actions, use `MiddleTruncate` (56px minimum) and match `HostTag`/`HostGlyph` fixed-slot status signals.
- Chain nested step and tool scrollers to the timeline; contain sidebars, dialogs and popovers. Restrict `wheelPassthroughRef` to macOS drag bands and the frosted header sibling (it breaks momentum on scrollers).

## Collapsed lists

A toggle costs a row: collapse only when hiding at least two items, appending a single peer without a divider. Keep distinct states like Completed under a muted static heading without count or chevron, and apply the threshold on pin and search.

This excludes detail disclosures, user-managed sections, visible-front decks and pagination with an unknown remainder. Start details closed and never auto-collapse a user-opened card or one containing pointer or focus.

## Stable click targets

Freeze menus, pickers and switchers on open with `createStableOrder` or `createOpenSnapshot`. Update metadata in place, select by stable key, preserve upload order and never let a late autocomplete insert a submit action above a suggestion.

Use durable sort for management lists and pin status groups for the session. Only the left sidebar live thread list reorders continuously; protect the selected row in attention sort, pause inspector/diff reorders during hover or focus and freeze the popover inspector on open.

## Tooltips

Explain icon actions, unstated status, blocked controls, relative dates and clipped identifiers; skip visible labels, home expansion and per-row dropdown paths. Keep the first line to an action or value, use detail for state or a second action and omit periods and shortcuts.

Keep accessible labels specific (`Remove foo.png`) and tips short (`Remove`). For panes use `Toggle <pane>` in the tip and name the actual action for assistive technology; hide redundant tips during confirmation or an open popup.

Keep tips and previews hoverable without intercepting clicks or WebKit scroll latching: track the bubble and transit area at document level with pointer events disabled on the bubble, suppress reopening until scrolling settles, open warm compact controls/links instantly and delay overflow rows.
