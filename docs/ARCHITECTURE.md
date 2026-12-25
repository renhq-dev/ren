# Architecture

Contracts, security boundaries, and decisions that the code doesn't explain by itself. Read limits, timings, and file lists in the code.

Related: [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) for UI, [TERMINOLOGY.md](TERMINOLOGY.md) for terms, [UPSTREAM_WORKAROUNDS.md](UPSTREAM_WORKAROUNDS.md) for engine and dependency gaps, [src-tauri/AGENTS.md](../src-tauri/AGENTS.md) for the native shell, and [packages/daemon/UPSTREAM.md](../packages/daemon/UPSTREAM.md) for the daemon fork.

## Processes

- **Daemon** (`packages/daemon/`, `:6768`): owns threads, terminals, worktrees, and saved credentials.
- **Edge server** (`server/`, `:5173`): serves the web build, proxies `/ws` to the daemon, and answers `/api/*` and `/local-*`. It is a separate process so that a deploy or restart never interrupts daemon sessions or terminals. The Vite dev server (`:5174`) mounts the same routes.
- **Clients:** browsers, the PWA, and the Tauri apps all load the web build from the edge server, so `/api/*`, `/local-*`, and `/ws` stay same-origin.

### What to restart

- **Edge server:** Node loads `server/` and every `src/lib` module it imports once, at startup. Restart `ren-app` (or run `pnpm run service:restart`) after changing any of them. List the shared modules with `grep -rhoE 'src/lib/[^"]+' server --exclude='*.test.ts' | sort -u`, then follow their imports: those are loaded too, and they need the `.ts` extension (as in `./records.ts`) because Node resolves them without Vite.
- **Daemon:** `pnpm run build:daemon`, then restart it in `Settings › Hosts`. `ren up` does this when the daemon's version or `renBuild` differs, and passes `--keep-terminals` ([Versioning](../packages/daemon/UPSTREAM.md#versioning)).

## Security Boundaries

### Edge server

