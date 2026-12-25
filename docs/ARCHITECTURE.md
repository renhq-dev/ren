# Architecture

Contracts, security boundaries, and decisions code alone cannot explain. Canonical registries live in [FEATURE_MAP.json](FEATURE_MAP.json); limits and timings live in source.

Related: [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md), [TERMINOLOGY.md](TERMINOLOGY.md), [UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md), [src-tauri/AGENTS.md](../src-tauri/AGENTS.md), [packages/daemon/UPSTREAM.md](../packages/daemon/UPSTREAM.md).

## Processes & Module Boundaries

- **Daemon** (`packages/daemon/`, `:6768`): owns threads, terminals, worktrees, and credentials.
- **Edge server** (`server/`, `:5173`): serves the web build, proxies `/ws`, and handles `/api/*` and `/local-*` so deploys/restarts never interrupt sessions or terminals. Vite dev (`:5174`) mounts the same routes.
- **Clients:** browser, PWA, and Tauri apps load the web build from the edge server so `/api/*`, `/local-*`, and `/ws` stay same-origin.
- **Boundaries** (`repoContracts.test.ts`, [FEATURE_MAP.json](FEATURE_MAP.json)): `src/lib/` and `src/components/` follow an acyclic folder DAG. Edge routes live once in `src/lib/platform/edgeContract.ts` (`edgeClient.ts`; `server/localRoutes.ts`, `server/localMediaRoutes.ts`). Shared `SERVER_MODES`/`isLoopbackHost` live in `src/lib/platform/devServer.ts`; Node-only host/origin/compression helpers live in `server/devServer.ts`. Browser globals (`wake.ts`, `clock.ts`, `media.ts`, `clipboard.ts`, `overlay.ts`, `ime.ts`) and `invokePluginRpc` (`daemonRpc.ts`) each have one enforced owner.

### What to restart

