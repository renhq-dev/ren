# Architecture

## Processes & Module Boundaries

The daemon (`:6768`) owns threads, terminals, worktrees and credentials. The edge (`:5173`) serves the web build and same-origin HTTP and WebSocket routes for browsers, PWAs and Tauri. Vite (`:5174`) mounts the same routes. Keep global listeners in their existing owners and route plugin calls through `invokeRenRpc`.

Check [allowed folder imports](../src/test/contracts/folderImports.json) before adding dependencies. Look up [edge routes](../src/lib/platform/edgeContract.ts), [plugin RPC schemas](../packages/daemon/packages/protocol/src/ren/plugin-rpc-schemas.ts) and [native shell commands](../src-tauri/src/bridge.json) in their registries.

### What to restart

- Node loads `server/` and transitive `src/lib/` imports once. Keep `.ts` extensions and restart the serving process after edits. An edge-only restart preserves sessions and terminals.
- Rebuild daemon changes with `pnpm run build:daemon`. Operators can restart from `Settings › Hosts` or with `pnpm run service:restart`. On a [version or build mismatch](../packages/daemon/UPSTREAM_GUIDE.md#versioning), `ren up` can also restart the daemon. Follow [agent restrictions](../AGENTS.md#live-services-and-host-isolation).

## Browser Support

- **Floor:** Chrome/Edge 121+, Firefox 128+, Safari & iOS/iPadOS WKWebView 17+ (`macOS 14.0+`, `iOS 17.0+`); `vite.config.ts` sets `build.target` + `build.cssTarget` to match.
- Preserve interactions, accessibility and data at the floor. Prefer small fallbacks to polyfills and [track removal conditions](UPSTREAM_WORKAROUNDS.md).
- Treat modern browser guidance as advisory. On existing arrays use `.toSorted()` or `.toReversed()`. Reserve mutating operations for fresh arrays.

## Security Boundaries

### Edge server

- Allowed `Host` required. `/ws`, `/api/*` reject foreign origins (`hasAllowedOrigin`); voice keys, file open, dictation need `hasStrictOrigin` (same-scheme `Origin`).
- `/local-image`, `/local-video`, `/local-visual` resolve real paths first; regular files in allowed roots only (blocks symlink escape; media: home/temp/daemon uploads & attachments; visuals: `.html` in `<stateDir>/visuals/`).
- Send `nosniff` and sandbox local SVGs. Main HTML (including SPA fallback, static HTML, HEAD and 304) forbids framing, objects, base URLs and referrer leakage via CSP, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`. Keep `VISUAL_CSP` separate and omit document policies on non-HTML.
- `/api/open-local` reveals in Finder or opens regular non-executable files without launcher extensions.
- `/api/remote-access` (`tailscale`/`launchctl`): `GET` allows same-origin reads; `POST` requires `hasStrictOrigin` + `isLocalRequest` (loopback peer + `Host`, no forwarding headers; `tailscale serve` peers from `127.0.0.1`); installs LaunchAgent if absent.
- `POST /api/restart` requires `hasStrictOrigin` and `isLocalRequest`. Only legacy macOS services flush `202` before a detached `--keep-terminals` + LaunchAgent restart. Other hosts, including managed Macs, return `501` so the client can restart the daemon.
- Remote access exposes only the edge. Never point phones at peer daemons or `:6768`.
- `/api/host-update` requires loopback for both methods. `GET` accepts a missing or allowed same-origin header. `POST` requires a strict same-scheme origin. The `ren-host-update` RPC requires `daemon.manage` on a direct or forward admin session. The daemon calls the loopback edge recorded in `owner.json` with its server ID. Only a stable release number or `latest` can be requested. Managed and npm services persist explicit requests in `pending-update.json` and recheck idle work under an expiring admission fence before installing the pinned release. The relaunched service checks its bundle and daemon before clearing the request.
- `owner.json` binds a state directory to an installation kind and root. Stop the old service and daemon before moving the record aside to switch installs.
- `/api/release-check` (packaged `renhq` only, off in git/dev/`REN_NO_UPDATE_CHECK=1`/sandboxes) returns `200` + `error` on failure. Keys save `0600`; clients get hints only.

### Hosts and `data-host-id`

Never read/open another host's paths or IDs locally.

- `relativeHost` maps primary to `null`. Primary keys are bare, peers use `<hostId>:<id>` (URLs too). Cross-host parents use `ren.parent-server-id` and `ren.parent-agent-id`. Send via `rebaseThreadLinksForHost`, hydrate drafts/recall via `ThreadLinkOrigin`.
- Authenticated daemon links route tools both ways, one hop. Explicit hosts win. Reverse peers stay offline across drops and out of the UI.
- Sidebar control is online-only. No queue or receipts. Detach stays local.
- `getClientForThread`/`getClientForHost` retain primary handles. Disconnected peer lookups return `null`, never primary.
- Use peer clients for remote Git, previews, images and visuals. Keep `/local-*`, `/api/open-local` and Finder/app actions local.
- Set `data-host-id` on thread/workspace surfaces (peeks, dialogs, sender links, `/?design` too). `contentHostId` reads ancestor IDs (`""` for primary). If absent, use composer host for previews and hide local actions.
- `rightSidebarState.ts` tracks the presented thread's host. `RightSidebar` checks host then thread key. No Finder access for unresolved peer drafts.

### Untrusted content

- Never iframe timeline visuals. Rebuild static HTML node by node in Shadow DOM from allowlists. No `innerHTML`, scripts or event attributes. Limit images to base64 data, CSS URLs to fragment IDs or image data and links to HTTP(S), mailto or fragments.
- Scripts, handlers, canvas, animated SVG and interactive markers require `VisualDialog`. Reject static mode for them. Its sole iframe uses `sandbox="allow-scripts"` without same-origin access. Inline `srcdoc` requires standards mode, CSP first in the head, one bridge token and no base, refresh or relative links. Only local files may fall back to `/local-visual` with header CSP.
- The [native shell](../src-tauri/AGENTS.md#security) treats edge pages as remote content.

## Daemon Protocol

- **Connect/reconnect:** `observeAgents()`/`observeWorkspaces()` with `reconnect: { enabled: true }` (no `projectlessWorkspaces`; archived provider subagents arrive as `remove`). Key effects on client/`clientEpoch`/IDs — never `connState` — keeping last state. Refetch in `onRestored`; fallible subs use `subscribeWithRenewal`.
- **Waking:** `onWake` (`wake.ts`); never send refresh RPCs on wake (socket can be dead while open).
- Keep `expectedProvider` and `historyDiverged` when narrowing thread handles.
- **Timelines:** `handle.timeline.subscribe()` before page 1. Failed catch-up keeps `behind` (blocks auto-read). Search pages oldest-first by `seqStart` (`applyRenderedCounts`). Apply `agent.provider_subagents.update` at `seqStart`; gaps/epochs/rowless events refetch `direction: "after"`.
- **Work/steering:** only `status === "running"` subagents are active (`waitingPeers` tracks waits). Auto-read clears `finished` attention, never `unreadIds`. `Send now` uses `activeTurnBehavior: "steer"`; composer answers active prompt (daemon denies others), queued sends leave prompts open.
- **Settings/permissions:** live picks send at once unless harness switch pending; state holds daemon-confirmed values only. Never match `modeId` across harnesses (`null` blocks send).
- Fork at a message ID or cursor. Creating Main or a checked-out branch returns the existing workspace. Resolve the project base from the daemon before `ren.json`. Preserve unknown keys and check `expectedRevision`.
- **Files/terminals/diffs/schedules:** upload via `uploadFile` (`uploaded_file`, never base64). Workspace-less terminals omit `workspaceId` (survive archive); xterm replies send `query_reply`. Branch diffs pass qualified `baseRef` + `mergeBase: true`. Schedules need `timezone` (UTC default).

### Several hosts

- Hide host chrome without peers. `hostRegistry.get(id)` shares session, profiles, sidebar sync and offline status per host. Use its stable `client` and `connected` accessors as fetch keys. `hostRegistry.select` retains the live harness catalog and times reconnect notices per view.
- `peerEpoch` tracks joins, leaves and connectivity. `epochForHost` adds a peer's epoch to `clientEpoch`. `observeHosts` keys subscriptions by host and client.
- Use `connectedChannels` for live peers. `listedChannels` shows rows on `listsSettled` (errors count) with up to `PEER_GRACE_MS` on drop for enabled peers. Channel `catalogLoaded` needs authoritative threads and locations plus a successful project list.
- `peerSnapshot` separates `route` and `display` from [navigation, selection and usage retention](TESTING.md#multi-host).
- Await remote subagents via `Promise.allSettled`. `General`/`Hosts`/`Instructions` target primary only. Terminal hosts use `radiogroup` (no nested popover). Dedupe usage per harness by report ID suffix or non-default account label, primary first. Only local reports match `providerId`.

## State

Solid 2 commits updates in a microtask. To compose writes in one event, use the setter updater or pass the new value directly. A read after a setter still sees the last commit. Keep derived data in memos. In `createEffect(compute, apply)`, read dependencies in `compute` and return teardown from `apply`. A memo can skip equal results before they reach the effect.

Refs run without an owner before the element connects. Use a ref factory for listeners and observers that need cleanup, and `onSettled` for layout work after mount. See [test timing](TESTING.md#vitest).

- **Sync:** Primary owns folders/pins/unreads/sort/usage prefs, Antigravity/Claude keys and the `localStorage` sidebar cache. Each daemon writes checkout/profile defaults to `<stateDir>/sidebar.json` (`rev` replay). `/api/daemon` advertises address + `serverMode`. Alternate accounts use `extends` (`resolveHarnessIdentity`). Built-in skills prompt before overwriting edits in `~/.agents`, `~/.claude`, `~/.gemini`.
- **Shortcuts.** Match logical keys for Mod and physical codes for Option. Respect [IME and focus](design/keyboard-and-focus.md), editable targets, modals and live terminals. While switching, keep navigation and layout available, block thread actions and defer composer focus until `afterSwitch`.
- **Overlays/backdrop:** `bindOverlay` evicts transient popovers, keeping `persistent` ones (`TimelineSearchBar`). `DialogBackdrop` reads the overlay registry to paint one scrim above inert dialogs and sync phone theme color. `MediaViewer` owns its backdrop.
- **Drafts.** Passive fallback keeps focus. Explicit creation focuses input. Browsing a peer only previews it. Explicit context wins, then the primary's host-qualified default (retained offline), then the host's sole project. Switching hosts drops uploads and refreshes fork context. Workspace keys must match the launch host.
- **Stage switch.** URL, focus, navigation and loading follow the target. The stage and right sidebar commit together when the timeline loads, waiting briefly for the visible inspector. Read per-thread state by presented ID and hold target-only stores via `createHeld`. Block composer and inspector actions during the hold without making the composer inert. Measure rows offstage when leaving a draft.

## Native Daemon Features

In-process plugins bypass `pluginsEnabled` and `listPlugins()`. Pass the client or its `admin` receiver to `invokeRenRpc`.

- Daemon `ren` config deep-merges patches (`visuals`, `threadTitles`, `promptPredictions`, `mainCheckoutAutoUpdate` toggleable; rest always on). Background agents omit `ren` tools; `instructions.json` uses instructions RPCs only.
- **API key launches:** interactive only, post-plugin hooks, never background/internal/plugin-wrapped; Claude adds `--allow-account-switch`, Antigravity isolates `--cli_dir_name`; usage skips key sessions.
- **PR watches** show in `waitingOn` (`withoutPrWatchWork` filters right sidebar); archive ends watches, delete drops them.
- **Dictation.** Save `features.dictation` before `voice.json`. Off stores the host engine with dictation disabled. The daemon's [speech catalog](../packages/daemon/packages/server/src/server/speech/providers/local/sherpa/model-catalog.ts) defines the default, languages and sizes. Downloading a model doesn't select it. The host uses `features.dictation.stt.model` unless overridden by environment. Retry after a missing model downloads. Gemini Live quota exhaustion can replay audio once through enabled host dictation.

## Bundle

[Bundle checks](../scripts/check-bundle.mjs) follow module scripts, preloads and static imports. The initial static graph has a 2 MB budget. The app connects to the daemon while the workspace shell loads. Both graphs together must stay under 3 MB. Wait for the main stage and boot gates before revealing it. The shell includes the inspector, location picker and timeline rows. Wait for plugin snapshots and visual documents before measuring rows.

Load `Dialog` eagerly. Keep Settings navigation and its pages behind one `LazyBoundary` in `SettingsDialog`. Defer the ACP catalog, Git window, file previews, terminal renderer, highlight.js, release notes and design gallery. Mount the media viewer closed before passing the image. Keep Tauri API out of main and Zod out of the browser (`@ren/client` checks envelopes/defaults).

## Localization

Resolve language from `?lang=` (dev/QA only), Apple per-app locale, `ren:language:v1`, browser languages, browser language, then English. Explicit Chinese script beats region. Bundle English for immediate use and fallback. Load the selected non-English catalog at boot and release notes on open. See [locales.ts](../src/lib/i18n/locales.ts) for supported tags and the pseudo-locale.

## Lists and Hover

- Solid 2 `<For>` defaults to item identity. Reconcile timeline items, blocks and segments. For other daemon lists, `<Keyed each={rows()} by={keyFor}>` supplies a stable key to `<For>`. Read both row and index accessors in JSX or memos so a replacement updates the row without losing focus.
- Use `<For keyed={false}>` only when state belongs to a position. Its item is an accessor and its index is a number.
- Standalone Markdown images stay `image` segments (no remount on text edits). List-item code fences stay `markdown`; `parseMessageSegments` aligns under-indented fences to step indent so lexer keeps list.
- `attachHoverGlide` appends plane last (shifts `:last-child`/child counts); gate row hover fill via `:where(:not([data-hover-glide] *))`.

## Scrolling and Motion

- **Timeline scroll** (`scrollAnchor.ts`) keeps native momentum. In `follow`, let sends glide through stream growth. In `reading`, use `overflow-anchor: auto` with a JS fallback for late layout. Size tail clearance from reply geometry independently of jump direction.
- **Pane glides** (`paneGlide.ts`): transform-only + counter-translated `overflow: clip` (WebKit runs `clip-path` on main thread); `--bar-inset` persists between glides.
- **Springs:** WAAPI `animateSpring` with WebKit sampled keyframes ([why](UPSTREAM_WORKAROUNDS.md#sampled-keyframes-instead-of-linear-springs)).
- **Terminal resize:** locks xterm width during rail glide (one `fit()` + PTY resize). Compositor rules: `src/styles/cssInvariants.test.ts`.

## Rejected Approaches

Don't reintroduce without new evidence.

- Timeline estimates from `content-visibility: auto` corrupt scroll anchors. Batch mounting causes pop-in and fights wheel input. Tail projection adds overhead. Byte caps and background eviction break warm switches. Trim inactive threads on writes instead.
- Runways, JS message morphs and wheel locks fight native scrolling. Keep CSS arrivals. Momentum defeats `scrollend` cooldowns.
- Virtualize only long files and diffs. Clamp to the last full viewport. `hidden="until-found"` can't search unmounted content.
- Don't cache streaming Markdown drafts or reuse lists, quotes and indented code before the next block fixes their end. Avoid highlight prefix splits, mid-stream span unwrapping and global `selectionchange` listeners.
- Main-thread animation loops and View Transitions conflict with compositor and timing requirements. Safari 17.0 needs sampled spring keyframes. Preserve custom overlay focus, Escape order and springs when evaluating native dialogs, popovers, anchor positioning or switches.
- `field-sizing: content` misses the browser floor and Composer grid precision. `AbortSignal.any()` needs Safari 17.4.
- Strict `script-src` and Trusted Types depend on reworking visual `srcdoc`.