- Requests need an allowed `Host`. `/ws` and `/api/*` also reject a foreign origin (`hasAllowedOrigin`). Routes that touch voice keys, open files, or start dictation use the stricter `hasStrictOrigin`, which also needs an `Origin` header with the same scheme.
- `/local-image`, `/local-video`, and `/local-visual` resolve the real path first, then require a regular file inside an allowed root, so a symlink can't escape. Images and video come from the home directory, temporary directories, and the daemon's uploads. Visuals are `.html` files inside `<stateDir>/visuals/` only.
- Responses send `nosniff`. SVG images served from `/local-image` get a `sandbox` CSP because an SVG opened directly can run scripts.
- Main app HTML responses served by `server/index.ts` (`/`, `/index.html`, SPA fallback routes, static `.html` documents, `HEAD`, and `304` responses) send `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'none'`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer` so the app cannot be framed or leak workspace URLs on outbound clicks. `/local-visual` keeps its own `VISUAL_CSP` so `VisualDialog` iframes load, `/local-image` SVGs keep `sandbox`, and non-HTML static assets omit HTML document framing/CSP headers. Strict `script-src` and Trusted Types are omitted at the edge because `VisualDialog` `srcdoc` iframes inherit the parent document's CSP and dictation loads a `blob:` AudioWorklet.
- `/api/open-local` can reveal a file or folder in Finder, but opens only regular files that aren't executable and don't have a launcher extension.
- `/api/remote-access` runs `tailscale` and `launchctl`, so a change needs `hasStrictOrigin` and `isLocalRequest`. `tailscale serve` connects from `127.0.0.1`, so the peer address alone would let every device on the tailnet through. The check also needs a loopback `Host` and no forwarding headers. It installs the LaunchAgent only when none exists, and never replaces one.
- `/api/restart` (`POST` only) restarts a local macOS `service` host by flushing `202` before spawning a detached process that restarts the daemon with `--keep-terminals` and kickstarts the LaunchAgent. It requires `hasStrictOrigin`, `isLocalRequest`, `serverMode: "service"`, and macOS (`501` otherwise).
- Remote access is about this server only. Reaching another host's daemon (`Settings › Hosts`) is separate, so never point a phone at `:6768`.
- `/api/release-check` is the only route that reaches npm. It only runs on packaged `renhq` installs (git checkouts and `dev` servers stay off npm), and answers `200` with an `error` field when npm fails so a failed same-origin request does not log a console error in every open tab. `REN_NO_UPDATE_CHECK=1` turns it off for packaged installs too, and sandboxes always set it.
- Voice and API keys are written with mode `0600`, and clients only ever get a hint of a saved key.

### Hosts and `data-host-id`

A path or ID from another host must never be read or opened on this one.

- IDs on the primary host (`self` in the daemon protocol) are bare everywhere: `sidebar.json`, `localStorage`, and URLs. IDs from remote hosts are host keys, `<hostId>:<id>` (`src/lib/daemon/hostRef.ts`). Parent links across hosts use the labels `ren.parent-server-id` and `ren.parent-agent-id`.
- `getClientForThread` and `getClientForHost` return `null` when a host is offline. Don't fall back to the primary client, which would run the request on the wrong machine.
- Git, file previews, images, and visuals from another host go through that host's client. `/local-*`, `/api/open-local`, `Reveal in Finder`, and `Open in default app` are for local content only.
- `data-host-id` on an ancestor tells links, previews, and context menus which host their content came from (`contentHostId`):
  - `data-host-id="<hostId>"`: that host.
  - `data-host-id=""`: the primary host.
  - No attribute: unresolved, which is not the same as local. Previews read through the composer's host, and every local file action stays hidden.
- Set the attribute on each new surface that renders thread or workspace content, including `GitDialog`, `TerminalDialog`, `ThreadPeekDialog`, `FilePreviewDialog`, `VisualDialog`, `RightSidebar`, sender links, and `/?design` specimens. Local surfaces need the explicit empty value.
- `RightSidebarPanel` takes `remote` from `locationGit.remote()` instead of looking the host up, so `Reveal in Finder` stays hidden after a host leaves the pool.
- Moving a draft to another host drops its uploads, because they exist only on the old host.

### Visuals

Visuals are HTML written by a model, so treat them as untrusted.

- The timeline has no iframes. Static visuals are rebuilt node by node from an allowlist into Shadow DOM (`src/lib/visuals/visualShadow.ts`, `src/lib/visuals/visualCss.ts`): no `innerHTML`, scripts, or `on*` attributes; images only as base64 `data:image`; links only to `http(s):`, `mailto:`, or `#`; and `url()` only for `#id` or `data:image`.
- A visual with scripts, `on*` attributes, `<canvas>`, or the `ren-visual-mode` meta is interactive. The timeline shows it as a button, and only `VisualDialog` runs it.
- `VisualDialog` holds the only visual iframe, with `sandbox="allow-scripts"`. Adding `allow-same-origin` would give a visual the app's origin, and with it the daemon.
- `render_visual` rejects `mode: "static"` for a visual it detects as interactive.
- A visual is inlined through `srcdoc` only when it parses in standards mode, has the CSP `<meta>` first in `<head>`, carries one bridge token, and has no `<base>`, `refresh`, or relative links. Otherwise it loads from `/local-visual`, which sends the same policy as a header.

### Native shell

The apps treat the page from the edge server as remote content. `ServerPin`, the command ACL, and `caller_allowed` are described in [src-tauri/AGENTS.md](../src-tauri/AGENTS.md).

## Daemon Protocol

