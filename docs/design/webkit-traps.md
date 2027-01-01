# Platform & WebKit Visual Traps

See the [browser floor](../ARCHITECTURE.md#browser-support), [rejected approaches](../ARCHITECTURE.md#rejected-approaches) and [workaround removal criteria](../UPSTREAM_WORKAROUNDS.md).

Native `<search>` and `:has()` work at the floor. Check these platform behaviors by hand.

- **Built CSS:** the minifier adds and drops prefixes for `build.cssTarget`. Inspect emitted `dist/assets/*.css` after touching targets or prefixes.
- **Composer glass:** don't blur the composer's `.card` itself, which would trap the popovers inside it.
- **`mask-image`** never goes on a scroller that uses `bindBottomAnchor`.
- **Page pinning:** pin only `body`, never `html`. The boot splash has no safe-area padding.
- **Released drags** keep an inline `transition: none` until the spring's `onfinish`.
- **CSS + WAAPI opacity:** don't animate `opacity` with `element.animate()` on elements whose CSS classes transition `opacity`; WebKit exposes the underlying transition when WAAPI ends and flickers.
- **Sheet heights:** any override of height, max height, or bottom padding includes `var(--sheet-overshoot)`.
- **Reduced transparency** never matches in WebKit on macOS. Use [the shell signal](../UPSTREAM_WORKAROUNDS.md#reduced-transparency-from-the-native-shell) and key translucent surfaces on `data-vibrancy-active="true"`.
- **Hover on iPad:** use `@media (any-hover: hover)`, because its primary pointer stays coarse and hoverless even with a trackpad.
- **Copying after a wait:** pass a pending `ClipboardItem` inside the tap (`copyPendingText`). Keep copy and download as separate taps. The native iOS clipboard goes first, to avoid the paste bubble.
- **Context menu:** the macOS app hides WebKit's `Reload` item outside fields, selections, links, and terminals.
- **Resize corners:** Chrome ignores `::-webkit-resizer` once `scrollbar-color` is set, so paint a grip over the corner.
