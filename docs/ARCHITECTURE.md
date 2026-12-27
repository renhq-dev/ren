# Architecture

Contracts, boundaries, and decisions code can't explain. Registries: [FEATURE_MAP.json](FEATURE_MAP.json); limits/timings in source. See [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md), [TERMINOLOGY.md](TERMINOLOGY.md).

## Processes & Module Boundaries

- **Daemon** (`packages/daemon/`, `:6768`): owns threads, terminals, worktrees, credentials.
- **Edge server** (`server/`, `:5173`): serves web build, proxies `/ws`, handles `/api/*` + `/local-*` (restarts keep sessions/terminals alive); Vite dev (`:5174`) mounts same routes.
- **Clients:** browser/PWA/Tauri load edge build (same-origin `/api/*`, `/local-*`, `/ws`).
- **Boundaries** (`repoContracts.test.ts`, [FEATURE_MAP.json](FEATURE_MAP.json)): acyclic `src/lib/` + `src/components/` DAG. Edge routes: `src/lib/platform/edgeContract.ts` (`edgeClient.ts`, `server/localRoutes.ts`, `server/localMediaRoutes.ts`). Shared `SERVER_MODES`/`isLoopbackHost`: `src/lib/platform/devServer.ts`; Node host/origin/compression: `server/devServer.ts`. Single owners: globals (`wake.ts`, `clock.ts`, `media.ts`, `clipboard.ts`, `overlay.ts`, `inputGuards.ts`), `invokePluginRpc` (`daemonRpc.ts`).

### What to restart