- **Connection:** use `observeAgents()` and `observeWorkspaces()` with `reconnect: { enabled: true }`. The client does not opt into `projectlessWorkspaces`, so the daemon leaves out workspaces without a project, along with their agents. It reports an archived provider subagent as `remove`.
- **Reconnecting:** the client restores its own subscriptions, so key effects on the client, `clientEpoch`, and IDs, never on `connState`, and keep the last state on screen. Refetch in `onRestored`, which means events may have been missed. A subscription whose request failed is gone, so open it through `subscribeWithRenewal`. It reopens only that subscription, when the connection that owns it returns.
- **Waking:** listen through `onWake` instead of adding `visibilitychange` or `online` listeners. Don't send RPCs to refresh state on wake: the socket can be dead while it still reports open.
- **RPCs:** `RenDaemonClient` narrows `agents.ref()` to `RenThreadHandle` (`timeline`, `queue`, `backgroundWork` only) at compile time and runtime so callers stay on `DaemonClient` methods instead of `RenAgentHandle`'s `setOptions()` and `reload()`, which drop the `expectedProvider` guard and the `historyDiverged` result.
- **Timeline order:** call `handle.timeline.subscribe()` before requesting the first page, and send both back to back. Events that land between a snapshot and a later subscription would be lost.
- **Failed catch-up:** a thread whose timeline couldn't catch up stays marked `behind`, in its session and in the timeline cache, which stops auto-read from marking replies the user hasn't seen.
- **Timeline search:** pages run oldest first and only forward. Matches are located by `seqStart`, and the app corrects the daemon's match counts to what it renders (`applyRenderedCounts`).
- **Subagent timelines:** apply `agent.provider_subagents.update` rows at `seqStart`. A gap, a new epoch, or an event without a row means refetching with `direction: "after"`.
- **Active work:** only subagents with `status === "running"` count as active. `waitingPeers` names what a thread waits for.
- **Auto-read:** clears only `finished` attention, and never the user's own unread marks (`unreadIds`).
- **Steering:** both `Send now` buttons use `activeTurnBehavior: "steer"`, which joins the running turn, or replaces it if the harness can't steer. A message sent from the composer also answers the prompt a thread is waiting on, and the daemon denies every other pending prompt. A queued message leaves pending prompts open.
- **Live settings:** picks are sent at once unless a harness switch is pending. Thread state holds only values the daemon confirmed.
- **Permissions across harnesses:** mode IDs mean different things in each harness, so never match them by ID. An unresolved mode is `modeId: null` and blocks sending.
- **Fork and resume:** fork from `boundaryMessageId`, or `boundaryCursor` for a row without an ID. Resume an archived thread with `resumeAgent` and its `agentId`, so it keeps its ID.
- **Locations:** creating a workspace for the Main checkout, or for a branch that is already checked out, returns the existing one. A Project's default base branch comes from its daemon record, then `ren.json`.
- **`ren.json` writes:** send `expectedRevision` and keep keys `ren` doesn't know.
- **Attachments:** send files with `uploadFile` and refer to them as `uploaded_file`, not as inline base64.
- **Terminals:** one opened outside a workspace has no `workspaceId`, so archiving a worktree can't kill it. Answers xterm gives to terminal queries go back as `query_reply`, not as typed input.
- **Branch diffs:** use the qualified `baseRef` from checkout status with `mergeBase: true`. A bare branch name resolves to the local branch, which is often stale.
- **Schedules:** send an explicit `timezone`; without one the daemon uses UTC.
- **Thread links:** Markdown `[@title](thread://<full-id>)` renders as a thread link.

### Several hosts

- With no added hosts, the UI shows nothing about hosts.
- `getHostContext` returns a new object on every change. In Settings, key effects on memos of `client` and `connected`, or they rerun on every update.
- `peerEpoch` changes only when a host joins or leaves the pool. `epochForHost` applies it to other hosts only, so a host going offline doesn't reload local data.
- `connectedChannels` is for calls, and `listedChannels` is for rows. A host is listed only once both its threads and its locations have loaded, and stays listed for `PEER_GRACE_MS` after a drop, so its rows don't blink out on a short disconnect.
- Subagent subscriptions wait for other hosts with `Promise.allSettled`, so one failing host doesn't block the rest.
- `General` and `Hosts` in Settings always configure the primary host. Instructions exist only on the primary host.
- The host picker in the new terminal popover is a `radiogroup`, not a nested popover, because only one popover can be open at a time.
- Usage reports from other hosts are deduplicated against the primary by report ID and account label. Only local reports can match an account by `providerId`.

