# Platform and WebKit traps

Check these at the [browser floor](../ARCHITECTURE.md#browser-support). Track [external workarounds](../UPSTREAM_WORKAROUNDS.md) separately.

- **First tap.** On iOS, hiding a hover action with `opacity: 0` can turn the first tap into hover. Use transparent ink and disable pointer events while hidden. Keep actions visible in touch layouts. An iPad trackpad can hover even while the primary pointer stays coarse.
- **Glass.** Blurring the composer card itself traps its popovers. Use the [native transparency signal](../UPSTREAM_WORKAROUNDS.md#reduced-transparency-from-the-native-shell) on Mac.
- **Scrolling.** Mask a wrapper, not `bindBottomAnchor` or hover-list scrollers. Pin only the body. Keep the boot splash free of safe-area padding.
- **Sheets.** Include `--sheet-overshoot` in height, maximum height and bottom padding overrides. Hold inline `transition: none` after releasing a drag until the spring finishes.
- **Flicker.** A CSS opacity transition under a Web Animation can flash through when the animation ends. Give opacity one owner.
- **Clipboard.** Pass a pending `ClipboardItem` during the tap with `copyPendingText`. Separate copy and download taps. Try the native iOS clipboard first to avoid the paste bubble.
- **Built CSS.** Inspect emitted CSS after changing prefixes or targets. The minifier rewrites declarations. Pair `-webkit-user-select` before `user-select` and `-webkit-touch-callout: default` on selectable text. Route top safe-area insets through `--safe-top` and subtract `--safe-bottom` in fixed menu heights.
- **Resize.** Chrome ignores `::-webkit-resizer` with `scrollbar-color` set. Paint a grip over the corner.
