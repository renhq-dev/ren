# Releasing and Maintaining ren

See [setup](SETUP.md), [shipping permissions](../AGENTS.md#shipping) and the [native ACL](../src-tauri/AGENTS.md#security). Only run `deploy:ios` when asked. Tags require approval.

## Native App Development

```sh
pnpm run tauri:dev    # macOS app against Vite dev server (:5174)
pnpm run deploy:app   # unsigned ren.app -> /Applications (override with REN_APP_DEST)
pnpm run deploy:ios   # signed IPA built on this Mac -> TestFlight
```

Start `pnpm run dev` before `tauri:dev`. `deploy:app` builds without updater signatures unless `TAURI_SIGNING_PRIVATE_KEY` is set.

For iOS, `src-tauri/gen/apple` holds the Xcode project (`dev.renhq.ren` and Apple Developer Team ID live in `src-tauri/tauri.conf.json` and `src-tauri/gen/apple/project.yml`). Forks signing under their own Apple account replace Team ID `93G3LD2DVJ` and the bundle ID in both files and set `APPLE_DEVELOPMENT_TEAM`. Run `pnpm exec tauri ios init` after changing `tauri.conf.json` iOS settings, and `pnpm exec tauri icon` from a `1024px` opaque source to regenerate icons.

```sh
pnpm exec tauri ios dev "iPhone 17 Pro"   # Simulator against :5174
pnpm exec tauri ios dev --open            # choose a device in Xcode
pnpm exec tauri ios build                 # IPA in src-tauri/gen/apple/build
```

In a worktree, share one [build cache](../src-tauri/AGENTS.md#verification) between Cargo, Clippy, and Tauri commands. Preview launch screens in Vite dev with `?ren-shell=ios` or `?ren-shell=macos`.

## Deploy Web Updates

Run `pnpm run deploy` from a clean checkout at `origin/main`. It builds the daemon, checks the [web bundle](ARCHITECTURE.md#bundle) and publishes hashed assets before `index.html` and `manifest.json` under `~/.local/state/ren/app`. Old assets survive 24 hours for existing tabs. Clients offer Reload or a native update if the shell is too old. Deploy restarts nothing. See [what to restart](ARCHITECTURE.md#what-to-restart).

## Release the Apps

A `v*` tag matching the package version triggers the [release workflow](../.github/workflows/release.yml). After checks and accessibility scans, npm smoke-tests both tarballs and publishes with provenance through Trusted Publishing. It skips published versions and runs independently of the Mac build.

- The first tag builds the Mac app. Later tags build it only when `src-tauri/` or `packaging/homebrew/ren.rb` changed since the previous reachable `v*` tag. A signed, notarized Apple silicon release updates the tap from the DMG hash and [cask template](../packaging/homebrew/ren.rb).
- Managed hosts ship three tarballs and a signed `host-latest.json`. Host-only releases use `--latest=false`. Keep the `managed-host` Cargo feature off in production until a manual `build_host` run proves signing, notarization, PTY and dictation on a clean Mac. Test with `--features managed-host`. Run `node scripts/pack-host.mjs` after a web build (Linux needs `patchelf`), then `node scripts/smoke-pack-host.mjs`. Keep the [Linux installer](../scripts/install-host.sh) key in sync with Tauri.
- Host-only tags leave the previous Mac release and tap in place. The app checks public metadata at `releases/latest/download/latest.json`. Only a user request downloads, verifies, installs and restarts the app.
- Manual dispatch dry-runs npm by default. Enable `build_macos_app` on a branch for workflow artifacts or on a matching version tag to publish the Mac release and update the tap even without input changes. Dispatch never publishes to npm.

### Ship TestFlight Separately

Tags skip iOS. Ship when the native app changes in `src-tauri/` or before the current TestFlight build expires after 90 days. Compatible web updates load from the host.

Run **Release** manually on the desired ref with `upload_testflight` enabled. This skips the npm dry run. The Mac build remains opt-in. After checks, the workflow uploads the `package.json` version with build number `GITHUB_RUN_NUMBER` to Internal TestFlight. Also enable `distribute_public_beta` to wait for processing, attach that build to Public Beta and submit for Beta App Review. Confirm the intended groups in App Store Connect. Distribution alone does nothing.

### Upload to TestFlight from This Mac

`pnpm run deploy:ios` (`scripts/deploy-ios.sh`) builds and uploads locally:

- Reads `apple-dist.p12`, `apple-dist.pass`, and `AuthKey_<APPLE_API_KEY>.p8` from `~/.local/state/ren/signing` (`REN_SIGNING_DIR`, else `<stateDir>/signing`).
- Imports the cert into a temporary keychain placed first in the search list, stages the API key in `~/.appstoreconnect/private_keys` only if absent, builds via `pnpm tauri ios build`, and uploads with `xcrun altool`.
- On exit (success or failure), restores the keychain search list, deletes the temp keychain, removes any key it staged, and restores `src-tauri/gen/apple/ren_iOS/Info.plist` (refuses to start if that file has uncommitted changes).
- Pass a build number (`pnpm run deploy:ios 12`) or omit it to pick `latest + 1` from App Store Connect (`scripts/asc-build.mjs`). Avoid collisions with `GITHUB_RUN_NUMBER`.

Required variables (set in the environment or `<signingDir>/deploy.env`; env wins):

```sh
APPLE_API_KEY=ABC123DEF4
APPLE_API_ISSUER=00000000-0000-0000-0000-000000000000
APPLE_DEVELOPMENT_TEAM=ABCDE12345
REN_ASC_APP_ID=1234567890
```

`deploy.env` is parsed strictly as `KEY=VALUE` lines (never sourced): blank lines, `#` comments, optional `export `, and matching quotes are allowed; unknown keys are ignored.

### GitHub Actions Secrets

See the [workflow](../.github/workflows/release.yml) for secret names and consumers. Keep the updater signing key paired with `plugins.updater.pubkey`. Use separate base64 Developer ID Application and Apple Distribution certificates with their passwords. Supply the signing identity, team ID and App Store Connect key ID, issuer and base64 key. Restrict `HOMEBREW_TAP_TOKEN` to Contents write on `renhq-dev/homebrew-tap` only.

### Release Checklist

1. **Bump `package.json` to `X.Y.Z`**. Tauri reads this version at build time. Leave native manifests unchanged for host-only releases. When shipping native changes, also update these files together.

   - `src-tauri/Cargo.toml` (`version`), then run `cargo test` in `src-tauri/` to update `src-tauri/Cargo.lock`
   - `src-tauri/gen/apple/project.yml` (`CFBundleShortVersionString` and `CFBundleVersion`)
   - `src-tauri/gen/apple/ren_iOS/Info.plist` (`CFBundleShortVersionString` and `CFBundleVersion`)
   - `packaging/homebrew/ren.rb` (`version`)

2. **Update `CHANGELOG.md`** (Keep a Changelog format):
   - Move items under `## [Unreleased]` into a new `## [X.Y.Z] - YYYY-MM-DD` section (group under `Added`, `Changed`, `Fixed`, `Removed` as needed) and leave `## [Unreleased]` empty above it.
   - Update the bottom reference links: point `[Unreleased]` to `https://github.com/renhq-dev/ren/compare/vX.Y.Z...HEAD` and add `[X.Y.Z]: https://github.com/renhq-dev/ren/compare/vPREV...vX.Y.Z`.
   - Run `pnpm run i18n:whats-new:check` to confirm exact version, structure, and digest parity across enabled locales.
3. **Native API gate (rare):** only if the web build [needs a new native command](../src-tauri/AGENTS.md#adding-a-command) without a web fallback, bump `APP_NATIVE_API` and `MIN_NATIVE_API` together, and deploy that web build only after the new native apps ship.
4. **Verify locally:** run `pnpm run build && pnpm run check`, `pnpm run test:scripts`, `pnpm run test:daemon --all` and the [native checks](../src-tauri/AGENTS.md#verification). Exercise both tarballs with `node scripts/pack.mjs --out /tmp/ren-pack && node scripts/smoke-pack.mjs --dir /tmp/ren-pack`.
5. Push a conventional release commit to `main` and wait for [CI](TESTING.md#continuous-integration). Check `gh run list --branch main --workflow rust.yml --limit 3` separately because Check runs can fill the default list.
6. **Tag and push** once [approved](../AGENTS.md#shipping):
   ```sh
   git tag -a vX.Y.Z -m "ren vX.Y.Z"
   git push origin vX.Y.Z
   ```
7. **Post-release checks** once `.github/workflows/release.yml` finishes green:
   - **Mac releases only** — confirm the release notes, `.dmg`, `.app.tar.gz`, and `latest.json` are attached.
   - **npm:** confirm `npm view renhq version --prefer-online` and `npm view @renhq/daemon version --prefer-online` return `X.Y.Z` (bypasses stale local npm cache right after publish).
   - **Homebrew on Mac releases** — confirm `renhq-dev/homebrew-tap` updated `Casks/ren.rb` to `X.Y.Z` with the matching DMG SHA256.
   - **Website changelog:** update `renhq-dev/site` from `CHANGELOG.md` (following its own repo instructions) and confirm `https://renhq.dev/changelog#vX.Y.Z` is live.

## npm Packages and Homebrew

`node scripts/pack.mjs [--out <dir>] [--dist <dir>]` (after `pnpm run build`) stages and packs two lockstep packages into `.release/`, both at the root `package.json` version and `engines.node >=22.18.0`:

- **`@renhq/daemon`** bundles the daemon workspace, build ID and [patched dependencies](UPSTREAM_WORKAROUNDS.md). Preserve plugin ACP declarations, hoist runtime dependencies such as `node-pty` and keep conflicting leaf pins nested under their owners.
- **`renhq`** (`ren`) ships the web `dist/` and `bin/ren.mjs`, `server/cli.ts` compiled by esbuild for `node22` (Node won't strip types inside `node_modules`), and pins `@renhq/daemon` exactly.

npm 12 skips install scripts for global installs; neither package needs them (`node-pty` loads its prebuilt `spawn-helper`). `ren up` copies `dist/` into `<stateDir>/app` like `deploy`; the LaunchAgent runs `node <global>/renhq/bin/ren.mjs up`, which survives `npm i -g renhq@latest`.

One-time npm and Homebrew bootstrap (for a fresh org or fork):

1. Create the npm org, then publish the first version (or a `0.0.0-stage` placeholder) by hand from `.release/` (`npm publish <tgz> --access public`): npm can't attach a trusted publisher to a package that doesn't exist yet.
2. On each package's npm settings, add the GitHub Actions trusted publisher (`renhq-dev/ren`, workflow `release.yml`, with `Allow npm publish` enabled), then require 2FA and disallow bypass-2FA tokens.
3. Create the public `renhq-dev/homebrew-tap` repo and add the `HOMEBREW_TAP_TOKEN` secret. Users then run `brew install --cask renhq-dev/tap/ren`. The cask sets `auto_updates true` so routine Homebrew upgrades skip the app. Users can update in ren.

## Upgrading the Daemon

`packages/daemon/` is a maintained fork of Paseo, so upgrades are ports, not version bumps (baseline, kept names, and porting steps in [packages/daemon/UPSTREAM.md](../packages/daemon/UPSTREAM.md)):

1. Read Paseo's release notes for protocol, RPC, and feature-flag changes.
2. Check every **Removable when** in [docs/UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md) and every **Drop when** in `UPSTREAM.md`. Delete what no longer applies, with its guard and entry.
3. Bring in the changes with `pnpm run paseo`, following [Porting Upstream Fixes](../packages/daemon/UPSTREAM.md#porting-upstream-fixes), and move every vendored `version` and `@ren/*` pin to the new baseline together. Then run `pnpm install && pnpm run build:daemon && pnpm run test:daemon --all`.
4. Port changes to the Paseo app's `ACP_PROVIDER_CATALOG` and `ACP_PROVIDER_ICON_SVGS` into `packages/daemon/packages/protocol/src/acp-catalog.ts` (`acp-catalog.test.ts` pins the count).
5. Run `pnpm run check && pnpm run build`. If the [bundle check](ARCHITECTURE.md#bundle) fails, trace static imports and module preloads for eager catalogs, release notes, secondary UI or schemas.
6. Grep `node_modules/@ren/client/dist/*.d.ts` for changed RPC types and update `src/lib/daemon/daemon.ts`.
7. Smoke-test on a scratch daemon (`ren-daemon daemon run --home <dir>`).
8. After deploy, an operator can upgrade the running daemon via `ren up` with terminal preservation. Respect [live service restrictions](../AGENTS.md#live-services-and-host-isolation).