## State

- **Synced between clients:** folders, pins, unread marks, sort, defaults, and usage preferences live in `<stateDir>/sidebar.json` on the primary host. Only the daemon writes it, for the app and for its own sidebar tools, so the sidebar can't be saved while the daemon is down. A save sends the `rev` it read, and the daemon refuses a mismatch and returns the current state. The app then replays the change on top. Which folders and sections are collapsed is per device, in `localStorage`.
- **`/api/daemon`:** returns the daemon's address (and server mode); installed native apps, `ren service`, and the sandbox also use it to recognize a `ren` server.
- **Accounts:** an alternate account is a harness entry with `extends`. Resolve names through `resolveHarnessIdentity`.
- **API keys:** the daemon owns the Antigravity and Claude keys, on the primary host only.
- **Skills:** switching a built-in skill writes to `~/.agents`, `~/.claude`, and `~/.gemini`. `ren` asks first only when a switch would delete or replace a copy the user edited.
- **Shortcuts:** `resolveShortcut` matches logical `e.key` for standard `mod` shortcuts (`K`, `F`, `N`, `B`, `O`, `,`) and `e.code` where macOS Option alters `e.key` or physical keys are intended (`KeyB` with Option, `Backquote`, `Space` with Option, `KeyE`, `KeyU`, `Slash`, `Period`, `BracketLeft`, `BracketRight`). On Apple platforms `isModKey` requires `⌘` without `⌃` (`Ctrl` without `Meta` elsewhere). Every shortcut path ignores IME composition (`isImeKeyEvent`, including `keyCode === 229`), editable targets (`isEditableTarget`) for unmodified/Alt navigation, non-matching open modals (`otherModalOpen` / `settingsTopModal`), and live terminal input (except `isTerminalShortcut` and `isTerminalFocusExitShortcut`). While a stage switch is held (`holding`), `createAppShortcuts` blocks thread-scoped actions (`stopTurn`, `archiveThread`, `findInThread`, `toggleDictation`), keeps layout and thread-navigation shortcuts active, and lets `focusComposer` defer focus restoration until `afterSwitch` if focus has not moved elsewhere.
- **Overlays and focusability:** `createOverlayRegistry` (`bindOverlay`) stacks modals and popovers so a new transient popover dismisses existing transient ones while `persistent` non-evicting overlays (`TimelineSearchBar`) stay open alongside transient menus. Focusability checks go through the single helper `canTakeFocus` in `src/lib/interaction/overlay.ts` (delegated to by `src/lib/interaction/focusHandoff.ts`), never duplicated selectors or visibility probes.
- **Modal backdrop ownership:** `src/lib/interaction/dialogBackdrop.ts` (`registerDialogBackdrop`) lazily manages one shared base backdrop (`data-dialog-backdrop`, `z-index: calc(var(--z-dialog) - 2)`) for the bottommost open `Dialog` and owns phone `registerSheetThemeColor` progress so batched, consecutive synchronous, or mid-exit replacements stay continuous without per-caller handoff props. Stacked dialogs (`depth >= 2`) render their own inter-layer scrim above inert lower hosts (`calc(var(--z-dialog) - 1)`) and exit above the resumed modal (`calc(var(--z-dialog) + 1)`) without disturbing base ownership. `ImageLightbox` stays outside this coordinator and owns its own media backdrop.
- **Drafts:** `NewThreadCanvas` is also the unselected empty fallback when the active thread disappears or a route has no selectable thread (subagents return to their active parent first). Passive fallbacks leave the composer unfocused; explicit `+`, `⌘N`, folder `+`, Fork, and `openLocation` focus it. Drafts never appear as sidebar rows — an unsaved background draft shows a quiet accent dot on `NewThreadButton`, and an explicit folder target (`hasExplicitFolder`) renders as a removable chip on the right edge of the location bar. Its location and harness never follow the open thread or recent locations: the location stays unset unless the host has one project. Only Fork and `openLocation` carry context.
- **Stage switch:** `createStageSwitch` separates the selected thread (the target) from the one the main tab and right sidebar show (the presented one). The left sidebar, the URL, focus, and loading follow the target at once. Everything else changes with the presented thread, in one batch with the timeline's rows.
  - The commit waits for the timeline, and for up to 150 ms from the switch for the right sidebar's data when it's visible. A timeline that stays slow brings the whole stage to its loading state. Drafts, launches, boot, and unreachable hosts commit at once.
  - Read per-thread values by the presented id. Read stores that hold only the target's data through `createHeld`, including the host, or the stage mixes two threads.
  - While the stage holds, the composer, thread-scoped shortcuts (keeping layout and thread-navigation shortcuts active), and right sidebar must not act, because the thread they show is no longer the selected one. Never use `inert` on the composer, or a switch from the keyboard while typing drops its focus.
  - Leaving a draft mounts the timeline offstage with `visibility: hidden`, because `display: none` would leave its rows unmeasured.

