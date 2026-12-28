# Motion and Haptics

Animation timing, springs, hover glide, press and state-swap feedback, reduced-motion overrides, and iPhone haptics. Back to [DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md).

## Motion

Specimen: `/?design&specimen=motion`.

- Animate pointer-opened rich panels, dialogs, sheets, panes, drill-ins, tooltips and arriving timeline items. Keep cached switches, drafts, tab content, filters, disclosure height, list edits and inline errors instant.
- Menus and single-choice pickers open immediately with `instantOpen` so scanning can start on the first frame regardless of trigger. Close on selection with a short pointer fade. Keep command surfaces and keyboard actions instant, including overlay dismissal, pane toggles, drill-ins and media viewer navigation.
- **Speed:** pointer overlays start fast with no slow onset, settle under 250ms on open, and exit shorter than they enter.
- **Interruptible:** every animation can be reversed midway and keeps its velocity.
- **Focus:** a closing popover returns focus right away, not after its exit animation.
- **Entering:** `createEnterPhase` mounts closed and then opens. `@starting-style` is used only in `Disclosure.module.css`.
- **Modal lock:** use `aria-hidden` on `#root`. `inert` on an exiting overlay or on the first frame of a drawer restyles the whole page. Set `inert` only once a drawer or drag has settled, or for `⌘A` and `⌘F`, which would otherwise reach the page behind a dialog.
- **Springs** run in a `createSpringSlot`, which holds one animation at a time. `play()` stops the one before it, so read `stop()` first to keep its velocity. The slot also covers a zero-length spring, which calls `onRest` before `play()` returns. A direct `animateSpring` call has to handle that itself: declare the handle before the call, and check `isRunning()` afterwards. Keep `requestAnimationFrame` for scrolling, drags, and pointer tracking.
- Sidebars, switcher rows, menus and warm tooltips share critically damped `SPRING_CONTROL` travel. Fall back to direct row feedback for reduced motion or touch. Standalone controls illuminate immediately on hover and ease out over `--dur-press`.
- **Reordering and chip removal:** FLIP (`captureRects` / `playFlip`) runs only for a pin, move, reorder, or `ComposerAttachments` `FileChip` removal the user made, never for typing, sorting, collapsing, or syncing.
- Large surfaces and text-only ghost buttons change fill on press. Solid, tonal, icon-only and unarmed confirmation buttons also scale. Keep control state swaps local to the control. Crossfade with `--swap-scale` and `--swap-blur`, dropping blur on glass and both effects under reduced motion. Status text updates immediately.
- **Reduced motion** removes travel, scale, shimmer, and springs, keeping opacity fades and direct dragging; popovers and desktop dialogs exit immediately rather than fading out (phone sheets still fade briefly), regardless of Web Animations API support. **Reduced transparency** only makes materials opaque.
- **Compositing:** no `will-change: opacity` above an element with `backdrop-filter`.

## Haptics

Haptics play only in the iPhone app. Code names the moment with `haptic()` (`src/lib/platform/platform.ts`), which picks the strength:

| Moment | Strength | When |
| --- | --- | --- |
| `select` | selection tick | a switch, toggle, rail, choice, or picker changes a value, a row moves one step, or an action arms |
| `commit` | light | the user hands something over: a message sent or queued, `Send now`, an answer to a prompt, or a finished dictation |
| `record` | medium | the microphone opens |
| `confirm` | medium | work stops, a dictation is discarded, or an action takes effect after its [confirmation](controls-and-dialogs.md#confirmations) |

- **On the press:** play it when the tap is accepted, not when the server answers. Results, failures, and anything the user didn't start stay silent, for the same reason `ren` has no notifications.
- **Silent:** navigating, opening and closing, `Tabs underline`, scrolling, dragging, typing, terminal keys, accepting a text suggestion, copying, picking the current value again, and immediate actions that can be undone. The screen already answers those.
- Let shared controls own feedback. Don't repeat it in their handlers. Every rail ticks, even in `ModelPickerBody`. If a server response arms an action, call the silent `arm()`.
- **Never the only cue:** the iPad, the Mac, and the browser have none, and people can turn them off in iOS.
- **Adding a moment:** reuse a strength the shell already accepts (`HapticStyle` in `src-tauri/src/native.rs`). A new one needs a native build, and older apps ignore it.
