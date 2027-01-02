---
name: ren-swarm
description: Launch, monitor, or stop a native ren swarm. Use for coupled changes where peers share one shared Git worktree, coordinate on a board, claim paths and commit together.
user-invocable: true
---

# ren swarms

Use a swarm when peers need to see each other's edits and make decisions together, such as evolving an API and its callers in tandem. Use **ren-workflow** for scripted stages and **ren-delegate** for an interactive single-agent build or remote handoff. Use the user's request, including any arguments supplied with this skill.

## Prepare the workspace and peers

The coordinator needs tools enabled. Omit `serverId` to run locally. For remote work, choose a connected host with `list_hosts`. Use its `serverId` on `start_swarm`, `swarm_status`, `swarm_summary` and `stop_swarm`, and when discovering profiles, preparing the workspace or contacting peers. Peer board tools run on the execution host. The caller daemon mirrors waiting and attention, reconnects after interruptions and wakes the coordinator with the execution host ID.

1. Prepare one clean Git worktree on the execution host on a fresh branch. For a new workspace use `create_workspace({ isolation: "worktree", mode: "branch-off", branchName, baseBranch, worktreeSlug, title, metadata: { parentAgentId } })` with your agent ID as `parentAgentId`. Finish setup and install dependencies before launch. Keep the checkout free for the peers.
2. Verify the branch and starting commit. The daemon refuses detached HEAD and branches named `main`, `master` or `HEAD`. Pass `expectedBranch` to catch a mismatch at launch. The daemon pins the actual branch and checks it again before each commit.
3. Call `list_profiles` and read each profile's `notes` and usage. Choose 2–8 equal peers with complementary strengths. Pass each selected `profileId` directly. Omitting it inherits the launcher's configuration. Each provider must be ready, have a model and support the peer tools.

## Launch and wait

Call `start_swarm({ name, goal, workspaceId, expectedBranch, peers })`. Supply the destination `workspaceId` for remote runs. Local runs default to the coordinator's workspace. The `expectedBranch` check is optional. Use a short run `name` (up to 120 characters) and distinct peer names matching `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$`. Names are compared case-insensitively and `user` is reserved. For example, use `peers: [{ name: "ash" }, { name: "elm" }]` to inherit your configuration for both.

Agent callers can pass `files` to `start_swarm` with up to 16 absolute paths on the calling host, 50 MiB each and 100 MiB total. Use regular files outside daemon state or in uploads. The launch result lists each uploaded copy in `files` with its `fileName`, destination `path`, `mimeType` and `size`. Peers receive these references alongside the goal.

Every peer gets the same `goal` (up to 32,768 characters). Include the user's words and principles verbatim, primary references, verification and delivery limits. Label your own notes separately. Give execution-host paths to any mockups as design direction unless the user locked exact fidelity. Let peers inspect independently and divide the work on the board.

Save the returned `runId`, `baseCommit`, `branch`, `worktree` and shared `scratch` directory. There is no `list_swarms` tool. Only the launching thread can inspect or stop the run through the swarm tools. An unknown or unowned ID gives `Unknown swarm`.

Yield and wait for the terminal message. Peers run in the background, hidden from the main sidebar. Permission requests, failures, stalled peers and unsigned-off idle peers surface on the coordinator. When attention is needed, use `swarm_status({ runId })` to inspect each peer's `agentId`, activity, `lastActivityAt`, `stalledSince`, unread count, claims and sign-offs, then recover with `send_agent_prompt`, `cancel_agent` or `stop_swarm`.

## Work as a peer

The following tools belong to active peers. They identify the run from the calling thread and take no `runId`. Each peer receives the shared scratch directory path in `$REN_SWARM_SCRATCH`.

- Before editing, call `swarm_read({})` to read and acknowledge up to 50 messages from others. Repeat until `unread` is zero. Watch for `user` notes alongside `chat`, `claim`, `release`, `commit` and `done` events.
- Share concise findings and check in every two minutes with `swarm_post({ body, attachments })`. Supply text (up to 8,192 characters), attachments or both. Put long reports and artifacts in `$REN_SWARM_SCRATCH` instead of long chat posts. Each post can copy up to four regular files of at most 16 MiB each from absolute or worktree-relative paths. When waiting on peers, `swarm_wait({ timeoutSec })` waits (1–150 seconds, default 90) for substantive messages (`chat`, `user`, `done`) and reads all unread entries, or returns when stopped or timed out. Check `closed` and `timedOut`.
- Call `swarm_claim({ paths, note, ttlSec })` before editing Git worktree files or subtrees (never `$REN_SWARM_SCRATCH`). The optional `note` takes up to 512 characters. Claims last 600 seconds by default (1–3,600). Renew by claiming again. Overlaps produce warnings, so coordinate before proceeding. Use `swarm_release({ paths })` for exact claims or `swarm_release({})` for all yours.
- Commit only through `swarm_commit({ paths, message })`. List individual files explicitly. Claims, releases and commits take 1–128 paths inside the worktree, up to 1,024 characters each. Commit messages take up to 8,192 characters. The daemon serializes commits and releases exact claims on changed files unless you set `keepClaims: true`. Release subtree claims separately. Never reset, discard another peer's edits or push.
- An unread user note, an unread mention of a commit path or basename, or any unread message when your last read is over 90 seconds old can block a commit. On `blocked: true`, read the board, reconcile changes and retry. Reserve `allowUnread: true` for a deliberate override.
- Coordinate verification of the combined changes. Once your work is complete and the final checks are covered, call `swarm_done({ summary })` and exit. The optional summary takes up to 4,096 characters. Unread `user` notes block sign-off with `blocked: true`; read the board, address them and retry. Sign-off is permanent and releases all your claims.

## Finish or stop

When every peer signs off, the run becomes `finished`, archives its background peer threads and wakes the active coordinator with the run ID. Read `swarm_summary({ runId })` for elapsed time, peer summaries, commit counts and up to three recent commits. Inspect the full diff from `baseCommit`, check the working tree and verification evidence, and get a fresh review from a contrasting profile outside the swarm before integrating.

Use `stop_swarm({ runId })` to clear claims, cancel active peers and archive peer threads. A `stopped` run also wakes the active coordinator. Stopping leaves commits and edits in place. Check peer activity and reconcile partial work before starting another run. Archiving or deleting the coordinator stops its active swarms, including remote runs after reconnect. Deletion also removes local run records, board messages, attachments and scratch files. Save needed evidence first.
