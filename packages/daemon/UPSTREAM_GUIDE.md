# Working on the Paseo fork

## Recording a Change

Update the [delta ledger](UPSTREAM.md) alongside the code. Describe the current difference so a reader can understand it without Git history. Delete the entry when the difference disappears.

- For changed behavior, add one bullet under [Workspace Differences from Upstream](UPSTREAM.md#workspace-differences-from-upstream). Name the main file and explain any non-obvious reason. End temporary changes with **Drop when** and a condition someone can check.
- Delete upstream files with `pnpm run paseo remove <path>`. Explain the feature under **Removed** once, even if it spans several paths.
- Put gaps we own under [Fork Limits](UPSTREAM.md#fork-limits). Track [workarounds for external software](../../docs/UPSTREAM_WORKAROUNDS.md) separately.
- For every upstream commit, including skips, [record the decision](#porting-upstream-fixes) with the port.

## Baseline

[The Paseo manifest](paseo.json) pins the upstream repository, release tag and commit for the whole fork. Only `pnpm run paseo take <tag>` advances it. See [Records](UPSTREAM.md#records) for path rules and decision log conflicts. Keep the Apache-2.0 [license](LICENSE) and [attribution](../../NOTICE).

## Versioning

- Keep vendored package versions and internal pins at the baseline without its leading `v`. A `-ren.N` prerelease can fail plugin `requirements.ren` semver checks.
- Identify a build by `renBuild`, the first 12 hex characters of the [daemon build](../../scripts/build-daemon.mjs) input hash. The stamp in `packages/server/dist/.ren-build` also stores `renBuiltAt`, the original UTC build time even on cache hits. Both can be null when running from source. Compare `daemonVersion` and `renBuild` in `ren-daemon daemon status --json`. [ren up](../../server/up.ts) can restart a mismatched daemon with `--keep-terminals`. Observe [live service restrictions](../../AGENTS.md#live-services-and-host-isolation).
- Leave upstream protocol and storage versions intact. Version extensions separately, as with `REN_TERMINAL_WORKER_PROTOCOL_VERSION` (`renProtocolVersion`), compared only when upstream versions match. Prefix new wire capabilities in `CLIENT_CAPS` with `ren_`. Keep fork state in `config.ren`, `ren_*` tables or files under `server/ren/`.

## Layout & Cherry-Pick Hygiene

Preserve upstream text, comments and formatting so the next port has a small diff. Keep provider filenames, exports and internals aligned in `packages/server/src/server/agent/providers/` and `plugins/*-provider/`. Keep every supported harness.

Put additions under `packages/server/src/server/ren/`, `packages/protocol/src/ren/` or `packages/client/src/ren/`. Connect them with one import and call where possible. Keep tests beside them or in `*.ren.test.ts`. Remove unused features completely, including schemas and tests, one feature per commit.

Keep the [edge server](../../server/) in a separate process so web deploys and route restarts preserve daemon sessions and terminals.

## Renames

Fix mappings in [rename.mjs](../../scripts/paseo/rename.mjs) so `show`, `take` and `diff` agree. It also converts patch-package paths to pnpm conventions. The daemon defaults to `~/.ren-daemon` and ren passes `--home <stateDir>/daemon`.

Preserve names external systems read, including `paseo.sh` URLs, `X-Paseo-Install`, upstream repository URLs and `paseo-attachments/`. Codex stores the `paseo:<id>` provider key in threads, so renaming it breaks resume. Keep Pi markers, OpenCode bridge identifiers and provider-only exceptions in the mapping.

## Porting Upstream Fixes

Work from the repository root in release order. Paseo's main branch can lack release fixes.

1. Run `pnpm run paseo list` for the newest release or `list <tag>` for a specific release. The `take` command applies plain paths. Inspect `by hand` paths for build, patch or new directory changes. The tool skips `left out` paths. Investigate `!` for reverts or duplicates before using `--checked`. Each copy needs a decision.
2. Read `pnpm run paseo show <commit>` even for removed features. Look for equivalent code in ren. Take harness fixes and new harnesses by default. Ask the owner about optional features. Port manual merge resolutions by hand and record them as `adapt`.
3. From a clean tree, run `pnpm run paseo take <commit>`. It marks the pick pending. Resolve conflicts and inspect omitted changes, dependencies, new files and broken imports even on a clean merge. If you abandon the pick, undo the pending mark with the code.
4. Run `pnpm run build:daemon`. From the affected package, name individual test files to avoid picking up real end-to-end tests. Scrub inherited harness variables and use a temporary home.

   ```bash
   W="$(mktemp -d)"
   mkdir -p "$W/home" "$W/tmp"
   env -i PATH="$PATH" HOME="$W/home" TMPDIR="$W/tmp" ./node_modules/.bin/vitest run <test files> -t "<test name>"
   rm -rf "$W"
   ```

5. Stage the code, then run `pnpm run paseo record <take|adapt|skip> <commit> --reason "<why>"`. Use `take` for an exact match apart from removed paths, including fixes already present. For `adapt`, say what was included and omitted. Use `--checked` only after verifying a change the tool cannot trace. Commit the staged record with the code.
6. Once every decision is final, run `pnpm run paseo take <tag>`. Inspect unexplained files and manifest keys. Recover missing changes before accepting intentional differences with `--checked`. Read `pnpm run paseo diff` for revived deletions, stale callers and parallel implementations needing the same fix. Revisit every **Drop when** in the ledger. Run `pnpm run paseo check` and finish the [daemon upgrade checks](../../docs/RELEASING.md#upgrading-the-daemon) before committing. Have a model from another family review the sync.
