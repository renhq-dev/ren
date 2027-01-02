# Architecture

## Processes and ownership

The daemon owns threads, terminals, worktrees and credentials. The edge serves web assets and proxies WebSockets. Vite mounts the same routes. Respect [live service restrictions](../AGENTS.md#live-services-and-host-isolation).

[App.tsx](../src/App.tsx) builds three runtimes in order. Match state to its lifetime.

1. [Core](../src/lib/shell/coreRuntime.ts) owns the connection, host registry, sidebar, usage, optimistic sends and plugin stores across navigation.
2. [Workspace](../src/lib/shell/workspaceRuntime.ts) resolves selection, drafts, peeks and thread scope. Its `present` method binds the visible workspace to layout.
3. [Shell](../src/lib/shell/shellRuntime.ts) creates layout, calls `present` and coordinates boot, shortcuts, dialogs, notices and updates. Global overlays mount outside the lazy shell.

Keep logic in `src/lib/`. In [components](../src/components/) start with the owning feature. Move domain widgets to `shared/` when reused across features. Reserve `ui/` for domain-free primitives.

### What to restart

Web deploys restart nothing. Restart the edge for `server/` and its transitive imports without interrupting terminals or sessions. After [daemon builds](TESTING.md#required-checks-by-change-type), operators can restart from `Settings › Hosts` or via `pnpm run service:restart`. [Build mismatches](../packages/daemon/UPSTREAM_GUIDE.md#versioning) can make `ren up` restart the daemon too.

## Browser support

[Vite targets](../vite.config.ts) Chrome/Edge 121+, Firefox 128+, Safari and WKWebView 17+ for JS and CSS. Preserve interaction, accessibility and data at this floor. Track [fallback removal conditions](UPSTREAM_WORKAROUNDS.md).

## Security boundaries

### Edge server

Node runs checkout sources directly, so keep `.ts` extensions through shared imports. Pair [EDGE_ROUTES](../src/lib/platform/edgeContract.ts) with [handlers](../server/localRoutes.ts) and choose a [request policy](../server/httpUtils.ts).

- Require an allowed Host. `hasAllowedOrigin` permits a missing Origin but rejects foreign hosts. Writes, file opening and live dictation require `hasStrictOrigin`, including a matching scheme.
- Expose only the edge remotely. For loopback, `isLocalRequest` checks peer and Host and rejects forwarding headers because Tailscale Serve connects from loopback.
- Remote access status allows same-origin reads. Changing remote access or restarting requires strict origin and loopback. Only unmanaged macOS services flush `202` before detached restart with terminal preservation. Other hosts return `501` for client fallback.
- Host updates require loopback even for reads. Only direct or forwarded admins with `daemon.manage` can call `ren-host-update`. The daemon supplies its server ID. Never move the installation binding in `owner.json` while running.
- Persist explicit requests in `pending-update.json`. Resolve a stable version or `latest`, recheck idle work under the expiring admission fence and verify the relaunched bundle and daemon before clearing.
- Honor `TAILSCALE_BIN` and `LAUNCHCTL_BIN` or [sandbox tests](TESTING.md#seeded-qa-sandbox) can control real services.
- Resolve [local media](../server/localMediaRoutes.ts) to regular files within allowed roots after following symlinks. Limit visuals to HTML under the state directory's `visuals/`. Reject executables and launchers for open actions. Send `nosniff` and sandbox SVGs.
- Block framing, objects, base URLs and referrer leakage on main HTML including SPA fallback, HEAD and 304. Keep `VISUAL_CSP` separate. Store keys with mode `0600` and return only hints.

### Hosts and `data-host-id`

[Host keys](../src/lib/daemon/hostRef.ts) use bare IDs for primary and `<hostId>:<id>` for peers, including in URLs. Rebase outgoing links with `rebaseThreadLinksForHost` and preserve `ThreadLinkOrigin` on restore and recall. Cross-host parents need both server and agent IDs.

Route Git, previews, images and visuals through the owning client. Disconnected peers return `null`. Never fall back to primary. Finder and local routes stay local. An empty marker means primary. A missing marker permits composer-host preview fallback but never authorizes local actions.

Authenticated links route tools one hop either way. Explicit hosts win. Hide reverse peers. Sidebar control requires a live connection and detach stays local.

### Untrusted content

Rebuild static visuals in Shadow DOM from allowlists. Permit base64 images, fragment or image-data CSS URLs and HTTP(S), mailto or fragment links. Scripts, handlers, canvas and animated SVG require `VisualDialog`.

Grant its iframe only `allow-scripts`. Require standards mode, CSP first in the head and one bridge token for `srcdoc`. Reject base tags, refresh and relative links. Only local files may fall back to `/local-visual` with header CSP. The [native shell](../src-tauri/AGENTS.md#security) treats pinned pages as remote.

## Daemon protocol

### Several hosts

[HostRegistry](../src/lib/shell/hostRegistry.ts) shares session, profiles and connection state per host through `get`. For changing views, [select](../src/lib/harnesses/hostScope.ts) retains the host catalog and times reconnect notices per view. Primary owns folders, pins, unreads and sort. Wait for peer sidebar sync to settle before reading it.

[hostPool](../src/lib/daemon/hostPool.ts) separates live `connectedChannels` from `listedChannels`, which retain rows through brief outages. Settled lists include failures. `catalogLoaded` needs authoritative threads and locations plus a successful project list. Use `peerSnapshot` for [navigation, selection and usage](TESTING.md#multi-host).

### Recovery and ordering

- Key subscriptions by client, epoch and IDs. Retain state across connection changes. An open socket can be dead after wake. Let `recoverOnWake` verify it or reconnect. Use `subscribeWithRenewal` for fallible subscriptions and refetch on restoration.
- Subscribe to the timeline before fetching page one. Preserve `expectedProvider` and `historyDiverged` when narrowing handles. A failed catch-up must keep `behind` set so auto-read cannot acknowledge missing work. Respect `seqStart` for coalesced rows.
- `Send now` steers the active turn. A composer reply can answer the active prompt while queued sends leave it open. Auto-read clears finished attention independently of explicit unreads.
- Keep daemon-confirmed choices during a harness switch. Never reuse a permission mode across harnesses. A missing mode blocks send.
- Fork at a message ID or cursor. A checked-out branch can resolve to an existing location. Preserve unknown config keys and check `expectedRevision`. Qualify branch diffs with `baseRef` and `mergeBase: true`.
- Upload via `uploadFile`. Omit `workspaceId` for terminals that must survive archive. Send xterm responses as `query_reply`. Include the schedule timezone.

### Native daemon features

In-process plugins bypass `pluginsEnabled` and `listPlugins()`. Consult [RPC schemas](../packages/daemon/packages/protocol/src/ren/plugin-rpc-schemas.ts). Deep-merge config patches. Change instructions via RPC only.

Exclude background and plugin-wrapped launches from API key mode. Omit key sessions from subscription usage. Archive ends PR watches. Deletion removes them.

[Dictation](../src/lib/dictation/dictationChoice.ts) saves host enablement before engine changes. Downloading a speech model doesn't select it. On quota exhaustion Gemini Live can replay audio once through enabled host dictation.

## State

An immediate read after a Solid setter sees the previous commit. Compose writes with updater functions. Refs run before connection without an owner. Use ref factories for cleanup and `onSettled` for [mounted layout](TESTING.md#vitest).

- Drafts prefer explicit context, then the host-qualified default even offline, then the host's sole project. Browsing previews a peer. Switching drops uploads and refreshes fork context.
- [Navigation](../src/lib/timeline/stageSwitch.ts) follows the target. Read visible data by presented ID until timeline and inspector switch together. Hold target-only stores with `createHeld`. Block actions without losing composer focus.
- [bindOverlay](../src/lib/interaction/overlay.ts) ties cleanup to the owner and replaces transient popovers. Persistent search survives. The top modal's `offline` metadata tells [appNotices](../src/lib/shell/appNotices.ts) whether to use its notice, resolve its host or defer to its own pane. The drawer suppresses stage notices. `DialogBackdrop` shares one scrim. The media viewer draws a separate backdrop.

## Type safety and guardrails

Keep strictness uniform across [app](../tsconfig.json), [Node/scripts](../tsconfig.node.json), and [ren-owned daemon](../packages/daemon/tsconfig.ren.json) TypeScript (`strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `erasableSyntaxOnly`), plus [builtin plugins](../packages/daemon/plugins/tsconfig.json).

- Model multi-branch UI, async, and protocol state as discriminated unions with exhaustive `switch` statements (no redundant `default:` cases) instead of colliding boolean or nullable bags.
- Validate untrusted boundaries once (JSON, RPC/WebSocket payloads, storage, URLs, DOM) using shared guards like `isRecord` or Zod schemas. Trust strict types internally; omit unreachable defensive fallbacks and silent defaults.
- Fix root causes when compiler, [oxlint](../oxlint.config.ts), [stylelint](../stylelint.config.mjs), or [knip](../knip.json) fail. Never silence errors with `as`, `!`, inline disable comments, `@ts-ignore`/`@ts-expect-error` outside negative type tests, or widened overrides.
- Put mechanical checks in the fastest owning layer: TypeScript for types and exhaustiveness, [custom oxlint rules](../scripts/oxlint-ren.mjs) for local AST/JSX/API boundaries, [contract tests](../src/test/contracts/) for cross-file invariants, and prose docs only for judgment calls linters cannot check.

## Bundle

Connect while loading the shell. Wait for boot gates before reveal and for plugin snapshots and visual documents before measuring rows. Keep Settings navigation behind a lazy boundary and lazy-load each Settings page on demand. Trace [static imports and preloads](../scripts/check-bundle.mjs) when startup grows.

## Localization

[Language selection](../src/lib/i18n/locales.ts) prefers dev or QA `?lang=`, Apple per-app locale, saved language, browser preferences, then English. Explicit Chinese script wins over region. Defer release notes until open.

## Lists and hover

Stable keys preserve focus across replacements. Keep standalone Markdown images mounted through edits. `attachHoverGlide` appends its plane last, changing child counts and `:last-child`.

## Scrolling and motion

Follow growth at the tail and hold reading position during late layout. Pane glides counter-translate clipped content because WebKit animates clip paths on the main thread. Lock xterm width during travel and resize the PTY once at rest.

## Rejected Approaches

Revisit only with new evidence.

- Timeline `content-visibility: auto` estimates corrupt anchors. Batch mounting causes pop-in and fights wheel input. Tail projection adds overhead. Byte caps and background eviction break warm switches. Trim inactive threads on writes.
- Runways, JS message morphs and wheel locks fight native scrolling. Momentum defeats `scrollend` cooldowns.
- Virtualize files and diffs over 400 lines with in-pane find over the backing rows. Clamp to the last full viewport. `hidden="until-found"` can't search unmounted content.
- Streaming Markdown drafts have unstable boundaries. Lists, quotes and indented code need the next block to settle. Avoid highlight prefix splits, mid-stream span unwrapping and global selection listeners.
- Main-thread animation loops and View Transitions conflict with compositor timing. Safari 17 needs [sampled springs](UPSTREAM_WORKAROUNDS.md#sampled-keyframes-instead-of-linear-springs). Native overlay replacements must preserve focus, Escape order and springs.
- `field-sizing: content` misses the browser floor and composer grid precision. `AbortSignal.any()` requires Safari 17.4.
- Strict `script-src` and Trusted Types require reworking visual `srcdoc`.
