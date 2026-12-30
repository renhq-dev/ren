# ren for Apple

Experimental native client for **macOS 15+**, **iPadOS 18+**, and **iOS 18+**, written in Swift 6 (`SwiftUI`, `UIKit`, `AppKit`, and `libghostty` Metal).

## Prerequisites

- **Xcode** (with macOS and iOS SDKs) and **XcodeGen** (`brew install xcodegen`)
- A running `ren` daemon (`pnpm run up` from the repo root; see [docs/SETUP.md](../docs/SETUP.md))

## Running locally

Run these commands from the repository root:

```sh
# macOS app (connects to local :5173)
apple/scripts/dev-mac.sh http://127.0.0.1:5173

# iOS / iPadOS Simulator
apple/scripts/dev-sim.sh <simulator-udid> http://127.0.0.1:5173

# Paired iPhone or iPad (uses your Apple Development team)
apple/scripts/dev-device.sh <device-udid> https://<your-host>:5173 <team-id>
```

For Ad-Hoc over-the-air iOS installs over HTTPS, `apple/scripts/ota-ios.sh https://<your-host>:5173 <team-id>` signs and serves an IPA using signing credentials stored outside the checkout.

## Testing

```sh
cd apple/Packages/RenAppleCore
swift test
```

`swift test` runs unit tests, seeded fuzzers, native timeline/layout tests, and static architecture/PII contracts. For live daemon integration tests against an isolated sandbox, start `pnpm run qa:sandbox -- --preset default` and follow the verification instructions in [AGENTS.md](AGENTS.md).

## Architecture & contributor notes

See [AGENTS.md](AGENTS.md) for module boundaries, concurrency rules, security invariants, and verification requirements.