- **Edge server:** Node loads `server/` + transitive `src/lib` once at startup (shared files keep `.ts` for Node); restart `ren-app` (`pnpm run service:restart`) after edits.
- **Daemon:** `pnpm run build:daemon`, restart in `Settings › Hosts`. `ren up` auto-restarts on version/`renBuild` mismatch with `--keep-terminals` ([Versioning](../packages/daemon/UPSTREAM.md#versioning)).

## Browser Support

- **Floor:** Chrome/Edge 121+, Firefox 128+, Safari & iOS/iPadOS WKWebView 17+ (`macOS 14.0+`, `iOS 17.0+`); `vite.config.ts` sets `build.target` + `build.cssTarget` to match.
- **Policy:** required interactions, a11y, and data integrity must work at floor. Use newer features progressively only if unsupported browsers stay functional; prefer small fallbacks over polyfills; keep [UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md) until **Removable when** holds.
- **External guidance:** `GoogleChrome/modern-web-guidance` is on-demand reference only (not always-on or blocking CI).
- **Arrays:** `.toSorted()`/`.toReversed()` on existing arrays; `.sort()`/`.reverse()` on fresh arrays.

## Security Boundaries

### Edge server

- Allowed `Host` required. `/ws`, `/api/*` reject foreign origins (`hasAllowedOrigin`); voice keys, file open, dictation need `hasStrictOrigin` (same-scheme `Origin`).
- `/local-image`, `/local-video`, `/local-visual` resolve real paths first; regular files in allowed roots only (blocks symlink escape; media: home/temp/daemon uploads; visuals: `.html` in `<stateDir>/visuals/`).
- Responses send `nosniff`; `/local-image` SVGs get `sandbox` CSP. Main HTML (`/`, `/index.html`, SPA fallback, static `.html`, `HEAD`, `304`) sends `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; `/local-visual` keeps `VISUAL_CSP`; non-HTML omits doc CSP/framing; strict `script-src`/Trusted Types deferred ([Rejected Approaches](#rejected-approaches)).
- `/api/open-local` reveals in Finder or opens regular non-executable files without launcher extensions.
- `/api/remote-access` (`tailscale`/`launchctl`): `GET` allows same-origin reads; `POST` requires `hasStrictOrigin` + `isLocalRequest` (loopback peer + `Host`, no forwarding headers; `tailscale serve` peers from `127.0.0.1`); installs LaunchAgent if absent.
- `/api/restart` (`POST`): `hasStrictOrigin`, `isLocalRequest`, `serverMode: "service"`, macOS (`501` else); flushes `202` before detached `--keep-terminals` + LaunchAgent restart.
- Remote access exposes edge server only; peer daemons (`Settings › Hosts`) are separate — never point phones at `:6768`.
- `/api/release-check` (sole npm route; packaged `renhq` only, off in git/dev/`REN_NO_UPDATE_CHECK=1`/sandboxes) returns `200` + `error` on failure. Keys save `0600`; clients get hints only.

### Hosts and `data-host-id`

Never read/open another host's paths or IDs locally.

- Primary (`self`) IDs stay bare (`sidebar.json`, `localStorage`, URLs); remote IDs use `<hostId>:<id>` (`hostRef.ts`). Cross-host parents: `ren.parent-server-id`, `ren.parent-agent-id`.
- Peer sidebar tools use the primary over `ConnectedHosts`. Offline writes replay on reconnect (last 256).
- `getClientForThread`/`getClientForHost` return `null` offline — never fall back to primary.
- Remote Git/previews/images/visuals use that host's client; `/local-*`, `/api/open-local`, `Reveal in Finder`, `Open in default app` are local-only.
- Ancestor `data-host-id` sets provenance (`contentHostId`): `"<hostId>"` remote; `""` primary; absent = unresolved (not local — previews use composer host, local actions hidden). Set on all thread/workspace surfaces (`GitDialog`, `TerminalDialog`, `ThreadPeekDialog` + subagent peeks, `FilePreviewDialog`, `VisualDialog`, `RightSidebar`, sender links, `/?design` specimens), `""` locally.
- `RightSidebarPanel` reads `remote` from `locationGit.remote()` so `Reveal in Finder` hides after host leaves. Moving drafts across hosts drops uploads.

- **Visuals:** Untrusted model HTML. No timeline iframes. Static visuals rebuild node-by-node from allowlist in Shadow DOM (`visualShadow.ts`, `visualCss.ts`): no `innerHTML`, scripts, `on*`; base64 `data:image` only; links `http(s):`/`mailto:`/`#`; `url()` `#id`/`data:image` only. Scripts, `on*`, `<canvas>`, `ren-visual-mode` mark interactive visuals (`VisualDialog` only; `render_visual` rejects `mode: "static"`). `VisualDialog` holds sole visual iframe (`sandbox="allow-scripts"`, never `allow-same-origin`). Inline via `srcdoc` only in standards mode, CSP `<meta>` first in `<head>`, one bridge token, no `<base>`/`refresh`/relative links; else `/local-visual` with header CSP.

- **Native shell:** treats edge pages as remote content ([src-tauri/AGENTS.md](../src-tauri/AGENTS.md): `ServerPin`, ACL, `caller_allowed`).

## Daemon Protocol

- **Connect/reconnect:** `observeAgents()`/`observeWorkspaces()` with `reconnect: { enabled: true }` (no `projectlessWorkspaces`; archived provider subagents arrive as `remove`). Key effects on client/`clientEpoch`/IDs — never `connState` — keeping last state. Refetch in `onRestored`; fallible subs use `subscribeWithRenewal`.
- **Waking:** `onWake` (`wake.ts`); never send refresh RPCs on wake (socket can be dead while open).
- **RPC narrowing:** `RenDaemonClient` narrows `agents.ref()` to `RenThreadHandle` (`timeline`, `queue`, `backgroundWork`), keeping `expectedProvider` + `historyDiverged`.
- **Timelines:** `handle.timeline.subscribe()` before page 1. Failed catch-up keeps `behind` (blocks auto-read). Search pages oldest-first by `seqStart` (`applyRenderedCounts`). Apply `agent.provider_subagents.update` at `seqStart`; gaps/epochs/rowless events refetch `direction: "after"`.
- **Work/steering:** only `status === "running"` subagents are active (`waitingPeers` tracks waits). Auto-read clears `finished` attention, never `unreadIds`. `Send now` uses `activeTurnBehavior: "steer"`; composer answers active prompt (daemon denies others), queued sends leave prompts open.
- **Settings/permissions:** live picks send at once unless harness switch pending; state holds daemon-confirmed values only. Never match `modeId` across harnesses (`null` blocks send).
- **Ops:** fork via `boundaryMessageId`/`boundaryCursor`; resume archived threads via `resumeAgent`. Creating Main or checked-out branch returns existing workspace. Project base branch: daemon record then `ren.json` (`expectedRevision`, keep unknown keys).
- **Files/terminals/diffs/schedules/links:** upload via `uploadFile` (`uploaded_file`, never base64). Workspace-less terminals omit `workspaceId` (survive archive); xterm replies send `query_reply`. Branch diffs pass qualified `baseRef` + `mergeBase: true`. Schedules need `timezone` (UTC default). `[@title](thread://<full-id>)` renders thread links.

### Several hosts

- Hide host chrome w/o peers. `getHostContext` returns fresh object per change — memoize `client`/`connected` in Settings effects.
- `peerEpoch` ticks on join/leave; `epochForHost` scopes to remote hosts. `connectedChannels` for calls, `listedChannels` for rows (lists after threads + locations load, holds `PEER_GRACE_MS` on drop).
- Await remote subagents via `Promise.allSettled`. `General`/`Hosts`/`Instructions` target primary only. New-terminal host picker: `radiogroup` (no nested popover). Usage deduplicates vs. primary by report ID + account label; only local reports match `providerId`.

## State

- **Synced state/config:** The primary sidebar owns folders, pins, unreads, sort and usage prefs. Each daemon stores its own project defaults and harness prefs in `<stateDir>/sidebar.json` (daemon-only writes, `rev` replay). Only primary caches state and collapse in `localStorage`. `/api/daemon` advertises address + `serverMode`. Alternate accounts use `extends` (`resolveHarnessIdentity`). Primary daemon owns Antigravity/Claude API keys. Built-in skills write `~/.agents`, `~/.claude`, `~/.gemini`, prompting before overwriting user edits.
- **Shortcuts:** `resolveShortcut` matches logical `e.key` for `mod`, `e.code` for Option (`isModKey`: `⌘` w/o `⌃` Apple; `Ctrl` w/o `Meta` else). Ignores IME (`isImeKeyEvent`, `keyCode === 229`), editable targets (unmodified/Alt nav), modals, live terminals (except terminal/exit). While holding, blocks thread actions (`stopTurn`, `archiveThread`, `findInThread`, `toggleDictation`), keeps layout/nav, defers `focusComposer` to `afterSwitch`.
- **Overlays/backdrop:** `bindOverlay` evicts transient popovers, keeping `persistent` ones (`TimelineSearchBar`). `registerDialogBackdrop` (`dialogBackdrop.ts`) owns shared backdrop + phone `registerSheetThemeColor`; stacked dialogs (`depth >= 2`) paint scrims; `ImageLightbox` owns its backdrop.
- **Drafts:** Passive `NewThreadCanvas` fallback leaves focus alone (return to active parent first). `+`, `⌘N`, folder `+`, Fork and `openLocation` focus input. Drafts show a `NewThreadButton` dot and `hasExplicitFolder` chip, no sidebar row. Location uses explicit context, then sole or pinned project, else unset. Each host supplies its own pin, Git checkout and profile/harness. Manual picks win.
- **Stage switch** (`createStageSwitch`): target vs. presented thread. Sidebar/URL/focus/loading follow target at once; stage + right sidebar commit together on timeline load (`<= 150 ms` wait for visible right sidebar; slow timeline commits loading first; drafts/launches/boot/unreachable hosts commit at once). Read per-thread state by presented ID, target-only stores via `createHeld`. While holding, composer/thread shortcuts/right sidebar don't act (never `inert` composer). Leaving draft mounts timeline offstage (`visibility: hidden`) to measure rows.

## Native Daemon Features

In-process plugins in `packages/daemon/packages/server/src/server/ren/` (IDs/RPCs: [FEATURE_MAP.json](FEATURE_MAP.json)) ignore `pluginsEnabled`, hide from `listPlugins()`, use `invokeRenRpc`/`invokeRenAdminRpc` (`daemonRpc.ts`).

- Daemon `ren` config deep-merges patches (`visuals`, `threadTitles`, `promptPredictions`, `mainCheckoutAutoUpdate` toggleable; rest always on). Background agents omit `ren` tools; `instructions.json` uses instructions RPCs only.
- **API key launches:** interactive only, post-plugin hooks, never background/internal/plugin-wrapped; Claude adds `--allow-account-switch`, Antigravity isolates `--cli_dir_name`; usage skips key sessions.
- **PR watches** show in `waitingOn` (`withoutPrWatchWork` filters right sidebar); archive ends watches, delete drops them.

- **Dictation:** `Off` = `host` in `voice.json` + `features.dictation.enabled: false`; save patches daemon before `voice.json`; patch `features.dictation` (top-level `speech` ignored). Gemini Live quota exhaustion replays audio once to host dictation; 460 MB local model downloads on demand (first use before ready fails asking to retry).

- **Bundle:** `@ren/client` checks envelopes/defaults only (no Zod in browser); `scripts/check-bundle.mjs` fails at 3 MB. Lazy-load dialog bodies in `LazyBoundary` (pass fallback `header` if body owns it), keep `Dialog` shell in main chunk, mount `ImageLightboxView` closed then pass image, and keep `@xterm/*` behind `loadTerminalRenderer` and `@tauri-apps/api` out of main chunk (`platform.ts` reads `window.__TAURI_INTERNALS__`). Open clients never auto-reload on deploy (offer `Reload`, or native update if `minNativeApi` exceeds shell).

## Localization

- **Locales:** 9 LTR locales (`en`, `ja`, `es`, `zh-Hans`, `zh-Hant`, `ko`, `de`, `fr`, `pt-BR`) in `src/lib/i18n/`; `en-XA` is dev/QA-only (`?lang=en-XA`, excluded from production discovery and Settings).
- **Precedence:** `?lang=` (dev/QA) → `window.__REN_SHELL__.locale` (Apple per-app language owns native macOS/iOS; `APP_NATIVE_API` stays `1`) → `ren:language:v1` (browser/PWA live switch) → `navigator.languages` → `en`.
- **Chunks & contracts:** `src/lib/i18n/generated/loaders.ts` loads only the active locale at boot; `What's new` (`src/lib/i18n/whats-new/loaders.ts`) loads on open. `src/test/contracts/i18n.test.ts` checks parity, review digests, Node purity, and `copyCorpusBaseline.json`.

## Lists and Hover

- `<For>` keys by identity; reconcile timeline items/blocks/segments, render other daemon lists via `<Keyed>`.
- Standalone Markdown images stay `image` segments (no remount on text edits). List-item code fences stay `markdown`; `parseMessageSegments` aligns under-indented fences to step indent so lexer keeps list.
- `attachHoverGlide` appends plane last (shifts `:last-child`/child counts); gate row hover fill via `:where(:not([data-hover-glide] *))`.

## Scrolling and Motion

- **Timeline scroll** (`scrollAnchor.ts`): `follow`/`reading`, native momentum, `overflow-anchor: auto`, WebKit `holdReadingAnchor` around `fetchTail()` + turn-settle.
- **Pane glides** (`paneGlide.ts`): transform-only + counter-translated `overflow: clip` (WebKit runs `clip-path` on main thread); `--bar-inset` persists between glides.
- **Springs:** WAAPI `animateSpring` with WebKit sampled keyframes ([why](UPSTREAM_WORKAROUNDS.md#sampled-keyframes-instead-of-linear-springs)).
- **Terminal resize:** locks xterm width during rail glide (one `fit()` + PTY resize). Compositor rules: `src/styles/cssInvariants.test.ts`.

## Rejected Approaches

Don't reintroduce without new evidence.

- **`content-visibility: auto` on timeline rows:** estimates corrupt `scrollHeight`/scroll anchor.
- **Batch-mounting rows on thread switch:** pop-in, slower load, fights wheel.
- **Byte cap / background eviction for cached timelines:** breaks instant warm switches.
- **Projecting only timeline tail:** extra bookkeeping, no gain over `mergeOptimisticItems`/`groupTimelineBlocks`/`reconcileTimelineBlocks`.
- **Runway element, halting momentum, JS sent-message morphing:** replaced by 2 scroll modes + CSS `data-arrive`.
- **JS wheel-owner locking on timeline scroller:** breaks WebKit momentum (sawtooth snap-backs over nested scrollers) and disables passive compositor wheel scrolling.
- **Virtualizing short files/diffs:** only above `src/lib/timeline/virtualLines.ts` threshold (skips `attachScrollFade` observer).
- **Caching Markdown while streaming:** holds intermediate drafts.
- **Reusing streaming `list`/`blockquote`/indented code early:** end unknown until next block starts.
- **Splitting highlighted code at prefix, unwrapping word spans mid-stream, global `selectionchange` listeners:** rejected.
- **rAF spring loops & CSS `linear()` springs:** WAAPI sampled keyframes required (rAF is main-thread; `linear()` lacks Safari 17.0 compositor support).
- **View Transitions API:** contradicts instant calm UI + `cssInvariants.test.ts` compositor rules.
- **`scrollend` cooldowns:** unreliable on rapid momentum + Safari 17.x.
- **`hidden="until-found"`:** Solid unmounts collapsed subtrees; breaks virtualized/unmounted content.
- **`field-sizing: content` on Composer:** no Safari 17 / Firefox 128 support; breaks grid-autogrow precision.
- **`AbortSignal.any()`:** needs Safari 17.4+, above 17.0 floor.
- **Native `<dialog>`/`popover`/Anchor Positioning/`<input switch>`:** incomplete on Safari 17.0; loses WAAPI springs, focus, Escape layering.
- **Strict `script-src` CSP & Trusted Types:** deferred until `VisualDialog` `srcdoc` refactor.
