# ren daemon

Follow [live service restrictions](../../AGENTS.md#live-services-and-host-isolation). A timeout alone never justifies a restart. Test against a scratch daemon with its own `--home`.

Read the [fork guide](UPSTREAM_GUIDE.md) before changing vendored code. Use the [delta ledger](UPSTREAM.md) for subsystem lookup and syncs. Port through `pnpm run paseo`.

- Add small, fast models to [the curated list](packages/server/src/server/ren/warm-helper/curated-models.ts) for Auto selection.
- Use relative `.js` imports in shipped server code. Node can't resolve `@server/*` in production. Surface typed errors instead of silent defaults.
- Follow [tsconfig.ren.json](tsconfig.ren.json) strictness in `**/ren/**`: discriminated unions, no unsafe casts or suppressions.
- Prefer real databases, files and Git repos. Fix flakes at their source.

Run the [daemon checks](../../docs/TESTING.md#required-checks-by-change-type) from the repository root before committing. For individual tests use the [scrubbed environment](UPSTREAM_GUIDE.md#porting-upstream-fixes).
