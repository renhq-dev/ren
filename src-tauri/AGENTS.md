# Native Shell

The macOS, iPadOS, and iOS apps are thin Tauri v2 clients. They load the web build from the edge server and hold almost no state of their own.

Related: [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) for the server and daemon, [docs/RELEASING.md](../docs/RELEASING.md) for builds and releases, [docs/UPSTREAM_WORKAROUNDS.md](../docs/UPSTREAM_WORKAROUNDS.md) for WebKit and Tauri gaps, and [scripts/sim/README.md](../scripts/sim/README.md) for the Simulator driver.

## Security

- `ServerPin` and `navigation::decide` keep the window on one server origin. Pages from it count as remote content.
- `ServerPin::set` grants the new origin `SERVER_PERMISSIONS` through `capability::grant_server` before replacing the pin. A failed grant leaves the working pin intact. Earlier grants persist. Each command that server pages can call must therefore check the current pin with `authorize` or `authorized_page` in `src-tauri/src/native/auth.rs` (`caller_allowed`).
- `probe_server` and `local_server` have no such check. Only the ACL keeps server pages away from them, so leave them out of `SERVER_PERMISSIONS`.
- Run plugin operations from Rust, in `src-tauri/src/native.rs` or its submodules. A direct plugin permission can't check `ServerPin`.
- `save_media` in `src-tauri/src/native/media.rs` accepts either a same-origin URL without redirects or base64 data up to 32 MiB decoded. Write to a temporary sibling and rename only after a complete, synced write so failures preserve the destination.
- Plain `http` is allowed only for localhost, `.local`, private, and tailnet addresses (`src-tauri/src/probe.rs`).

## Adding a Command

The ACL also applies to local pages, so a command missing from one of these lists fails only when it is called:

1. `COMMANDS` in `src-tauri/build.rs`.
2. `src-tauri/capabilities/default.json`.
3. `SERVER_PERMISSIONS` in `src-tauri/src/capability.rs`, if server pages call it.
4. `generate_handler!` in `src-tauri/src/lib.rs`, on every target. Add a stub where it isn't supported, as `local_server` does.
5. For commands advertised through `window.__REN_SHELL__.commands`, keep the target lists in `SHELL_COMMANDS` (`src-tauri/src/native.rs`) in sync with `NATIVE_COMMAND_MAP` in `src/lib/platform/platform.ts`.
6. Update `src-tauri/src/bridge.json` for the affected targets. Rust and TypeScript tests check commands, events, shell fields, API compatibility and dataset consumers against this manifest.

With that check and a web fallback, an older app keeps working. Raise `APP_NATIVE_API` (`src-tauri/src/navigation.rs`) and `MIN_NATIVE_API` (`src/lib/platform/bundleManifest.ts`) together only when a web change needs a new command and has no fallback, because older apps then refuse to reload until they are updated.

## macOS

- The app probes `127.0.0.1` on the LaunchAgent's configured `PORT` (default `5173`). If needed, it asks `launchctl` to start `dev.renhq.server`. It never spawns, owns, or stops the server or the daemon.
- `dragDropEnabled` stays `false`, so files dropped from Finder reach the page's HTML5 drop events.
- Headers set `data-tauri-drag-region="deep"`. Popovers inside them opt out with `"false"`.
- The shell reports `data-vibrancy="true"`. Use `data-vibrancy-active="true"` for translucent surfaces on Slate.
- The window is built hidden and shown through `run_on_main_thread`.

## iOS and iPadOS

- `LAUNCH_BG_RGB` (`src-tauri/src/lib.rs`) stays pure black `(0.0, 0.0, 0.0)` to match `#ren-boot-splash`, `src-tauri/tauri.conf.json`, and `LaunchScreen.storyboard` across both surfaces; `SHELL_BG_RGB` stays synced to `Slate` `--bg-shell` for macOS vibrancy. [DESIGN_SYSTEM.md](../docs/DESIGN_SYSTEM.md#color-and-signals) has the full list.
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

- Use a Simulator only for iOS-native changes: Rust iOS code, keyboard movement, safe areas, touch and drawer gestures, the splash, or a bug that only shows there. Web and desktop work doesn't need one.
- Run one Simulator at a time, and not alongside web QA on an 8-core Mac. Shut it down afterwards with `xcrun simctl shutdown <udid>`.
- [Shipping](../AGENTS.md#shipping) says which changes need a native build, and when `deploy:ios` or a `v*` tag may run.
