# Native shell

Tauri loads the [edge server](../docs/ARCHITECTURE.md#edge-server) on macOS, iPadOS and iOS. See [native development and releases](../docs/RELEASING.md#native-app-development).

## Security

Treat pages from the pinned server as remote content. `navigation::decide` restricts navigation to that origin. `ServerPin::set` grants the new origin access before replacing the pin so a failed grant preserves the working connection.

Earlier grants persist. Check the current pin with `authorize` or `authorized_page` in [native auth](src/native/auth.rs) before any side effect. Keep plugin operations behind Rust commands because direct plugin grants bypass the pin. Only the local ACL protects `probe_server`, `local_server` and `manage_local_host`. Keep them out of `SERVER_PERMISSIONS`.

- [Server probing](src/probe.rs) limits plain HTTP to loopback, localhost, `.local` names and private or tailnet IPv4 addresses.
- [Media saves](src/native/media.rs) accept same-origin URLs without redirects or base64 data up to 32 MiB decoded. Sync a temporary sibling before renaming it so a failed write preserves the destination.

## Adding a command

Start with [bridge.json](src/bridge.json). Decide which targets advertise the command and whether server pages may call it. The [Rust contracts](src/contract_tests.rs) cover build registration, target lists, permissions and handlers. Local pages also need ACL grants. A missing grant can surface only on invocation. Register a stub on unsupported targets where needed.

Match advertised commands in [the web bridge](../src/lib/platform/platform.ts). Provide a fallback for older apps. If a required command has none, raise `APP_NATIVE_API` in [navigation.rs](src/navigation.rs) and `MIN_NATIVE_API` in [bundleManifest.ts](../src/lib/platform/bundleManifest.ts) together. Older apps then refuse to reload until updated.

## macOS

- A saved remote primary host takes precedence over local startup. Otherwise probe loopback on the configured port. The bundled setup page owns managed installation and npm migration. `SMAppService` runs `dev.renhq.host` independently of the window. The pinned loopback page can read status and open setup through `host_settings`.
- Keep `dragDropEnabled` false so Finder drops reach HTML5 handlers. Inside deep drag regions, opt popovers out with `data-tauri-drag-region="false"`.
- Build the window hidden and show it on the main thread. Check [window vibrancy](../docs/design/materials-and-surfaces.md#macos-vibrancy) and [boot colors](../docs/DESIGN_SYSTEM.md#color-and-signals) together.

## iOS and iPadOS

Keep the form accessory bar and scroll edge effects hidden. The effects tint the chrome. [Info.ios.plist](Info.ios.plist) declares `TaoSceneDelegate` for scene lifecycle. [ios.rs](src/ios.rs) installs keyboard and trackpad observers. [keyboard.rs](src/keyboard.rs) supplies the timing and insets for [keyboard motion](../docs/UPSTREAM_WORKAROUNDS.md#native-keyboard-flight).

## Verification

In worktrees, export `CARGO_TARGET_DIR="$HOME/.local/state/ren/cargo-target"` for Cargo, Clippy and Tauri to share the build cache. Run in `src-tauri/`.

```bash
cargo fmt --check
cargo test
cargo clippy --all-targets -- -D warnings
cargo clippy --target aarch64-apple-ios -- -D warnings
cargo clippy --target aarch64-apple-ios-sim -- -D warnings
```

Use the [Simulator](../scripts/sim/README.md) for iOS-native changes, keyboard motion, safe areas, gestures, splash or Simulator-only reproduction. Run one at a time. On an 8-core Mac keep web QA separate. Shut down with `xcrun simctl shutdown <udid>`.
