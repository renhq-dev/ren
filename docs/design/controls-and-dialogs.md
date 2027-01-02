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

- Put at most two actions in the header, centered vertically even alongside two lines and matched to `--dialog-close-size` when sitting beside close. Keep the top inset wider than the side inset. Put contextual actions in or below the card. In a pinned footer put destruction on the left, Cancel and primary on the right.
- Give reading views a quiet header and consistent height. Vary width by content. Match recessed code and raised visuals in the timeline. Use larger titles for actions, places and split views.
- Give the home indicator clearance once. `DialogFooter` absorbs `--sheet-safe-bottom`. Scrollers above footers, keybars and peek prompts stop at the hairline. Only bottommost scrollers add the inset to inner scroll padding. Collapse it when the keyboard opens.
- Use `NameDialog` for naming. Associate a failed save with the field and reserve `aria-invalid` for validation. Keep technical detail selectable in `DiagnosticBlock`. Use danger only for standalone errors.
- Use `DialogTrail` for same-dialog navigation. Escape steps back. In Git on phones, step through files in display order by pathname. Return to the list if a file disappears and restore focus on back.
- Attention jumps go to the child needing input. Ordinary clicks select the clicked row. Keep Back in `ThreadTitleMenu`. A docked right sidebar already has Started by, but one-shot link and peek returns always remain available.
- Show model, harness and account in Settings. Follow `shouldShowHarnessPrefix` on compact triggers. Show Default only with multiple enabled accounts.
- Keep single-host sessions silent except for orphaned remote targets. Prefer custom label, then daemon hostname, then normalized target (`formatHostTargetLabel`), keeping the raw target in tooltips and `Settings › Hosts`. Use `HostTag` (`compact` / `default` / `wide`, `min-width: 56px`, `MiddleTruncate`) for anchor provenance, mixed remote lists and cross-host exceptions; omit it where a visible host picker, rail or group header already scopes the view unless the host is degraded. Swap the fixed leading icon slot on `HostTag` and `HostGlyph` with 1:1 6-state parity (`online`, `connecting`, `retrying`, `offline`, `error`, `disabled`) and keep hoverable tags alongside row actions instead of hiding them on hover.
- Let nested step and tool scrollers chain to the timeline. Contain sidebars, dialogs and popovers. Restrict `wheelPassthroughRef` to macOS drag bands and the frosted header sibling. On scrollers or ancestors it breaks native momentum.

## Collapsed lists

A toggle costs a row. Collapse only when it hides at least two items. Append a single peer without a divider. Keep distinct states such as Completed under a muted static heading without count or chevron. Apply the threshold when pinning a list and again on search.

This excludes detail disclosures, user-managed sections, decks with a visible front item and pagination with an unknown remainder. Start details closed. Never auto-collapse a user-opened card or one containing pointer or focus.

## Stable click targets

Freeze menus, pickers and switchers on open with `createStableOrder` or `createOpenSnapshot`. Update metadata in place and select by stable key. Preserve concurrent upload order. A late autocomplete result must never insert a submit action above a suggestion.

Use a durable sort for management lists and pin status groups for the session. Only the left sidebar's live thread list reorders continuously. Protect the selected row in attention sort. Pause inspector and diff reorders during hover or focus. Freeze the popover inspector on open.

## Tooltips

Explain icon actions, unstated status, blocked controls, relative dates and clipped identifiers. Skip visible labels, home expansion and per-row dropdown paths. Keep the first line to an action or value and use detail for state or a second action. Omit periods and shortcuts.

Keep accessible labels specific (`Remove foo.png`) and tips short (`Remove`). For panes use `Toggle <pane>` in the tip and name the actual action for assistive technology. Hide redundant tips during confirmation or an open popup.

Keep tips and previews hoverable without intercepting clicks or WebKit scroll latching. Track the bubble and transit area at document level with pointer events disabled on the bubble. Suppress reopening until scrolling settles. Warm compact controls and links can open instantly. Overflow rows always wait.
