# Native Apple client

## Ownership

- Build in Swift 6 mode. Keep UI and observable stores on the main actor. The daemon client and visual cache own their asynchronous work.
- RenProtocol, RenMarkdown and RenDesign are independent leaves. RenState uses protocol and Markdown. RenUI composes all four and owns the Ghostty integration. Both apps import RenUI.
- Preserve typed host, agent, workspace and terminal identifiers up to the wire. A peer link cannot select a local thread. Store connection settings and host-scoped drafts through PreferencesStore.
- Keep selection separate from the presented thread until the subscription and page agree. Route deltas and terminal output to their own stores. Reconnect by host and subscription identity.
- Keep Markdown independent of the edge. Resolve media with RenEdgeURLBuilder. RenResourceLoader confines HTTP redirects to the requested origin.
- WKWebView belongs in RenUI/Visuals. Keep storage ephemeral, the bridge in the isolated client world, navigation closed and inline page scripts disabled. Clear handlers on reuse.
- Keep the Ghostty Metal surface mounted across drawer collapse. Match the subscription and slot before replay and preserve read-only scrolling without PTY writes or grid claims.

## Verification

Run from the repository root with Xcode and XcodeGen installed.

- Run `(cd apple/Packages/RenAppleCore && swift test)` for contracts, seeded fuzzing, native rendering and state tests. Keep the warm suite under ten seconds.
- Use `pnpm run qa:sandbox -- --preset default`. Set `REN_TEST_WS_URL` to its edge WebSocket URL and `REN_TEST_ALLOW_PTY=1` for `swift test --filter RenProtocolTests` in the package. Supply `REN_TEST_SANDBOX_ID` from the primary host for write tests. Stop the sandbox and shut down simulators you boot.
- Launch with `apple/scripts/dev-mac.sh "$REN_WS_URL"` or `apple/scripts/dev-sim.sh "$SIMULATOR_UDID" "$REN_WS_URL"`. Use an isolated edge for writes.
- For authorized device installs use `apple/scripts/dev-device.sh "$DEVICE_UDID" "$REN_WS_URL"`. For requested signed OTA distribution use `apple/scripts/ota-ios.sh "$REN_WS_URL"` with signing inputs outside the checkout.
- Check live scrolling, search, keyboard and drawer changes on macOS and iOS. Extend native scrollers beneath both fades. Include the measured chrome insets exactly once in the bottom offset. Keep Black opaque and free of vibrancy.

## Rejected Approaches

- A single giant `UITextView` defeats virtualization. Reuse block cells, update streaming tails in place and preserve the visible anchor on prepend. Avoid `reconfigureItems` during streaming and defer AppKit hosting work until cell layout.
- CPU `textStorage` fades repeat shaping. Animate compositor layers and stop the display link when following ends.
- Detached iOS 26 composer orbs fragment the dock. Keep controls together. Use an edge-aligned iPadOS sidebar instead of a floating rounded island.
- Unencoded query strings break nested manifest URLs in `itms-services://`. Encode the entire query value.
- Hardcoded personal identifiers in scripts and plists leak machine details. Use environment variables, arguments or runtime discovery.
