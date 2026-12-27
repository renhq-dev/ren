# ren daemon

Guide for `packages/daemon/`, `ren`'s fork of Paseo. The [root guide](../../AGENTS.md) applies here too. Read [UPSTREAM.md](UPSTREAM.md) before changing Paseo's code.

The goal is a small daemon with only what `ren`'s features need, that can still take Paseo's fixes easily.

## Where Code Goes

- **Paseo's files keep Paseo's text**, comments included. Make only the edit `ren` needs, with no tidying, and keep `ren` edits out of harness code where possible.
- **`ren`'s code** goes in a `ren/` folder inside each package, called with one import and one call. Its tests go there or in `*.ren.test.ts`.
- **Unused features** are deleted completely, schemas and tests included, one per commit. Delete Paseo's files with `pnpm run paseo remove <path>`. Every harness Paseo supports is a `ren` feature.
- **New small, fast models** also go in `packages/daemon/packages/server/src/server/ren/warm-helper/curated-models.ts`, the only list `Auto` runs.
- **Every change to Paseo's behavior** goes in UPSTREAM.md in the same change. If it's temporary, add **Drop when**.

## Rules

- Never restart, stop, or signal a running daemon from an agent turn: it may be running your own thread. Test on a scratch one with its own `--home`.
- Don't treat a timeout as proof that the daemon needs a restart.
- Fail with a typed error instead of returning a silent default.
- Use relative `.js` import paths in shipped server code. Node can't resolve `@server/*` aliases in production.
- Prefer a real database, file system, and Git repository to mocks. Fix the cause of a flaky test instead of deleting it.
- Don't add code comments.

## Commands

Run these from the repository root. Paseo's own `npm run` instructions don't apply.

- `pnpm run paseo` is the only way to bring in Paseo's changes. Run `pnpm run paseo check` before committing daemon changes.
- `pnpm run build:daemon` type-checks and builds protocol, client, plugin and server, bundles the CLI with esbuild, and reuses matching builds.
- `pnpm run test:daemon [suite|--all]` defaults to `protocol client plugin server cli`. Other suites are `plugins providers e2e`. Run `--all` on syncs/releases.
- To run one test file, use the scrubbed environment in [Porting Upstream Fixes](UPSTREAM.md#porting-upstream-fixes), step 4.
