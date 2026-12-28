# Releasing and Maintaining ren

Covers native app development (`src-tauri/`), web deploys, GitHub/TestFlight releases, and upgrading the daemon. For installation and everyday use, see [README.md](../README.md); for the command ACL, `ServerPin`, and native checks, see [src-tauri/AGENTS.md](../src-tauri/AGENTS.md).

## Native App Development

`src-tauri/` wraps `ren` in Tauri v2 for macOS, iPhone, and iPad. Both apps load the web build from `ren`'s server so `/api/*`, `/local-*`, and `/ws` stay same-origin. [AGENTS.md](../AGENTS.md#shipping) says which changes need a native build, and when `deploy:ios` or a `v*` tag may run.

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

```sh
pnpm run deploy
```

Run from a clean checkout at `origin/main`. `deploy` runs `build:daemon` (reuses builds keyed by the daemon tree, lockfile, and build script), builds into a temporary directory, checks the [initial JavaScript graph](ARCHITECTURE.md#bundle) with `scripts/check-bundle.mjs`, and publishes to `~/.local/state/ren/app`: hashed assets first (superseded assets kept 24 h), then `index.html`, then `manifest.json`. Open clients never auto-reload; they offer `Update ready` with `Reload` (or prompt for a native update when `minNativeApi` exceeds the shell).

A deploy restarts nothing. [What to restart](ARCHITECTURE.md#what-to-restart) covers changes to server modules and the daemon.

## Release the Apps

Pushing a `v*` tag matching `package.json`'s `version` triggers `.github/workflows/release.yml`:

- **`check` & `a11y`:** run on `ubuntu-latest`; `check` matches the tag to `package.json` and runs `pnpm run verify`, `pnpm run test`, and `pnpm run test:scripts`, while `a11y` runs `pnpm run a11y -- --built` sharded across 4 runners in parallel.
- **`macos-release`:** waits for `check` and `a11y`, runs macOS-specific LaunchAgent plist checks (`server/service.test.ts`), extracts the matching section from `CHANGELOG.md` (`scripts/release-notes.mjs`), builds Apple silicon `ren.app`, signs and notarizes it, and publishes a GitHub release with those notes, `.dmg`, signed `.app.tar.gz`, and `latest.json`. Installed Mac apps fetch `releases/latest/download/latest.json` without credentials, so auto-updates work only while the repo (or mirror) is public.
- **`ios-testflight`:** waits for `macos-release`, builds a signed IPA with build number `GITHUB_RUN_NUMBER` and uploads it to TestFlight.
- **`ios-testflight-distribute`:** runs on `ubuntu-latest` after `ios-testflight` on tagged releases, waits for App Store Connect to mark the uploaded build `VALID`, attaches it to the `Public Beta` external group, and submits it for Beta App Review (`scripts/asc-build.mjs distribute`).
- **`npm-publish`:** waits for `macos-release`, runs `pnpm run build` and `node scripts/pack.mjs`, installs both tarballs into a scratch prefix and boots their daemon, then publishes `@renhq/daemon` and `renhq` with `--provenance` through npm Trusted Publishing (OIDC, no token), skipping a version npm already has.
- **`homebrew-tap`:** waits for `macos-release`, hashes the release's `ren_<version>_aarch64.dmg`, renders [packaging/homebrew/ren.rb](../packaging/homebrew/ren.rb) into `Casks/ren.rb` in `renhq-dev/homebrew-tap`, and pushes it.

Run `workflow_dispatch` from the Actions tab for a dry run (builds workflow artifacts and runs `npm publish --dry-run`; skips the tap); tick `upload_testflight` to also upload that untagged iOS build.

### Upload to TestFlight from This Mac

`pnpm run deploy:ios` (`scripts/deploy-ios.sh`) builds and uploads between tagged releases:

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

| Secret | Purpose |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Minisign private key matching `plugins.updater.pubkey` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password for the signing key |
| `APPLE_CERTIFICATE` | Base64 `.p12` of the Developer ID Application cert |
| `APPLE_CERTIFICATE_PASSWORD` | Its password |
| `APPLE_SIGNING_IDENTITY` | Cert name (e.g. `Developer ID Application: Name (TEAMID)`) |
| `APPLE_API_KEY` | App Store Connect API key ID (notarization, provisioning, upload) |
| `APPLE_API_ISSUER` | Its issuer ID |
| `APPLE_API_KEY_P8` | Base64 `.p8` key file |
| `APPLE_TEAM_ID` | Apple Developer team ID |
| `IOS_DISTRIBUTION_CERTIFICATE` | Base64 `.p12` of the Apple Distribution cert |
| `IOS_DISTRIBUTION_CERTIFICATE_PASSWORD` | Its password |
| `HOMEBREW_TAP_TOKEN` | Fine-grained PAT with `Contents: write` on `renhq-dev/homebrew-tap` only |

### Release Checklist

1. **Bump the version to `X.Y.Z` everywhere:**
   - `package.json` (`version` — `src-tauri/tauri.conf.json` reads `../package.json`)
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
5. **Commit and push `main`:** use a conventional commit (`chore(release): prepare vX.Y.Z`) and wait for [the triggered workflows](TESTING.md#continuous-integration) on `main` to pass (check `gh run list --branch main --workflow rust.yml --limit 3` explicitly since `gh run list --limit 5` can be filled by `Check`; GitHub `xcode-27` capacity queues can delay `macos-release` and `ios-testflight`).
6. **Tag and push** once [approved](../AGENTS.md#shipping):
   ```sh
   git tag -a vX.Y.Z -m "ren vX.Y.Z"
   git push origin vX.Y.Z
   ```
7. **Post-release checks** once `.github/workflows/release.yml` finishes green:
   - **GitHub Release:** confirm the release notes, `.dmg`, `.app.tar.gz`, and `latest.json` are attached.
   - **npm:** confirm `npm view renhq version --prefer-online` and `npm view @renhq/daemon version --prefer-online` return `X.Y.Z` (bypasses stale local npm cache right after publish).
   - **Homebrew:** confirm `renhq-dev/homebrew-tap` updated `Casks/ren.rb` to `X.Y.Z` with the matching DMG SHA256.
   - **TestFlight:** `ios-testflight-distribute` automatically attaches the processed build to `Public Beta` and submits it for Beta App Review (while `Internal` receives every build automatically).
   - **Website changelog:** update `renhq-dev/site` from `CHANGELOG.md` (following its own repo instructions) and confirm `https://renhq.dev/changelog#vX.Y.Z` is live.

## npm Packages and Homebrew

`node scripts/pack.mjs [--out <dir>] [--dist <dir>]` (after `pnpm run build`) stages and packs two lockstep packages into `.release/`, both at the root `package.json` version and `engines.node >=22.18.0`:

- **`@renhq/daemon`** (`ren-daemon`) bundles `@ren/{cli,server,client,protocol,plugin}` (including `server/dist/.ren-build`), pnpm-patched dependencies such as `@opencode-ai/sdk`, an esbuild bundle of `@opencode/client`'s Promise entrypoints (without `effect`), and `@anthropic-ai/claude-agent-sdk`'s JavaScript (without its platform binaries; see [docs/UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md)) as `bundleDependencies`. The packer omits server test fixtures, declarations for runtime-only packages and redundant CLI dependencies already bundled by esbuild. It hoists external dependencies such as `node-pty` to `@renhq/daemon` and nests conflicting leaf pins under their owners, preserving the plugin’s ACP type declarations.
- **`renhq`** (`ren`) ships the web `dist/` and `bin/ren.mjs`, `server/cli.ts` compiled by esbuild for `node22` (Node won't strip types inside `node_modules`), and pins `@renhq/daemon` exactly.

npm 12 skips install scripts for global installs; neither package needs them (`node-pty` loads its prebuilt `spawn-helper`). `ren up` copies `dist/` into `<stateDir>/app` like `deploy`; the LaunchAgent runs `node <global>/renhq/bin/ren.mjs up`, which survives `npm i -g renhq@latest`.

One-time npm and Homebrew bootstrap (for a fresh org or fork):

1. Create the npm org, then publish the first version (or a `0.0.0-stage` placeholder) by hand from `.release/` (`npm publish <tgz> --access public`): npm can't attach a trusted publisher to a package that doesn't exist yet.
2. On each package's npm settings, add the GitHub Actions trusted publisher (`renhq-dev/ren`, workflow `release.yml`, with `Allow npm publish` enabled), then require 2FA and disallow bypass-2FA tokens.
3. Create the public `renhq-dev/homebrew-tap` repo and add the `HOMEBREW_TAP_TOKEN` secret. Users then run `brew install --cask renhq-dev/tap/ren`; the cask sets `auto_updates true` because the Tauri updater keeps `ren.app` current.

## Upgrading the Daemon

`packages/daemon/` is a maintained fork of Paseo, so upgrades are ports, not version bumps (baseline, kept names, and porting steps in [packages/daemon/UPSTREAM.md](../packages/daemon/UPSTREAM.md)):

1. Read Paseo's release notes for protocol, RPC, and feature-flag changes.
2. Check every **Removable when** in [docs/UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md) and every **Drop when** in `UPSTREAM.md`. Delete what no longer applies, with its guard and entry.
3. Bring in the changes with `pnpm run paseo`, following [Porting Upstream Fixes](../packages/daemon/UPSTREAM.md#porting-upstream-fixes), and move every vendored `version` and `@ren/*` pin to the new baseline together. Then run `pnpm install && pnpm run build:daemon && pnpm run test:daemon --all`.
4. Port changes to the Paseo app's `ACP_PROVIDER_CATALOG` and `ACP_PROVIDER_ICON_SVGS` into `packages/daemon/packages/protocol/src/acp-catalog.ts` (`acp-catalog.test.ts` pins the count).
5. Run `pnpm run check && pnpm run build`. If the [bundle check](ARCHITECTURE.md#bundle) fails, trace static imports and module preloads for eager catalogs, release notes, secondary UI or schemas.
6. Grep `node_modules/@ren/client/dist/*.d.ts` for changed RPC types and update `src/lib/daemon/daemon.ts`.
7. Smoke-test on a scratch daemon (`ren-daemon daemon run --home <dir>`).
8. Deploy, then run `pnpm run up` (or `ren up`) to upgrade the running daemon with `--keep-terminals`.
