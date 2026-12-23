# iOS Simulator harness

Scripts for building ren for the iOS Simulator, pointing it at a server, and driving rotation and gestures.
Every script prints its usage with `--help`.

## Prerequisites

- Xcode with an iOS Simulator runtime, and a booted Simulator (`xcrun simctl boot <udid>`).
  Find UDIDs with `xcrun simctl list devices available`.
- `xcodegen` (`brew install xcodegen`).
- The Rust targets `aarch64-apple-ios-sim` and `aarch64-apple-ios` (`rustup target add`).

Run one Simulator at a time, never alongside web QA on an 8-core machine, and shut down every Simulator you booted when done (`xcrun simctl shutdown <udid>`).
`REN_SIM_BUNDLE` points every script at another bundle ID (default `dev.renhq.ren`).

## `build.sh`

```sh
scripts/sim/build.sh [-- extra tauri args]
```

Runs `pnpm tauri ios build --target aarch64-sim --debug` from the repository root.
`CARGO_TARGET_DIR` defaults to the [build cache that worktrees share](../../src-tauri/AGENTS.md#verification).
If the build rewrites the tracked `src-tauri/gen/apple/ren_iOS/Info.plist`, the script puts it back on exit.
Install the built `.app` on a booted Simulator with `xcrun simctl install <udid> <path-to-ren.app>`.

## `pin-server.sh`

```sh
scripts/sim/pin-server.sh <udid> http://192.168.1.10:5174
```

Rewrites `ren.serverUrl.v1` in the app's WebKit `localstorage.sqlite3`, found through `xcrun simctl get_app_container <udid> dev.renhq.ren data`, so the next launch opens that server.
It terminates the app first, and fails when the app has never pinned a server, so launch it and pick one once.

## `orient.sh` and `uitest/`

```sh
scripts/sim/orient.sh <udid> <portrait|landscape|landscape-right|upside-down>
scripts/sim/orient.sh <udid> --commands <file> [--shots <dir>]
```

Screenshots go to `--shots`, or to a new directory under `$TMPDIR` whose path the script prints.

`uitest/` holds `RenSimDriver`, an XCUITest that drives the app by bundle ID from a command file.
`orient.sh` copies it into `ren-sim-driver-src` under `${REN_SIM_DRIVER_DIR:-$TMPDIR/ren-sim-driver}`, which it refuses when empty, `/`, `$HOME`, or inside the repository, generates the Xcode project there with `xcodegen`, keeps DerivedData beside it for fast reruns, and runs the test with `xcodebuild test`, so the repository never gets a generated project, DerivedData, logs, or screenshots.
It passes the command file, screenshot directory, log path, and bundle ID to the driver through `TEST_RUNNER_REN_SIM_*` variables, prints the run log, and exits with `xcodebuild`'s status.
An unknown command fails the test.

A command file has one command per line (LF or CRLF), coordinates in points from the top left, `#` comments, and `\n` for a newline in text:

| Command                                                   | Effect                                                                                                                                                                                                    |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `launch`, `activate`, `terminate`                         | Relaunch, foreground, or quit the app                                                                                                                                                                     |
| `portrait`, `landscape`, `landscape-right`, `upside-down` | Rotate the device                                                                                                                                                                                         |
| `tap x y`, `dtap x y`, `press x y seconds`                | Tap, double tap, or long press                                                                                                                                                                            |
| `drag x1 y1 x2 y2 hold [velocity]`                        | Press for `hold` seconds, then drag (default velocity `1500`)                                                                                                                                             |
| `scroll x y dx dy`                                        | Scroll at a point                                                                                                                                                                                         |
| `flicktap x1 y1 x2 y2 seconds gap tx ty`                  | Flick from one point to another over `seconds`, then tap `tx ty` `gap` seconds after the lift, synthesizing both directly with no idle wait between them, so the tap lands while the content still coasts |
| `type text`, `ftype text`, `vtype text`                   | Type into the focused element, the first text field, or the first text view                                                                                                                               |
| `key name`, `keys chars`                                  | Tap one software keyboard key, or each character's key                                                                                                                                                    |
| `copy text`, `clearpb`, `tapmenu title`                   | Set or clear the pasteboard, or tap an edit menu item                                                                                                                                                     |
| `wait seconds`                                            | Sleep                                                                                                                                                                                                     |
| `shot name`                                               | Save `name.png` to the screenshot directory                                                                                                                                                               |
| `kbd`, `dump`                                             | Log the keyboard frame or the accessibility tree                                                                                                                                                          |