## Native Daemon Features

`packages/daemon/packages/server/src/server/ren/` holds features that run inside the daemon as in-process plugin contributions.

- They run whatever `pluginsEnabled` says, have reserved IDs, and are missing from `listPlugins()`. Clients call them with `invokePluginRpc(id, …)`.
- Visuals, thread titles, and prompt predictions can be turned off through the daemon config key `ren`, which also holds the title style and the prediction model. The rest are always on.
- Patching `ren` deep-merges both in-memory and persisted config, so callers send minimal partial feature patches instead of whole feature objects.
- Background agents don't get the `ren` tool group.
- `instructions.json` has one reader and writer, the instructions feature. The app goes through its RPCs.
- **API key launches:** a key is added only to interactive launches, never to background, internal, or plugin-wrapped ones, and only after plugin hooks have run. Claude also needs `--allow-account-switch` to resume a conversation started on the other account. Antigravity needs its own `--cli_dir_name`, so its API key settings stay apart from the subscription's. Usage sources never see a session that holds a key.
- **Pull request watches** count as background work and appear in `waitingOn`. The right sidebar filters them out of that list (`withoutPrWatchWork`) because it already shows them on their own. Archiving a thread ends its watches, and deleting it drops them.

## Dictation

- `Off` isn't a stored value. `voiceChoice` derives it from the `host` engine in `voice.json` plus `features.dictation.enabled: false` in the daemon.
- When saving, patch the daemon flag before writing `voice.json`, so a failed patch leaves the old choice in place.
- Patching the daemon's `speech` key is accepted and does nothing. Use `features.dictation`.
- When Gemini Live runs out of quota, the recorded audio is replayed into host dictation. It isn't retried on Gemini.
- The daemon downloads the 460 MB speech model only when asked, from Voice dictation settings or the first host dictation. That first dictation fails with a message to try again, and so does the first Gemini Live fallback on a host without the model.

## Bundle

- `@ren/client` checks only a message's envelope and fills in the protocol's defaults. It never validates the whole message, because the schemas would add megabytes to the bundle. `scripts/check-bundle.mjs` fails when the main chunk reaches 3 MB.
- Dialog bodies and other rarely used views load inside `LazyBoundary`, while the `Dialog` shell stays in the main chunk so it can open at once. When a lazy body owns its header, pass `header` as a fallback with the title and `×`.
- Mount `ImageLightboxView` closed and give it the image afterwards, or its opening flight doesn't run.
- Keep `@xterm/*` behind `loadTerminalRenderer`, and `@tauri-apps/api` out of the main chunk. `src/lib/platform/platform.ts` calls `window.__TAURI_INTERNALS__` directly for that reason.
- Open clients never reload by themselves after a deploy. They offer `Reload`, or ask for a native update when the bundle's `minNativeApi` is newer than the shell.

