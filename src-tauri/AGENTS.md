# Native Shell

Tauri v2 loads the [edge server](../docs/ARCHITECTURE.md) on macOS, iPadOS and iOS. See [releases](../docs/RELEASING.md) and [WebKit workarounds](../docs/UPSTREAM_WORKAROUNDS.md).

## Security

- `ServerPin` and `navigation::decide` keep the window on one server origin. Pages from it count as remote content.
- `ServerPin::set` grants the new origin `SERVER_PERMISSIONS` through `capability::grant_server` before replacing the pin. A failed grant leaves the working pin intact. Earlier grants persist. Each command that server pages can call must therefore check the current pin with `authorize` or `authorized_page` in `src-tauri/src/native/auth.rs` (`caller_allowed`).
- `probe_server`, `local_server` and `manage_local_host` have no such check. Only the ACL keeps server pages away from them, so leave them out of `SERVER_PERMISSIONS`.
- Run plugin operations from Rust, in `src-tauri/src/native.rs` or its submodules. A direct plugin permission can't check `ServerPin`.
- `save_media` in `src-tauri/src/native/media.rs` accepts either a same-origin URL without redirects or base64 data up to 32 MiB decoded. Write to a temporary sibling and rename only after a complete, synced write so failures preserve the destination.
- Plain `http` is allowed only for localhost, `.local`, private, and tailnet addresses (`src-tauri/src/probe.rs`).

## Adding a Command

Local pages also need ACL grants. Omissions fail at invocation. Update each applicable list.

1. `COMMANDS` in `src-tauri/build.rs`.
2. `src-tauri/capabilities/default.json`.
3. `SERVER_PERMISSIONS` in `src-tauri/src/capability.rs`, if server pages call it.
4. `generate_handler!` in `src-tauri/src/lib.rs`, on every target. Add a stub where it isn't supported, as `local_server` does.
5. For commands advertised through `window.__REN_SHELL__.commands`, keep the target lists in `SHELL_COMMANDS` (`src-tauri/src/native.rs`) in sync with `NATIVE_COMMAND_MAP` in `src/lib/platform/platform.ts`.
6. Update `src-tauri/src/bridge.json` for the affected targets. This manifest covers commands, events, shell fields, API compatibility and dataset consumers.

Provide a web fallback for older apps. Only when a required command has no fallback, raise `APP_NATIVE_API` (`src-tauri/src/navigation.rs`) and `MIN_NATIVE_API` (`src/lib/platform/bundleManifest.ts`) together. Older apps then refuse to reload until updated.

## macOS

- With a saved primary host the app probes its HTTPS edge instead of starting any local service. By default the app probes `127.0.0.1` on the LaunchAgent's configured `PORT` (default `5173`). Legacy installs use `dev.renhq.server`. The bundled setup page handles explicit managed installation and npm migration. `SMAppService` owns `dev.renhq.host` independently of the window. The pinned loopback page can only read host status and open setup through `host_settings`.
- `dragDropEnabled` stays `false`, so files dropped from Finder reach the page's HTML5 drop events.
- Headers set `data-tauri-drag-region="deep"`. Popovers inside them opt out with `"false"`.
- The shell reports `data-vibrancy="true"`. Use `data-vibrancy-active="true"` for translucent surfaces on Slate.
- The window is built hidden and shown through `run_on_main_thread`.

## iOS and iPadOS

- Keep `LAUNCH_BG_RGB` black across surfaces and `SHELL_BG_RGB` matched to Slate for macOS vibrancy. Sync [boot colors](../docs/DESIGN_SYSTEM.md#color-and-signals) together.
- The form accessory bar and the iOS 26 scroll edge effects are hidden on purpose. The edge effects tint the chrome with Liquid Glass.
- The app uses `UIScene` through `TaoSceneDelegate`, declared in `src-tauri/Info.ios.plist`.
- `src-tauri/src/ios.rs` installs the keyboard and trackpad observers. `src-tauri/src/keyboard.rs` supplies keyboard timing and insets to the [web animation](../docs/UPSTREAM_WORKAROUNDS.md#native-keyboard-flight).

## Verification

Run these in `src-tauri/`. In a worktree, first set `CARGO_TARGET_DIR="$HOME/.local/state/ren/cargo-target"` for every Cargo, Clippy, and Tauri command, so worktrees share one build cache.

```bash
cargo fmt --check
cargo test
cargo clippy --all-targets -- -D warnings
cargo clippy --target aarch64-apple-ios -- -D warnings
cargo clippy --target aarch64-apple-ios-sim -- -D warnings
```

- Use the [Simulator](../scripts/sim/README.md) only for iOS-native changes such as Rust iOS code, keyboard movement, safe areas, touch and drawer gestures, the splash, or a bug that only shows there.
- Run one Simulator at a time, and not alongside web QA on an 8-core Mac. Shut it down afterwards with `xcrun simctl shutdown <udid>`.
- [Shipping](../AGENTS.md#shipping) says which changes need a native build, and when `deploy:ios` or a `v*` tag may run.
