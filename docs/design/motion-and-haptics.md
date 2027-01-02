# Motion and haptics

Use `/?design&specimen=motion` to judge timing, including reversal midway.

## Motion

- Animate pointer-opened rich panels, dialogs, sheets, panes, drill-ins, tooltips and timeline arrivals. Start fast, settle within 250ms and exit faster. Choices must be scannable on the first frame.
- Keep keyboard actions instant, including dismissal and media navigation. Return focus as closing starts. Keep cached switches, drafts, filters, disclosures, list edits, tab content and inline errors immediate.
- Mount closed before opening with `createEnterPhase`. Making a drawer inert on the first drag frame or an overlay inert during exit restyles the whole page. Use `aria-hidden` for the modal lock. Apply inert after settling or when Select All or Find could reach behind the dialog.
- Preserve velocity on interruption. With `createSpringSlot`, read the velocity returned by `stop()` before the next `play()`. A zero-length spring can call `onRest` synchronously. With direct `animateSpring`, declare the handle first and check `isRunning()` afterwards.
- Use critically damped `SPRING_CONTROL` travel for row hover and warm tips. Standalone controls light immediately and ease out. Touch and reduced motion get direct feedback.
- Use FLIP only for an explicit pin, move, reorder or attachment removal. Typing, sorting, collapsing and sync shouldn't send neighbors flying.
- Large surfaces and text-only ghost controls change fill on press. Solid, tonal, icon-only and unarmed confirmation buttons also scale. Keep swaps local to the control.
- Reduced motion removes travel, scale, shimmer and springs. Retain direct dragging and quiet opacity fades. Popovers and desktop dialogs exit immediately. Phone sheets can fade briefly. Reduced transparency changes materials independently.

## Haptics

The iOS shell requests haptics. Design for iPhone feedback and assume it may be absent on iPad or disabled in system settings. Name the accepted gesture with [haptic](../../src/lib/platform/platform.ts). Play it on acceptance so network latency never separates the tap and response. Keep server outcomes, failures and unsolicited events silent. Always provide another cue.

- `select` gives a selection tick for a changed switch, rail, choice or picker, a single reorder step or arming an action.
- `commit` gives light feedback when sending or queuing, using Send now, answering a prompt or finishing dictation.
- `record` gives medium feedback when the microphone opens.
- `confirm` gives medium feedback when stopping work, discarding dictation or completing a [confirmation](controls-and-dialogs.md#confirmations).

Navigation, opening, closing, underlined tabs, scrolling, dragging, typing, terminal keys, accepting suggestions, copying, reselecting and immediately reversible actions already have visual feedback.

Let shared controls play the cue once. Even the model picker rail ticks. Use silent `arm()` for a server-driven change. Reuse a native `HapticStyle` because a new strength needs a native build and older apps ignore it.
