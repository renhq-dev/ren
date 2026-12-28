# Keyboard and Focus

See [controls](controls-and-dialogs.md) for confirmation and tooltip behavior. Exercise `/?design&specimen=focus-rings` and `/?design&specimen=live-announcements`.

## Focus ownership

- **Single physical actuation and held-Enter safety:** one physical `Enter` must never trigger two decisions across request replacements, row removals, armed confirmations, form submissions, or terminal focus returns. Latch held keys until `keyup` with `ignoreHeldKey` and `blockRepeatedEnter` rather than time-based click debounces, and move focus to a neutral heading or group with `tabIndex={-1}` when a replacement prompt takes over.
- **Focus continuity and ownership:** track focus ownership across async pending, failure, row removal, and drill-back transitions (`focusHandoff.ts`, `createListFocusPreserve`, `createRailReturn`). Never let a native `disabled` toggle drop focus onto `document.body`: use `aria-disabled="true"` with an action guard (`BaseButton`) or restore focus to an owned neighbor or container, and remember `ArmedButton` clears `data-tooltip` while armed. Never steal focus if the user has already moved focus elsewhere.

## Widget choice

- Native `<textarea>` keeps its implicit textbox role — never add `role="combobox"`; announce suggestions politely instead.
- Search landmarks use the native `<search>` element with an `aria-label` and no redundant `role="search"` (`TimelineSearchBar`), baseline under the Chrome/Edge 121+, Firefox 128+, and Safari 17+ browser floor.
- Simple choice lists use `role="listbox"` wrapping only `option` and `group` descendants (never direct `role="alert"`, `ErrorBanner`, search chrome, or empty-state wrappers directly on `<Popover role="listbox">`).
- Action menus use `role="menu"` with an explicit non-empty `aria-label` or `aria-labelledby`, single roving `tabIndex` via `attachRovingTabIndex`, and nearest-edge scroll reveal (`reveal: true`). Attach `attachRovingTabIndex` reactively when a container's role can change dynamically rather than inside a one-shot JSX `ref`.
- Multi-part popovers containing tabs, search fields, or status chrome use `role="dialog"` with `aria-haspopup="dialog"` on the trigger.
- Menus and context menus opened from inside a modal use `portal="dialog"` so focus trapping and Escape layering stay inside the active dialog.
- Hierarchical file trees (`FileTree`) own each expanded branch `role="group"` from its folder `treeitem` via `aria-owns`.

## Modality and announcements

- Keep keyboard intent separate from pointer coarseness. A hardware keyboard on iPad needs instant overlays, focus entry and return. Touch shouldn't summon a software keyboard unnecessarily. Reset intent on pointer interaction and submit settlement.
- Guard handlers and intent trackers with `isImeKeyEvent` or `isImeComposing`. WebKit can report key code 229 during composition. Consume Escape one layer at a time. Dismiss a tooltip before an armed confirmation, then the active popover. Give the top dialog's drill-in a chance to step back before closing it.
- Use the pre-mounted polite region via `announcePolite`, copy feedback or `useArmAnnouncement`. Keep status and busy messages out of hidden subtrees. Never rely on a tooltip alone for critical information.

## Focus rings

Show focus instantly on `:focus-visible` or the containing composite. Preserve `--ring` contrast and a system Highlight fallback under forced colors.

- Give controls a 2px ring with 2px clearance in open space. Inset it where edges would collide or clip. Paint a single ring on a rounded wrapper when needed. Keep tab indicators clear and use a finer 1.5px ring for inline prose links.
- Text fields and search shells get one concentric inner stroke without layout shift. The floating composer keeps its quiet focused border and bevel so the glass rim survives.
- Frame a full-bleed `.focusPane` with a stationary `.focusFrame` above edge fades and inside rounded corners. Frame only the visible timeline between top bar and composer. Keep breathing room around bounded `.focusRegion` scrollers.

## Reading and non-drag alternatives

- Scrollable reading and warning containers expose named keyboard-focusable regions (`focusFrame`/`focusPane`, `focusRegion`, or `attachScrollFade` `focusLabel`).
- Floating chrome (`jumpBtn`, `FloatingNotice`, `TimelineSearchBar`) is accounted for in `--timeline-scroll-pad-top`, `--timeline-scroll-pad-bottom`, and `searchViewport()` so focused elements and search matches never scroll underneath overlays (WCAG 2.4.11).
- Widgets that capture `Tab` or `Escape` (such as live terminals) visibly disclose their exit chord (`Ctrl+Shift+Esc` or `F6`) while focused on fine pointers or whenever entered or used from a keyboard, including coarse-pointer devices with hardware keyboards (WCAG 2.1.2).
- Every drag gesture (list reorder, sidebar resize, sheet/notice dismiss, media viewer pan/zoom) pairs with both a keyboard path and a single-pointer alternative (WCAG 2.5.7).
