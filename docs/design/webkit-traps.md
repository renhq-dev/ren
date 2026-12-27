# Platform & WebKit Visual Traps

Un-tested browser, WebKit, Safari, Chrome, macOS, and iOS visual and interaction traps. For the browser support policy, see [Browser Support](../ARCHITECTURE.md#browser-support); for dependency patches and engine bug workarounds with removal criteria, see [UPSTREAM_WORKAROUNDS.md](../UPSTREAM_WORKAROUNDS.md). Back to [DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md).

## Browser Floor Baseline vs. Safari 17.0 Gates

- **Baseline across Chrome/Edge 121+, Firefox 128+, and Safari / iOS & iPadOS WKWebView 17+:** `:has()` (including `:has(:focus-visible)`) and native `<search>` landmarks work across every supported engine without desktop fallbacks.
- **Gated by Safari 17.0:** keep `-webkit-` CSS prefixes emitted for the Safari 17 / iOS 17 floor (`vite.config.ts` `build.target` and `build.cssTarget`), WAAPI sampled-keyframe springs (no CSS `linear()`), and existing overlay/form/signal primitives instead of unguarded `AbortSignal.any()` (17.4+), `field-sizing: content`, CSS Anchor Positioning, or native `<dialog>`/`popover`/`<input switch>` rewrites.

No test covers these:

- **Built CSS:** the minifier adds and drops prefixes for `build.cssTarget`. Inspect emitted `dist/assets/*.css` after touching targets or prefixes.
- **Composer glass:** don't blur the composer's `.card` itself, which would trap the popovers inside it.
- **`mask-image`** never goes on a scroller that uses `bindBottomAnchor`.
- **Page pinning:** pin only `body`, never `html`. The boot splash has no safe-area padding.
- **Released drags** keep an inline `transition: none` until the spring's `onfinish`.
- **Sheet heights:** any override of height, max height, or bottom padding includes `var(--sheet-overshoot)`.
- **Reduced transparency** never matches in WebKit on macOS. Use [the shell signal](../UPSTREAM_WORKAROUNDS.md#reduced-transparency-from-the-native-shell) and key translucent surfaces on `data-vibrancy-active="true"`.
- **Hover on iPad:** use `@media (any-hover: hover)`, because its primary pointer stays coarse and hoverless even with a trackpad.
- **Copying after a wait:** pass a pending `ClipboardItem` inside the tap (`copyPendingText`). Keep copy and download as separate taps. The native iOS clipboard goes first, to avoid the paste bubble.
- **Context menu:** the macOS app hides WebKit's `Reload` item outside fields, selections, links, and terminals.
- **Resize corners:** Chrome ignores `::-webkit-resizer` once `scrollbar-color` is set, so paint a grip over the corner.
