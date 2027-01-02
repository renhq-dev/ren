# Upstream workarounds

## Where each note goes

Track browser, tool, dependency and harness workarounds here, including patches, package extensions and repackaged dependencies. Fix defects in the [Paseo fork](../packages/daemon/UPSTREAM_GUIDE.md) directly and record differences in its [ledger](../packages/daemon/UPSTREAM.md). Keep authoring advice in [WebKit traps](design/webkit-traps.md) and limits without a workaround under [Known limits](#known-limits).

## Entry format

Update the entry with the code. Start **Symptom** with the package name for [repackaged dependencies](../scripts/pack.mjs). On upgrade, check **Removable when** across the browser floor or supported versions. Remove the workaround, guard and entry together once the condition holds.

```md
### Short name

- **Symptom:** what breaks, and the versions affected
- **Upstream:** issue link or fixing release, or `none linked`
- **Workaround:** what `ren` does instead
- **Files:** full repo paths
- **Guard:** the test that fails without the workaround, or `none`
- **Removable when:** a condition someone can check
```

## WebKit

### Idle WebContent recycling on macOS

- **Symptom:** On macOS 27.3.1, long-lived WebContent processes accumulate anonymous 512 KiB regions. Reloading in the same process leaves the footprint elevated.
- **Upstream:** none linked
- **Workaround:** After 15 minutes without focus, the shell checks for a WebContent footprint of at least 180 MiB. It requires a reachable pinned server and an idle page, then uses guarded WebKit selectors to replace the process at most once an hour. Recovery keeps the live thread URL because WebKit can lose history changes during termination. File input, drop, paste or draft restoration can leave attachments in other threads, so the shell skips recycling that document when it detects those paths.
- **Files:** `src-tauri/src/idle.rs`, `src-tauri/src/idle.js`, `src-tauri/src/webcontent.rs`, `src-tauri/src/macos.rs`, `src-tauri/src/recovery.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/contract_tests.rs`
- **Guard:** The idle and recovery tests in `src-tauri/src/idle.rs` and the unsafe confinement test in `src-tauri/src/contract_tests.rs`
- **Removable when:** WebContent on every supported macOS version releases the anonymous regions or maintains a stable footprint over a day of use.

### Composer caret after refocus

- **Symptom:** WebKit 27.2 reports a caret at zero during textarea focus and restores the prior selection after the handler returns. Reading it immediately loses a pending slash trigger.
- **Upstream:** none linked
- **Workaround:** When resuming pending skill suggestions, read the selection in a microtask after focus returns to the same composer.
- **Files:** `src/components/composer/ComposerInput.tsx`
- **Guard:** `src/components/composer/ComposerInput.test.tsx`
- **Removable when:** Every supported WebKit version reports the restored textarea selection inside the focus handler.

### Native keyboard flight

- **Symptom:** On iOS and iPadOS, WKWebView scrolls and resizes out of step with the keyboard spring, and animating `#root` height re-lays out every frame. While an ancestor's `translate` animates on the GPU, the native caret rides at a wrong offset, then snaps into place.
- **Upstream:** none linked
- **Workaround:** Native iOS switches to `interactive-widget=overlays-content` and keeps WebKit’s observers. Web and PWA retain `resizes-content`. The shell filters rotation artifacts, probes UIKit’s spring with bare animation options and reuses it on animated revisions. `keyboard.js` publishes `--kb-inset` and sends `ren-native-keyboard` with optional spring data. The flight samples linear WAAPI keyframes at 120 Hz, carries velocity through revisions and holds the dock until the keyboard clears the safe area. Older shells use easing. Instant changes commit directly. Interactive dismissal uses WebKit scroll views and a keyboard layout guide probe. A display link tracks drag, return and fling, expanding `#root` via `--root-height` while keeping `--vv-height` steady so parts translate upward unclipped inside `100dvh`, restoring clamped timeline scroll on cancel, and pausing on close. `viewport.ts` resets page scroll outside pinch zoom and re-applies the composer selection outside IME composition on drag start so WebKit flushes `caret-color: transparent` on an already-focused field. The flight commits `--vv-height` once per toggle and hides the native caret during travel. The authorized `focus_composer` command makes the web view first responder when needed and evaluates a fixed focus call so async refocus raises the keyboard.
- **Files:** `index.html`, `src-tauri/Info.ios.plist`, `src-tauri/src/native.rs`, `src/lib/platform/platform.ts`, `src/lib/platform/springPhysics.ts`, `src-tauri/src/ios.rs`, `src-tauri/src/keyboard.rs`, `src-tauri/src/keyboard.js`, `src/styles/base.css`, `src/lib/platform/keyboardFlight.ts`, `src/lib/platform/viewport.ts`, `src/lib/motion/scrollAnchor.ts`, `src/lib/composer/composerDock.ts`, `src/components/composer/Composer.tsx`, `src/components/composer/Composer.module.css`, `src/components/composer/NewThreadCanvas.tsx`, `src/components/timeline/Timeline.tsx`, `src/components/timeline/timelineViewport.ts`
- **Guard:** `src/lib/platform/keyboardFlight.test.ts`, `src/lib/platform/viewport.test.ts`, `src/lib/motion/scrollAnchor.test.ts`, `src/components/composer/Composer.test.tsx`, `src/components/composer/NewThreadKeyboard.test.tsx`, `src/test/contracts/nativeBridge.test.ts`, and the unit tests in `src-tauri/src/keyboard.rs`
- **Removable when:** WKWebView ships spring-synced `interactive-widget=resizes-content` with a stable `window.scrollY`.

### Split `backdrop-filter` and `box-shadow` on continuous-corner glass

- **Symptom:** WebKit 27.3 offsets the backdrop clip mask of a superellipse surface when `backdrop-filter` and `box-shadow` share one layer.
- **Upstream:** [WebKit 336500](https://bugs.webkit.org/show_bug.cgi?id=336500), related to [322509](https://bugs.webkit.org/show_bug.cgi?id=322509)
- **Workaround:** Non-pill `superellipse(1.55)` glass keeps blur on a shadow-free backing layer. The host or a pseudo-element draws the shadow. In `SplitDialog`, `.window::after` draws both shadow and bevel.
- **Files:** `src/styles/tokens.css`, `src/components/composer/Composer.module.css`, `src/components/composer/QueueBar.module.css`, `src/components/shell/LinkPreview.module.css`, `src/components/ui/Overlay.module.css`, `src/components/ui/FloatingGlass.module.css`, `src/components/ui/MicroGlass.module.css`, `src/components/ui/SplitDialog.module.css`, `src/components/ui/Notice.module.css`, `src/components/shell/TooltipHost.module.css`
- **Guard:** `src/styles/cssInvariants.test.ts`
- **Removable when:** Bug `336500` is fixed in every supported Safari, iOS, and iPadOS release.

### Split `overflow` clipping and `box-shadow` on composited continuous-corner dialogs

- **Symptom:** WebKit 27.3 drops the entire outer `box-shadow` of a composited (`will-change: transform` or non-`none` `transform`) `superellipse(1.55)` element that also clips with `overflow: hidden` or `overflow: clip` whenever any descendant becomes hardware-composited (a `transform`/`opacity` transition, `will-change: transform`, or `transform: translateZ(0)`).
- **Upstream:** none linked
- **Workaround:** `.panel` in `Overlay.module.css` stays `overflow: visible` alongside its outer `box-shadow`, border, `corner-shape`, and `transform`, while `Dialog` wraps `.grabber` and `.content` in an inner `.panelBody` flex container that carries `overflow: hidden`, the matching inner `calc(var(--radius-xl) - 1px)` corner radius, and `corner-shape: inherit` (becoming `display: contents` inside `.panelLayered`, whose `.contentLayered` already clips).
- **Files:** `src/components/ui/Overlay.module.css`, `src/components/ui/Dialog.tsx`, `src/components/design/ReadingSpecimens.tsx`, `src/components/design/OverlaysSection.tsx`
- **Guard:** `src/styles/cssInvariants.test.ts`
- **Removable when:** Every supported Safari, iOS, and iPadOS release keeps outer `box-shadow` intact on a `superellipse(1.55)` element with `overflow: hidden` and `will-change: transform` while a descendant runs a `transform` or `opacity` transition or holds `will-change: transform`.

### Sampled keyframes instead of `linear()` springs

- **Symptom:** WebKit runs animations with `linear()` easing on the main thread, so springs stutter when that thread is busy.
- **Upstream:** none linked
- **Workaround:** `animateSpring` writes 120 Hz sampled keyframes with `easing: "linear"` in every browser.
- **Files:** `src/lib/motion/spring.ts`
- **Guard:** `src/lib/motion/spring.test.ts`
- **Removable when:** Every supported WebKit release runs `linear()` animations on the compositor.

### Delay disabling footer actions during reconnect

- **Symptom:** On iPadOS, when the Fork buttons fade their `opacity` as the app reconnects after a resume, the last timeline rows go blank until the fade ends.
- **Upstream:** none linked
- **Workaround:** `Timeline` keeps Fork enabled for `RECONNECT_NOTICE_DELAY_MS` during a reconnect. Brief reconnects skip the fade. Longer ones still trigger the shared button's disabled opacity transition.
- **Files:** `src/components/timeline/Timeline.tsx`, `src/components/timeline/TurnFooter.tsx`, `src/components/ui/Button.module.css`
- **Guard:** `src/components/timeline/TimelineBottomSpace.test.tsx` covers the delay; nothing covers the paint
- **Removable when:** An iPad on every supported iPadOS release resumes and reconnects without blank rows while the buttons fade by `opacity`.

### Inline link icons during button transitions

- **Symptom:** On iPadOS WebKit, CSS masks on file links below a visual disappear while the Retry button label transitions. The link text and inline SVGs stay visible.
- **Upstream:** none linked
- **Workaround:** Markdown adds decorative inline SVGs after sanitization and preserves them during streaming. Changed file rows use the same icons.
- **Files:** `src/components/shared/Markdown.tsx`, `src/lib/timeline/streamFade.ts`, `src/components/timeline/TurnDiffStrip.tsx`
- **Guard:** `src/components/shared/Markdown.test.tsx` and `src/components/timeline/TimelineBlocks.test.tsx` cover the DOM. Paint requires a physical iPad.
- **Removable when:** On every supported iPadOS version, masked icons below a visual stay visible throughout repeated Retry transitions.

### Scroll-fade mask wrapper for the left sidebar

- **Symptom:** On iPadOS Safari and PWA with a trackpad, mutating `-webkit-mask-image` / `mask-image` directly on the `overflow-y: auto` left sidebar scroller can leave WebKit's composited scroll layer (`WKChildScrollView`) visually offset while WebCore's DOM `scrollTop` and hit-testing remain at `0`, shifting hover pills and `:hover` targets downward by the scroll offset.
- **Upstream:** none linked
- **Workaround:** `attachScrollFade` accepts an optional `maskEl` target, and `LeftSidebar` wraps `.paneScroll` in a non-scrolling `.paneScrollFrame` flex container that receives the mask styles and `data-scroll-fade`, keeping `.paneScroll` unmasked while preserving alpha-to-transparent fades over macOS vibrancy.
- **Files:** `src/lib/motion/scrollFade.ts`, `src/components/sidebar/LeftSidebar.tsx`, `src/App.module.css`
- **Guard:** `src/lib/motion/scrollFade.test.ts` and `src/components/sidebar/LeftSidebar.test.tsx` cover separate mask target application and cleanup; the composited hit-test desync requires physical iPad validation.
- **Removable when:** On every supported iPadOS WebKit release, scrolling an `overflow-y: auto` list with dynamic `mask-image` updates keeps painted scroll position, DOM `scrollTop`, and pointer hit-testing aligned.

### Timeline scroller isolation

- **Symptom:** On iPadOS, touching the trackpad stops a coasting timeline over text, but not over a wide table or visual. WebKit puts a nested scroller inside a stacking context, such as a row's `contain: layout`, beside the timeline's native scroll view instead of inside it, so the timeline never gets the touch.
- **Upstream:** none linked
- **Workaround:** `.scroll` sets `isolation: isolate`, so the timeline is a stacking context and WebKit nests those scrollers inside its scroll view.
- **Files:** `src/components/timeline/Timeline.module.css`
- **Guard:** none
- **Removable when:** On every supported iPadOS release, touching the trackpad over a wide table stops a coasting timeline without `isolation`.

### Trackpad pinch on iPadOS

- **Symptom:** On iPadOS, WebKit sends the page no event for a trackpad pinch: no `gesturestart`, no `wheel` with `ctrlKey`, no touches. It leaves the pinch to native page zoom, which the app's WKWebView turns off for `user-scalable=no`, so a Magic Keyboard can't zoom the media viewer.
- **Upstream:** none linked. [WebKit 230545](https://bugs.webkit.org/show_bug.cgi?id=230545) is related, but asks for touchscreen pinches, so closing it may not fix this.
- **Workaround:** `trackpad.rs` adds a `UIPinchGestureRecognizer` that accepts only trackpad pinches and replays them on the element under the pointer as `gesturestart`, `gesturechange`, and `gestureend`, the events the media viewer already handles for macOS. Safari has no such bridge and zooms the whole page instead.
- **Files:** `src-tauri/src/trackpad.rs`, `src-tauri/src/trackpad.js`, `src-tauri/src/ios.rs`, `src/lib/media/mediaViewerController.ts`, `src/lib/media/mediaViewerGestures.ts`
- **Guard:** the unit tests in `src-tauri/src/trackpad.rs` cover the replayed events and `src/components/media/MediaViewer.test.tsx` covers the zoom; nothing covers the recognizer
- **Removable when:** On every supported iPadOS release, a trackpad pinch over a page with `user-scalable=no` sends `gesturechange` or `wheel` with `ctrlKey`.

### Native vibrancy wash underlay during live resize

- **Symptom:** On macOS, `WKWebView`'s remote layer tree commits asynchronously while AppKit advances `NSWindow` and `NSVisualEffectView` synchronously during live resize. With `drawsBackground = false`, growing edges briefly expose raw unwashed `Sidebar` vibrancy where CSS `.shell` has not yet painted.
- **Upstream:** [WebKit 323132](https://bugs.webkit.org/show_bug.cgi?id=323132)
- **Workaround:** `vibrancy.rs` inserts a synchronous AppKit wash `NSView` (`rgba(14, 17, 22, 0.52)` when vibrant and windowed; opaque `#0e1116` in fullscreen or Reduce Transparency) between `NSVisualEffectView` and the web view, and keeps `NSWindow.isOpaque = true` with `#0e1116` backing. See [macOS vibrancy](design/materials-and-surfaces.md#macos-vibrancy) for the matching CSS.
- **Files:** `src-tauri/src/vibrancy.rs`, `src-tauri/src/macos.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/navigation.rs`, `src/lib/surface.ts`, `src/App.module.css`
- **Guard:** the wash tests in `src-tauri/src/vibrancy.rs`, fullscreen sync tests in `src-tauri/src/macos.rs`, and vibrancy script tests in `src-tauri/src/navigation.rs`
- **Removable when:** Every supported macOS WebKit release keeps `WKWebView` live-resize presentation synchronized with window bounds without exposing unrendered edge strips.

### Reduced transparency from the native shell

- **Symptom:** WebKit on macOS never matches `prefers-reduced-transparency`, so CSS alone can't turn window vibrancy off.
- **Upstream:** none linked
- **Workaround:** Tauri publishes the system setting through `data-vibrancy`. The boot script and `surface.ts` derive the [active surface signal](design/materials-and-surfaces.md#macos-vibrancy). Without native vibrancy, macOS also disables glass highlights.
- **Files:** `src-tauri/src/vibrancy.rs`, `src-tauri/src/macos.rs`, `src-tauri/src/navigation.rs`, `index.html`, `src/lib/surface.ts`, `src/App.module.css`, `src/styles/base.css`, `src/styles/tokens.css`, `src/styles/material.module.css`, `src/lib/motion/glassSheen.ts`, `src/components/sidebar/SidebarUpdateCard.module.css`, `src/components/rightSidebar/RightSidebarPanel.module.css`, `src/components/rightSidebar/RightSidebar.module.css`, `src/components/ui/Overlay.module.css`, `src/components/ui/SplitDialog.module.css`
- **Guard:** `src-tauri/src/navigation.rs`, `src/lib/surface.test.ts`, `src/lib/motion/glassSheen.test.ts`, `src/test/contracts/nativeBridge.test.ts`
- **Removable when:** Every supported macOS WKWebView matches `prefers-reduced-transparency`.

### Separate media viewer URL for local images

- **Symptom:** On iOS and iPadOS WebKit, a cached `/local-image` decoded asynchronously for a `56×56` thumbnail can have its intrinsic dimensions and shared bitmap replaced with the thumbnail's drawing size (such as `112×242` at 2× DPR) when the disk cache swaps the encoded buffer, causing `MediaViewer` to open tiny and pixelated when it reuses the same URL.
- **Upstream:** [WebKit 325301](https://bugs.webkit.org/show_bug.cgi?id=325301), fixed in Safari Technology Preview 254
- **Workaround:** Only on iOS and iPadOS, `withMediaViewerImageParam` appends `view=lightbox` to same-origin `/local-image` URLs rendered in `MediaViewerDialog` so WebKit keeps a separate full-size cache entry. If that request fails, the viewer retries the original URL. The stage and transitions prefer the slide’s own dimensions over the thumbnail’s and refresh them on load.
- **Files:** `src/lib/media/imageLoad.ts`, `src/lib/media/mediaViewerStage.ts`, `src/lib/media/mediaViewerTransitions.ts`, `src/components/media/MediaViewerDialog.tsx`
- **Guard:** `src/lib/media/imageLoad.test.ts`, `src/components/media/MediaViewer.test.tsx`
- **Removable when:** Bug `325301` is fixed in every supported iOS and iPadOS WebKit release.

### Static non-passive `touchmove` guard for mobile drawer drags

- **Symptom:** On iOS WebKit, a `{ passive: false }` `touchmove` listener attached inside `pointerdown` misses WebKit's touch-down `EventRegion` evaluation, so every `touchmove` arrives with `cancelable: false`. Native `UIScrollView` vertical (`touch-action: pan-y`) and horizontal scrollers then steal diagonal thumb arcs and `scrollLeft === 0` drags mid-flight, firing `pointercancel` and snapping the mobile drawer shut.
- **Upstream:** none linked
- **Workaround:** While mobile drawer mode is active, `bindMobileDrawerDrag` passes `guardTouchMove: true` to `bindAxisDrag`, which registers a static `{ passive: false }` `touchmove` listener on `hostEl` (`.shell`) before any touch starts, and `createMobileDrawerController` unmounts the drag binding outside mobile mode so desktop and wide iPad carry no non-passive `touchmove` listener. The listener calls `preventDefault()` only for single-touch horizontal drags once committed or once movement reaches `6px` along the drawer axis without an owning scroller or active selection.
- **Files:** `src/lib/motion/axisDrag.ts`, `src/lib/motion/gestures.ts`, `src/lib/shell/mobileDrawer.ts`
- **Guard:** `src/lib/motion/gestures.test.ts`, `src/lib/shell/shellLayout.test.ts`
- **Removable when:** Every supported iOS and iPadOS WebKit release honors `{ passive: false }` `touchmove` listeners attached in `pointerdown` or provides a compositor-safe way to claim horizontal drawer drags over `touch-action: pan-y` and boundary horizontal scrollers without mid-drag `pointercancel`.

### Native iOS wake, network path, and WebContent termination bridge

- **Symptom:** On iOS, `WKWebView` can miss or delay `visibilitychange` across lock and switcher transitions, never fires `online` when cellular stays up across Wi-Fi/cellular handoffs or Tailscale tunnel rebuilds, and leaves a blank view if the OS terminates its WebContent process in the background.
- **Upstream:** none linked
- **Workaround:** `ios.rs` deduplicates resume and focus events and listens for coalesced path changes from `network.rs`. Pending WebContent recovery takes priority. Otherwise `native/auth.rs` checks the live and committed origins before dispatching `ren-native-wake`. On iOS and macOS, `recovery.rs` defers repeated reloads or returns to the pinned server after termination. On cold launch, `setupController.ts` retries a saved host once behind the splash screen when `shellBridge.ts` classifies the probe error as transient. Unmounting cancels a pending retry.
- **Files:** `src-tauri/src/lib.rs`, `src-tauri/src/ios.rs`, `src-tauri/src/macos.rs`, `src-tauri/src/recovery.rs`, `src-tauri/src/navigation.rs`, `src-tauri/src/native/auth.rs`, `src-tauri/src/network.rs`, `src-tauri/src/probe.rs`, `src/lib/setup/setupController.ts`, `src/lib/platform/shellBridge.ts`, `src/lib/platform/wake.ts`
- **Guard:** `src/components/setup/HostSetup.test.tsx`, `src/lib/platform/shellBridge.test.ts`, `src/lib/platform/wake.test.ts`, and the unit tests in `src-tauri/src/network.rs`, `src-tauri/src/navigation.rs`, `src-tauri/src/native/auth.rs`, `src-tauri/src/ios.rs`, and `src-tauri/src/recovery.rs`
- **Removable when:** Every supported iOS `WKWebView` release reliably delivers `visibilitychange` on foreground, surfaces route/VPN transitions to WebSocket connections without leaving wedged sockets, and recovers terminated WebContent processes automatically.

## Firefox

### Microphone input at the device sample rate

- **Symptom:** Firefox before 148 can throw `NotSupportedError` when a microphone stream and the 16 kHz dictation context use different rates.
- **Upstream:** [Mozilla 1674892](https://bugzilla.mozilla.org/show_bug.cgi?id=1674892)
- **Workaround:** Reconnect the same stream to a default-rate context and filter the audio before downsampling to 16 kHz.
- **Files:** `src/lib/dictation/dictationAudio.ts`
- **Guard:** `src/lib/dictation/dictation.test.ts`
- **Removable when:** The Firefox floor reaches 148 and all supported engines accept microphone input at 16 kHz.

## Build & Dependencies

### Declaration order for the production CSS minifier

- **Symptom:** Lightning CSS 1.33.0 in Vite 8.4.4 drops `translate` when `transform` follows it in the same rule, and folds it into the `transform` list after the other functions when it comes second, which moves it by the wrong amount. It also drops an unprefixed `backdrop-filter` when its `-webkit-` twin follows. For `mask-image` the current targets keep the standard form in either order.
- **Upstream:** none linked
- **Workaround:** Write the `-webkit-` twin first, and keep `translate` and `transform` in separate rules or on separate elements.
- **Files:** `vite.config.ts`, `src/styles/cssInvariants.test.ts`
- **Guard:** `src/styles/cssInvariants.test.ts` checks prefix order and rejects translate before transform. Inspect built CSS for the reverse order.
- **Removable when:** A production build of `.a{translate:1px 2px;transform:scale(2)}` and `.a{backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px)}` keeps both declarations in each rule.

### `@opencode-ai/sdk` stream cancel patch

- **Symptom:** In `1.14.46`, aborting an event stream leaves the promise from `reader.cancel()` unhandled. When it rejects, the daemon process gets an unhandled rejection.
- **Upstream:** none linked. Paseo carries the same patch.
- **Workaround:** A pnpm patch catches the rejection in both generated `serverSentEvents.gen.js` files.
- **Files:** `packages/daemon/patches/@opencode-ai__sdk@1.14.46.patch`, `pnpm-workspace.yaml`
- **Guard:** none
- **Removable when:** Both generated abort handlers in the unpatched SDK handle the promise returned by `reader.cancel()`.

### `@xterm/addon-unicode-graphemes` missing its peer in server tests

- **Symptom:** `@xterm/addon-unicode-graphemes@0.5.0-beta.330` expects `@xterm/xterm` as a peer. Server tests use `@xterm/headless` and lack the peer types under pnpm.
- **Upstream:** none linked
- **Workaround:** `packageExtensions` supplies `@xterm/xterm` for the test addon. The daemon uses libghostty-vt at runtime.
- **Files:** `pnpm-workspace.yaml`
- **Guard:** `scripts/pack.test.ts`
- **Removable when:** The server tests resolve the addon types under pnpm without the extension or stop using the addon.

### Claude Agent SDK without its platform binary

- **Symptom:** `@anthropic-ai/claude-agent-sdk` version `0.3.354` pulls a platform-specific `claude` binary through `optionalDependencies`, but `ren` passes the resolved user installation to `pathToClaudeCodeExecutable`.
- **Upstream:** [claude-agent-sdk-typescript#329](https://github.com/anthropics/claude-agent-sdk-typescript/issues/329)
- **Workaround:** `BUNDLED_THIRD_PARTY` selects the SDK for vendoring in `@renhq/daemon`. The packer strips optional and peer dependencies, declarations, the browser SDK and the bridge. Installing `renhq` skips the binary.
- **Files:** `scripts/pack.mjs`, `packages/daemon/packages/server/src/server/agent/providers/claude/agent.ts`
- **Guard:** `scripts/pack.test.ts` checks the staged package and `scripts/smoke-pack.mjs` checks the installed SDK exports for queries and session forks.
- **Removable when:** Anthropic publishes a JavaScript-only SDK package or stops pulling the binary by default.

### `@opencode/client` without Effect

- **Symptom:** `@opencode/client` version `2.0.10` depends on `@opencode/schema` and `@opencode/protocol`, which pull in `effect`, `msgpackr`, and `fast-check`. The Promise entrypoints the daemon imports (`.` and `./service`) use none of them.
- **Upstream:** none linked
- **Workaround:** `ESBUILT_THIRD_PARTY` bundles only those entrypoints into a package without dependencies, and packing fails if the bundle reaches outside `@opencode/client`.
- **Files:** `scripts/pack.mjs`
- **Guard:** `scripts/pack.test.ts` checks the dependency boundary and `scripts/smoke-pack.mjs` checks the installed client factory.
- **Removable when:** `@opencode/client` moves those dependencies behind its `/effect` entrypoints.

### `@lucide/solid` per-path reactive icon template transform

- **Symptom:** `@lucide/solid` version `1.96.0` ships uncompiled `.jsx` icons where every SVG child binds `vector-effect={icon.vectorEffect()}` and every icon mounts `useContext(LucideContext)`, `createMemo(buildLucideIconNode)`, and `<svg {...icon.attributes()}>`, inflating boot chunks with hundreds of per-path templates and reactive effects.
- **Upstream:** none linked
- **Workaround:** A pre-Solid Vite plugin compiles canonical `@lucide/solid/dist/source/icons/*.jsx` modules into a single module-level cached `<svg>` template per icon backed by `createLucideIcon`, avoiding per-path effects and skipping reactive computations entirely when props are static.
- **Files:** `scripts/lucideIconPlugin.mjs`, `src/components/ui/lucideIcon.ts`, `vite.config.ts`, `vitest.config.ts`, `knip.json`
- **Guard:** `src/components/ui/lucideIcon.test.tsx`, `scripts/lucideIconPlugin.test.ts`
- **Removable when:** `@lucide/solid` compiles each icon to a single static `<svg>` template with root-only attribute updates and no per-path `vectorEffect()` effects.

### `macos-15` runner for Rust CI

- **Symptom:** GitHub Actions can cancel the `Rust` job on `macos-latest` after 15 minutes waiting for arm64 capacity (`The job was not acquired by Runner of type hosted even after multiple attempts`).
- **Upstream:** none linked
- **Workaround:** `.github/workflows/rust.yml` pins `runs-on: macos-15`, while the macOS and iOS build jobs in `.github/workflows/release.yml` run on `xcode-27`.
- **Files:** `.github/workflows/rust.yml`, `.github/workflows/release.yml`
- **Guard:** none
- **Removable when:** GitHub `macos-latest` acquires `Rust` runs consistently without 15-minute capacity timeouts.

## Harnesses

### Antigravity compaction markers and context usage reset from `CHECKPOINT` steps

- **Symptom:** `agy 1.6.4` executes manual `/compact` and auto-compaction without emitting ACP `compaction_update`, and sends a `usage_update` carrying the checkpoint summarization call's pre-compaction token total, leaving the timeline silent and the composer context ring stuck at pre-compaction fill.
- **Upstream:** none linked
- **Workaround:** `AcpSessionObserver` adds `session.usage`, `onPromptStart`, `onBeforeTimelineOutput`, `onCompactionUpdate`, `onSteerEnd`, and awaited `onTurnEnd`, and `AntigravitySubagentObserver` tails root `CHECKPOINT` steps on a dedicated reader without touching subagent polling, emits a loading compaction item for `/compact` prompts, flushes completed compaction items with `preTokens = input_tokens + cache_read_tokens` before live post-compaction output, clears stale `contextWindowUsedTokens` (suppressing late post-turn checkpoint `usage_update`s until the next prompt or planner output) while preserving `contextWindowMaxTokens` when no post-compaction `PLANNER_RESPONSE` follows, and deduplicates against native ACP `compaction_update` in either arrival order.
- **Files:** `packages/daemon/packages/plugin/src/server/acp.ts`, `packages/daemon/packages/plugin/src/server/acp-internal/connection.ts`, `packages/daemon/plugins/antigravity-provider/server/subagents.ts`, `packages/daemon/plugins/antigravity-provider/server/subagent-transcript.ts`
- **Guard:** `packages/daemon/packages/plugin/src/server/acp.test.ts`, `packages/daemon/plugins/antigravity-provider/server/provider.test.ts`
- **Removable when:** `agy` emits native ACP `compaction_update` with `preTokens` on manual and auto-compaction and stops leaving `usage_update` at pre-compaction fill after bare `/compact`.

## Known Limits

- **File rewinds** don't undo side effects of shell commands.
- **Antigravity** keeps system text from earlier opens of a resumed conversation, so old model instructions can stay beside new ones after a model switch and reload.
