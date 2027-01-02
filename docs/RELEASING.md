# Releasing and Maintaining ren

See [setup](SETUP.md), [shipping permissions](../AGENTS.md#shipping) and the [native ACL](../src-tauri/AGENTS.md#security).

## Native App Development

Start the [main checkout dev server](../AGENTS.md#live-services-and-host-isolation) before `pnpm run tauri:dev`. To install a Mac build use `pnpm run deploy:app`. Override `/Applications/ren.app` with `REN_APP_DEST` ending in `.app`. Updater signatures require `TAURI_SIGNING_PRIVATE_KEY`.

When signing a fork, change the team and bundle IDs in [Tauri](../src-tauri/tauri.conf.json) and the [Xcode project](../src-tauri/gen/apple/project.yml). Set `APPLE_DEVELOPMENT_TEAM` to match. Run `pnpm exec tauri ios init` after changing `tauri.conf.json` iOS settings, and `pnpm exec tauri icon` from a `1024px` opaque source to regenerate icons.

```sh
pnpm exec tauri ios dev "iPhone 17 Pro"
pnpm exec tauri ios dev --open            # choose a device in Xcode
pnpm exec tauri ios build                 # IPA in src-tauri/gen/apple/build
```

In a worktree, share one [build cache](../src-tauri/AGENTS.md#verification) between Cargo, Clippy, and Tauri commands. Use [shell previews](TESTING.md#layout-and-interaction) for web changes.

## Deploy Web Updates

Run `pnpm run deploy` from a clean checkout at `origin/main`. It builds the daemon, checks the [web bundle](ARCHITECTURE.md#bundle) and publishes hashed assets before `index.html` and `manifest.json` under `~/.local/state/ren/app`. Old assets survive 24 hours for existing tabs. Clients offer Reload or a native update if the shell is too old. Deploy restarts nothing. See [what to restart](ARCHITECTURE.md#what-to-restart).

## Release the Apps

A `v*` tag matching the package version triggers the [release workflow](../.github/workflows/release.yml). After checks and accessibility scans, npm smoke-tests both tarballs and publishes with provenance through Trusted Publishing. It skips published versions and runs independently of the Mac build.

- The first tag builds the Mac app. Later tags build it only when `src-tauri/` or `packaging/homebrew/ren.rb` changed since the previous reachable `v*` tag. A signed, notarized Apple silicon release updates the tap from the DMG hash and [cask template](../packaging/homebrew/ren.rb).
- Managed hosts ship three tarballs and a signed `host-latest.json`. Host-only releases use `--latest=false`. The `managed-host` Cargo feature is enabled by default for Apple silicon releases. Run `node scripts/pack-host.mjs` after a web build (Linux needs `patchelf`), then `node scripts/smoke-pack-host.mjs`. Keep the [Linux installer](../scripts/install-host.sh) key in sync with Tauri.
- Host-only tags leave the previous Mac release and tap in place. The app checks public metadata at `releases/latest/download/latest.json`. Only a user request downloads, verifies, installs and restarts the app.
- Manual dispatch dry-runs npm by default. Enable `build_macos_app` on a branch for workflow artifacts or on a matching version tag to publish the Mac release and update the tap even without input changes. Dispatch never publishes to npm.

### Ship TestFlight Separately

Tags skip iOS. Ship when the native app changes in `src-tauri/` or before the current TestFlight build expires after 90 days. Compatible web updates load from the host.

Run **Release** manually on the desired ref with `upload_testflight` enabled. This skips the npm dry run. The Mac build remains opt-in. After checks, the workflow uploads the `package.json` version with build number `GITHUB_RUN_NUMBER` to Internal TestFlight. Also enable `distribute_public_beta` to wait for processing, attach that build to Public Beta and submit for Beta App Review. Confirm the intended groups in App Store Connect. Distribution alone does nothing.

### Upload to TestFlight from This Mac

Only run [the local uploader](../scripts/deploy-ios.sh) with [explicit authorization](../AGENTS.md#shipping). Start with a clean `src-tauri/gen/apple/ren_iOS/Info.plist`. Pass a build number with `pnpm run deploy:ios 12` or omit it for the next App Store Connect number. Avoid collisions with `GITHUB_RUN_NUMBER`.

Place `apple-dist.p12`, `apple-dist.pass` and `AuthKey_<APPLE_API_KEY>.p8` under `REN_SIGNING_DIR` (default `<stateDir>/signing`). Set `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_DEVELOPMENT_TEAM` and `REN_ASC_APP_ID` in the environment or `deploy.env` there. Environment wins. The script parses key-value lines without executing shell code.

The uploader puts a temporary keychain first, stages a missing API key under `~/.appstoreconnect/private_keys`, builds and verifies the IPA and uploads with `xcrun altool`. On exit it restores the search list and plist and removes only its temporary keychain and staged key.

### GitHub Actions Secrets

See the [workflow](../.github/workflows/release.yml) for secret names and consumers. Keep the updater signing key paired with `plugins.updater.pubkey`. Use separate base64 Developer ID Application and Apple Distribution certificates with their passwords. Supply the signing identity, team ID and App Store Connect key ID, issuer and base64 key. Restrict `HOMEBREW_TAP_TOKEN` to Contents write on `renhq-dev/homebrew-tap` only.

### Release Checklist

1. Preview `pnpm run release:bump X.Y.Z --dry-run`. Omit `--dry-run` to update the manifests and cask. Follow with `cargo test` in `src-tauri/` to sync Cargo.lock. For host-only releases use `--host-only` to update just package.json.
2. Move Unreleased entries into a dated version section in [CHANGELOG.md](../CHANGELOG.md). Leave an empty Unreleased section above it. Update both comparison links. Refresh [localized notes](../src/lib/i18n/whats-new/locales/) and run the [i18n checks](TESTING.md#required-checks-by-change-type).
3. If a [required native command](../src-tauri/AGENTS.md#adding-a-command) raises the compatibility floor, ship native apps before deploying the dependent web build.
4. Run `pnpm run build && pnpm run check`, `pnpm run test:scripts`, `pnpm run test:daemon --all` and [native checks](../src-tauri/AGENTS.md#verification). Exercise both tarballs with `node scripts/pack.mjs --out /tmp/ren-pack && node scripts/smoke-pack.mjs --dir /tmp/ren-pack`.
5. Push a conventional release commit to `main` and wait for [CI](TESTING.md#continuous-integration). Check `gh run list --branch main --workflow rust.yml --limit 3` separately because Check runs can fill the default list.
6. With [approval](../AGENTS.md#shipping), run `git tag -a vX.Y.Z -m "ren vX.Y.Z"` and `git push origin vX.Y.Z`.

After the release workflow finishes, confirm both `npm view renhq version --prefer-online` and `npm view @renhq/daemon version --prefer-online` report the intended version. For Mac releases check the release notes, DMG, app archive and `latest.json`, then verify the tap's cask version and DMG checksum. Update `renhq-dev/site` from the changelog following its repository instructions and confirm the version at `https://renhq.dev/changelog#vX.Y.Z`.

## npm Packages and Homebrew

After `pnpm run build`, `node scripts/pack.mjs` stages both packages in `.release/` at the root package version. Use `--out` and `--dist` for custom paths.

- **`@renhq/daemon`** bundles the daemon workspace, build ID and [patched dependencies](UPSTREAM_WORKAROUNDS.md). Preserve plugin ACP declarations, hoist runtime dependencies such as `node-pty` and keep conflicting leaf pins nested under their owners.
- **`renhq`** (`ren`) ships the web `dist/` and `bin/ren.mjs`, `server/cli.ts` compiled by esbuild for `node22` (Node won't strip types inside `node_modules`), and pins `@renhq/daemon` exactly.

Global installs must work with scripts disabled. Keep the prebuilt `node-pty` helper and the stable `bin/ren.mjs` path used by the [LaunchAgent](SETUP.md#background-service).

### Bootstrapping a new org or fork

1. Create the npm org, then publish the first version (or a `0.0.0-stage` placeholder) by hand from `.release/` (`npm publish <tgz> --access public`). npm can't attach a trusted publisher to a package that doesn't exist yet.
2. On each package's npm settings, add the GitHub Actions trusted publisher (`renhq-dev/ren`, workflow `release.yml`, with `Allow npm publish` enabled), then require 2FA and disallow bypass-2FA tokens.
3. Create the public `renhq-dev/homebrew-tap` repo and add the `HOMEBREW_TAP_TOKEN` secret. Users then run `brew install --cask renhq-dev/tap/ren`. The cask sets `auto_updates true` so routine Homebrew upgrades skip the app. Users can update in ren.

## Upgrading the Daemon

1. Read Paseo's release notes for protocol, RPC, and feature-flag changes.
2. Check every **Removable when** in [docs/UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md) and every **Drop when** in the [delta ledger](../packages/daemon/UPSTREAM.md). Delete what no longer applies, with its guard and entry.
3. Follow the [fork guide](../packages/daemon/UPSTREAM_GUIDE.md#porting-upstream-fixes) to port the release. `pnpm run paseo take <tag>` updates vendored versions and `@ren/*` pins together. Run `pnpm install` and the [daemon sync checks](TESTING.md#required-checks-by-change-type).
4. Port changes to the Paseo app's `ACP_PROVIDER_CATALOG` and `ACP_PROVIDER_ICON_SVGS` into `packages/daemon/packages/protocol/src/acp-catalog.ts` (`acp-catalog.test.ts` pins the count).
5. Run `pnpm run check && pnpm run build`. If the [bundle check](ARCHITECTURE.md#bundle) fails, trace static imports and module preloads for eager catalogs, release notes, secondary UI or schemas.
6. Compare the built client declarations with the [client adapter](../src/lib/daemon/client.ts) and [domain aliases](../src/lib/daemon/domain.ts) for changed RPC types.
7. Smoke-test on a scratch daemon (`ren-daemon daemon run --home <dir>`).
8. Follow [operator restart guidance](ARCHITECTURE.md#what-to-restart) after deploying.
