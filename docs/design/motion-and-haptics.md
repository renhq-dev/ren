# Motion and Haptics

Animation timing, springs, hover glide, press and state-swap feedback, reduced-motion overrides, and iPhone haptics. Back to [DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md).

## Motion

Specimens: `/?design&specimen=springs`, `/?design&specimen=hover-glide-ab`, `/?design&specimen=asymmetric-hover-and-press`, `/?design&specimen=state-swap-blur-ab`, `/?design&specimen=flip-reorder`.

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

Specimen: `/?design&specimen=haptics`.

Haptics play only in the iPhone app. Code names the moment with `haptic()` (`src/lib/platform/platform.ts`), which picks the strength:

| Moment | Strength | When |
| --- | --- | --- |
| `select` | selection tick | a switch, toggle, rail, choice, or picker changes a value, a row moves one step, or an action arms |
| `commit` | light | the user hands something over: a message sent or queued, `Send now`, an answer to a prompt, or a finished dictation |
| `record` | medium | the microphone opens |
| `confirm` | medium | work stops, a dictation is discarded, or an action takes effect after its [confirmation](controls-and-dialogs.md#confirmations) |

- **On the press:** play it when the tap is accepted, not when the server answers. Results, failures, and anything the user didn't start stay silent, for the same reason `ren` has no notifications.
- **Silent:** navigating, opening and closing, `Tabs underline`, scrolling, dragging, typing, terminal keys, accepting a text suggestion, copying, picking the current value again, and immediate actions that can be undone. The screen already answers those.
- **Shared controls play their own:** `Switch`, `Tabs rail`, `ChoiceRow`, `Select`, `PickerOption`, `FolderMenuRows`, `ReorderControls`, `createArmConfirm`, and the `DialogFooter` strip. Don't add a second one in their handlers. A rail ticks even where it only browses, in `ModelPickerBody`, so every rail feels the same. When the server's answer arms an action, use `arm()`, which is silent, instead of `press()`.
- **Never the only cue:** the iPad, the Mac, and the browser have none, and people can turn them off in iOS.
- **Adding a moment:** reuse a strength the shell already accepts (`HapticStyle` in `src-tauri/src/native.rs`). A new one needs a native build, and older apps ignore it.