## CSS Layers

- Shared primitives go in `@layer primitives`, and component CSS Modules stay unlayered, so a component's rule always beats a primitive's. List the layered modules with `grep -rl "@layer primitives" src --include=*.css`.
- Use a module through `composes:` or through a JS import, not both.

## Lists and Hover

- `<For>` keys by identity, so a new object for the same row remounts it and loses its state. Reconcile timeline data with `reconcileTimelineItems`, `reconcileTimelineBlocks`, and `reconcileSegments`, and render other daemon lists with `<Keyed>`.
- Keep a standalone Markdown image as its own `image` segment, so updates to the text around it don't remount it. A code fence inside a list item stays in the `markdown` segment, because splitting it out would end the list, and `Markdown` mounts its code block there. Models often write that code, or its closing fence, to the left of the step. `parseMessageSegments` moves it to the step's indentation, because the Markdown lexer would end the list there and read the next steps as code.
- `attachHoverGlide` appends its plane as the list's last child, so `:last-child` and child counts are wrong in those lists. Gate a row's own hover fill with `:where(:not([data-hover-glide] *))`.

## Scrolling and Motion

- **Timeline scroll** (`src/lib/motion/scrollAnchor.ts`) has two modes, `follow` and `reading`, and leaves momentum to the browser. `overflow-anchor: auto` holds position while reading. WebKit also needs `holdReadingAnchor` around `fetchTail()` and the commit that settles a turn.
- **Pane glides** (`src/lib/shell/paneGlide.ts`) move only transforms. WebKit animates `clip-path` on the main thread, so the edges are clipped by counter-translated `overflow: clip` layers instead. `--bar-inset` stays set between glides.
- **Springs** use WAAPI through `animateSpring`. WebKit gets sampled keyframes ([why](UPSTREAM_WORKAROUNDS.md#sampled-keyframes-instead-of-linear-springs)).
- **Terminal resize:** the terminal dialog locks xterm's width until its rail settles, so a glide costs one `fit()` and one PTY resize.
- `src/styles/cssInvariants.test.ts` enforces the compositor rules, and its test names say what each one bans.

## Rejected Approaches

These were tried and dropped. Don't bring one back without new evidence.

- **`content-visibility: auto` on timeline rows:** estimated heights corrupt `scrollHeight` and break the scroll anchor.
- **Mounting rows in batches on a thread switch:** visible pop-in, a slower total load, and fights with wheel input.
- **A byte cap or background eviction for cached timelines:** warm switches stop being instant.
- **Projecting only the changed tail of a timeline:** more bookkeeping, with no gain over `mergeOptimisticItems`, `groupTimelineBlocks`, and `reconcileTimelineBlocks`, which already keep references.
- **A runway element, halting momentum, or morphing a sent message in JS:** replaced by the two scroll modes and CSS `data-arrive`.
- **JS wheel-owner locking on the timeline scroller:** preventing `wheel` events and writing `scrollTop` on the main thread desyncs from WebKit's native momentum scrolling (producing sawtooth snap-backs when nested scrollers pass under the pointer), cannot tell decaying outer momentum from an intentional nested scroll because `WheelEvent` has no gesture phase, and opts the whole timeline out of compositor-thread wheel scrolling via non-passive wheel listeners.
- **Virtualizing short files and diffs:** only files above the threshold in `src/lib/timeline/virtualLines.ts` need it. Those skip mutation observing in `attachScrollFade`.
- **Caching Markdown while it streams:** the caches would hold intermediate drafts.
- **Reusing a streaming `list`, `blockquote`, or indented code block early:** its end is known only once the next block's first line is complete.
- **Splitting highlighted code at a prefix, unwrapping word spans mid-stream, or a global `selectionchange` listener:** all tested and rejected.
- **Spring loops on `requestAnimationFrame`:** WAAPI runs them off the main thread.
