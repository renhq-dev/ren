# ren daemon

The [root guide](../../AGENTS.md) applies here. Read the [fork guide](UPSTREAM_GUIDE.md) before changing the Paseo fork. Consult the [delta ledger](UPSTREAM.md) when syncing or checking a subsystem.

Never stop, restart or signal a running daemon from an agent turn. It may own your thread. A timeout alone doesn't justify a restart. Use a scratch daemon with its own `--home`.

## Daemon conventions

- Add new small, fast models to `packages/daemon/packages/server/src/server/ren/warm-helper/curated-models.ts`. Auto only uses that list.
- Use relative `.js` imports in shipped server code. Node can't resolve `@server/*` in production. Fail with typed errors instead of silent defaults.
- Prefer real databases, files and Git repos. Fix flakes at their source.

## From the repository root

- Port only through `pnpm run paseo`. Run `pnpm run paseo check` before committing daemon changes.
- Run `pnpm run build:daemon`, then `pnpm run test:daemon [suite|--all]`. Include `--all` for syncs and releases.
- For individual files use the [scrubbed environment in step 4](UPSTREAM_GUIDE.md#porting-upstream-fixes). Ignore upstream npm instructions.