- **Edge server:** Node loads `server/` and transitive `src/lib` imports once at startup (shared files keep `.ts` extensions for Node without Vite). Restart `ren-app` (`pnpm run service:restart`) after editing them.
- **Daemon:** `pnpm run build:daemon`, then restart in `Settings › Hosts`. `ren up` auto-restarts on version/`renBuild` mismatch with `--keep-terminals` ([Versioning](../packages/daemon/UPSTREAM.md#versioning)).

## Security Boundaries

### Edge server

- Requests need an allowed `Host`. `/ws` and `/api/*` reject foreign origins (`hasAllowedOrigin`); voice keys, file open, and dictation need `hasStrictOrigin` (same-scheme `Origin`).
- `/local-image`, `/local-video`, and `/local-visual` resolve real paths first and require regular files inside allowed roots so symlinks cannot escape (media: home, temp, daemon uploads; visuals: `.html` in `<stateDir>/visuals/` only).
- Responses send `nosniff`. `/local-image` SVGs get `sandbox` CSP. Main HTML responses (`/`, `/index.html`, SPA fallback, static `.html`, `HEAD`, `304`) send `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'none'`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`; `/local-visual` keeps `VISUAL_CSP`; non-HTML assets omit document CSP/framing headers. Strict `script-src`/Trusted Types stay omitted because `VisualDialog` `srcdoc` iframes inherit parent CSP and dictation uses a `blob:` AudioWorklet.
- `/api/open-local` reveals in Finder, and opens only regular non-executable files without launcher extensions.
- `/api/remote-access` (`tailscale`/`launchctl`): `GET` allows same-origin reads, while `POST` mutations require `hasStrictOrigin` + `isLocalRequest` (loopback peer + loopback `Host` + no forwarding headers, since `tailscale serve` peers from `127.0.0.1`); installs LaunchAgent only when absent.
- `/api/restart` (`POST`) requires `hasStrictOrigin`, `isLocalRequest`, `serverMode: "service"`, macOS (`501` otherwise); flushes `202` before detached `--keep-terminals` + LaunchAgent restart.
- Remote access exposes this edge server only; peer daemons (`Settings › Hosts`) are separate — never point a phone at `:6768`.
- `/api/release-check` is the sole npm route (packaged `renhq` installs only; off in git, dev, `REN_NO_UPDATE_CHECK=1`, sandboxes) and returns `200` with `error` on failure to avoid tab console errors. Keys save `0600`; clients get hints only.

### Hosts and `data-host-id`

Never read or open another host's paths/IDs on this host.

- Primary (`self`) IDs stay bare (`sidebar.json`, `localStorage`, URLs); remote IDs use `<hostId>:<id>` (`hostRef.ts`). Cross-host parents use `ren.parent-server-id` and `ren.parent-agent-id`.
- `getClientForThread`/`getClientForHost` return `null` offline — never fall back to primary.
- Remote Git, previews, images, and visuals route through that host's client; `/local-*`, `/api/open-local`, `Reveal in Finder`, and `Open in default app` are local-only.
- Ancestor `data-host-id` sets provenance (`contentHostId`): `"<hostId>"` = remote; `""` = primary; absent = unresolved (not local — previews use composer's host, local actions stay hidden). Set on every thread/workspace surface (`GitDialog`, `TerminalDialog`, `ThreadPeekDialog` including subagent peeks, `FilePreviewDialog`, `VisualDialog`, `RightSidebar`, sender links, `/?design` specimens), using `""` locally.
- `RightSidebarPanel` reads `remote` from `locationGit.remote()` so `Reveal in Finder` stays hidden after a host leaves. Moving a draft across hosts drops uploads.

### Visuals

Visuals are untrusted model HTML.

- No timeline iframes. Static visuals rebuild node-by-node from an allowlist into Shadow DOM (`visualShadow.ts`, `visualCss.ts`): no `innerHTML`, scripts, `on*`; images base64 `data:image` only; links `http(s):`/`mailto:`/`#`; `url()` `#id` or `data:image` only.
- Scripts, `on*`, `<canvas>`, or `ren-visual-mode` meta mark a visual interactive (button in timeline; runs only in `VisualDialog`). `render_visual` rejects `mode: "static"` for interactive visuals.
- `VisualDialog` holds the sole visual iframe (`sandbox="allow-scripts"`); never add `allow-same-origin` (exposes app origin and daemon).
- Inline via `srcdoc` only in standards mode, CSP `<meta>` first in `<head>`, one bridge token, no `<base>`, `refresh`, or relative links; otherwise serve via `/local-visual` with header CSP.

### Native shell

Native apps treat edge-server pages as remote content; see [src-tauri/AGENTS.md](../src-tauri/AGENTS.md) (`ServerPin`, ACL, `caller_allowed`).

## Daemon Protocol

- **Connect & reconnect:** `observeAgents()`/`observeWorkspaces()` with `reconnect: { enabled: true }` (no `projectlessWorkspaces`; archived provider subagents arrive as `remove`). Key effects on client, `clientEpoch`, and IDs — never `connState` — keeping last state visible. Refetch in `onRestored`; open fallible subscriptions via `subscribeWithRenewal`.
- **Waking:** use `onWake` (`wake.ts`). Never send refresh RPCs on wake (socket can be dead while reporting open).
- **RPC narrowing:** `RenDaemonClient` narrows `agents.ref()` to `RenThreadHandle` (`timeline`, `queue`, `backgroundWork`) so callers preserve `expectedProvider` and `historyDiverged`.
- **Timelines:** call `handle.timeline.subscribe()` right before page 1. Failed catch-up keeps `behind` set (blocks auto-read). Search pages oldest-first forward by `seqStart` with `applyRenderedCounts`. Apply `agent.provider_subagents.update` rows at `seqStart`; gaps/epochs/rowless events refetch `direction: "after"`.
- **Work & steering:** only `status === "running"` subagents are active (`waitingPeers` tracks waits). Auto-read clears `finished` attention only, never `unreadIds`. `Send now` uses `activeTurnBehavior: "steer"`, joining the running turn or replacing it if the harness can't steer; composer sends answer the active prompt (daemon denies others), queued messages leave prompts open.
- **Settings & permissions:** live picks send immediately unless a harness switch is pending; state holds daemon-confirmed values only. Never match permission `modeId` across harnesses (`null` blocks sending).
- **Ops:** fork via `boundaryMessageId`/`boundaryCursor`; resume archived threads via `resumeAgent` with `agentId`. Creating Main or an already-checked-out branch returns the existing workspace. Project base branch resolves daemon record then `ren.json`; `ren.json` writes send `expectedRevision` and keep unknown keys.
- **Files, terminals, diffs, schedules, links:** upload via `uploadFile` (`uploaded_file`, never base64). Workspace-less terminals omit `workspaceId` (survive archive); xterm replies send as `query_reply`. Branch diffs pass qualified `baseRef` + `mergeBase: true`. Schedules need explicit `timezone` (UTC default). `[@title](thread://<full-id>)` renders thread links.

### Several hosts

- Hide host chrome without peers. `getHostContext` returns a fresh object per change — memoize `client`/`connected` in Settings effects.
- `peerEpoch` ticks on join/leave; `epochForHost` scopes it to remote hosts. `connectedChannels` is for calls; `listedChannels` is for rows (lists after threads + locations load, holds `PEER_GRACE_MS` on drop).
- Await remote subagents via `Promise.allSettled`. `General`, `Hosts`, `Instructions` target primary only. New-terminal host picker is a `radiogroup` (no nested popover). Usage deduplicates against primary by report ID + account label; only local reports match `providerId`.

## State

- **Synced state & config:** folders, pins, unread marks, sort, defaults, and usage prefs live in primary `<stateDir>/sidebar.json` (daemon-only writes with `rev` replay; collapse state per-device in `localStorage`). `/api/daemon` advertises address + `serverMode`. Alternate accounts use `extends` (`resolveHarnessIdentity`). Daemon owns Antigravity/Claude API keys on primary only. Built-in skills write `~/.agents`, `~/.claude`, `~/.gemini`, prompting only before overwriting user edits.
- **Shortcuts:** `resolveShortcut` matches logical `e.key` for standard `mod` shortcuts and `e.code` for Option/physical keys (`isModKey`: `⌘` without `⌃` on Apple; `Ctrl` without `Meta` elsewhere). Ignores IME (`isImeKeyEvent`, `keyCode === 229`), editable targets for unmodified/Alt nav, other modals, and live terminals (except terminal/exit shortcuts). While stage holds, blocks thread actions (`stopTurn`, `archiveThread`, `findInThread`, `toggleDictation`), keeps layout/nav active, and defers `focusComposer` until `afterSwitch`.
- **Overlays & backdrop:** `bindOverlay` evicts transient popovers while keeping `persistent` overlays (`TimelineSearchBar`). `registerDialogBackdrop` (`dialogBackdrop.ts`) owns one shared base backdrop and phone `registerSheetThemeColor` across replacements; stacked dialogs (`depth >= 2`) paint inter-layer scrims; `ImageLightbox` owns its own backdrop.
- **Drafts:** `NewThreadCanvas` is also empty fallback (subagents return to active parent first); passive fallbacks leave composer unfocused, explicit triggers (`+`, `⌘N`, folder `+`, Fork, `openLocation`) focus it. Drafts stay out of sidebar rows (dot on `NewThreadButton`; `hasExplicitFolder` chip); location and harness never follow the active thread or recent locations (location stays unset unless the host has one project; harness uses saved/default prefs; only Fork/`openLocation` carry context).
- **Stage switch:** `createStageSwitch` splits target vs. presented thread. Sidebar/URL/focus/loading follow target immediately; stage/right sidebar commit together once the timeline loads (`<= 150 ms` wait for visible right sidebar; a slow timeline commits the whole stage to its loading state before rows arrive; drafts, launches, boot, unreachable hosts commit immediately). Read per-thread values by presented ID and target-only stores (including host) via `createHeld`. While holding, composer, thread shortcuts, and right sidebar must not act — never set `inert` on composer (drops focus). Leaving a draft mounts timeline offstage with `visibility: hidden` (not `display: none`) so rows measure.

## Native Daemon Features

In-process plugins under `packages/daemon/packages/server/src/server/ren/` (IDs/RPCs in [FEATURE_MAP.json](FEATURE_MAP.json)) run regardless of `pluginsEnabled`, stay hidden from `listPlugins()`, and use `invokeRenRpc`/`invokeRenAdminRpc` (`daemonRpc.ts`).

- Daemon `ren` config deep-merges partial patches (`visuals`, `threadTitles`, `promptPredictions`, `mainCheckoutAutoUpdate` toggleable; rest always on). Background agents omit `ren` tools. `instructions.json` uses instructions RPCs only.
- **API key launches:** interactive only, after plugin hooks, never background/internal/plugin-wrapped; Claude adds `--allow-account-switch`, Antigravity isolates `--cli_dir_name`; usage sources skip key sessions.
- **PR watches** appear in `waitingOn` (filtered via `withoutPrWatchWork` in right sidebar); archive ends watches, delete drops them.

## Dictation

- `Off` derives from `host` in `voice.json` + `features.dictation.enabled: false`. Save patches daemon before `voice.json`. Patch `features.dictation` (top-level `speech` is accepted by passthrough and ignored).
- Gemini Live quota exhaustion replays audio once into host dictation. The 460 MB local model downloads on demand; first host dictation or fallback before it finishes fails asking to retry.

## Bundle

- `@ren/client` checks envelopes/defaults only (no Zod in browser); `scripts/check-bundle.mjs` fails at 3 MB.
- Lazy-load dialog bodies in `LazyBoundary` (pass fallback `header` when body owns it); keep `Dialog` shell in main chunk. Mount `ImageLightboxView` closed then pass image so opening flight runs.
- Keep `@xterm/*` behind `loadTerminalRenderer` and `@tauri-apps/api` out of main chunk (`platform.ts` uses `window.__TAURI_INTERNALS__`). Open clients never auto-reload after deploy (offer `Reload`, or native update when `minNativeApi` exceeds shell).

## Lists and Hover

- `<For>` keys by identity; reconcile timeline items/blocks/segments and render other daemon lists with `<Keyed>`.
- Standalone Markdown images stay `image` segments (no remount on text updates). List-item code fences stay in `markdown` segments; `parseMessageSegments` aligns under-indented fences to step indentation so the lexer doesn't break the list.
- `attachHoverGlide` appends its plane as last child (shifting `:last-child`/child counts); gate row hover fill with `:where(:not([data-hover-glide] *))`.

## Scrolling and Motion

- **Timeline scroll** (`scrollAnchor.ts`): `follow`/`reading` modes, native momentum, `overflow-anchor: auto`, WebKit `holdReadingAnchor` around `fetchTail()` and turn-settle commits.
- **Pane glides** (`paneGlide.ts`): transform-only + counter-translated `overflow: clip` (WebKit runs `clip-path` on main thread); `--bar-inset` stays set between glides.
- **Springs:** WAAPI via `animateSpring` with WebKit sampled keyframes ([why](UPSTREAM_WORKAROUNDS.md#sampled-keyframes-instead-of-linear-springs)).
- **Terminal resize:** locks xterm width during rail glide (one `fit()` + PTY resize). Compositor rules live in `src/styles/cssInvariants.test.ts`.

## Rejected Approaches

Tried and dropped — do not reintroduce without new evidence.

- **`content-visibility: auto` on timeline rows:** estimated heights corrupt `scrollHeight` and break scroll anchor.
- **Batch-mounting rows on thread switch:** pop-in, slower load, fights wheel input.
- **Byte cap or background eviction for cached timelines:** warm switches stop being instant.
- **Projecting only the changed timeline tail:** extra bookkeeping with no gain over `mergeOptimisticItems`, `groupTimelineBlocks`, and `reconcileTimelineBlocks`.
- **Runway element, halting momentum, or JS sent-message morphing:** replaced by two scroll modes and CSS `data-arrive`.
- **JS wheel-owner locking on timeline scroller:** preventing `wheel` + writing `scrollTop` desyncs WebKit momentum (sawtooth snap-backs over nested scrollers), can't separate outer momentum from nested scrolls, and opts out of compositor wheel scrolling via non-passive listeners.
- **Virtualizing short files/diffs:** only files above `src/lib/timeline/virtualLines.ts` threshold need it (skipping `attachScrollFade` mutation observing).
- **Caching Markdown while streaming:** caches hold intermediate drafts.
- **Reusing streaming `list`, `blockquote`, or indented code blocks early:** end unknown until next block's first line completes.
- **Splitting highlighted code at a prefix, unwrapping word spans mid-stream, or global `selectionchange` listeners:** tested and rejected.
- **Spring loops on `requestAnimationFrame`:** WAAPI runs springs off the main thread.
