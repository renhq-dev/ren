---
name: ren
description: ren reference for managing hosts, projects, workspaces, agents, workflows, swarms, schedules, and heartbeats.
---

ren is a remote daemon that manages coding agents and terminals. Control it through MCP tools or the CLI. The tools describe their own parameters; this guide covers what spans them.

## Connected hosts

Call `list_hosts` to discover the calling daemon (`self`) and its registered destinations (`hosts`). Use a destination's `serverId` for tool calls; labels are display names.

`create_workspace`, `list_workspaces`, `inspect_workspace`, `update_workspace`, `archive_workspace`, `create_agent`, `archive_agent`, `cancel_agent`, `send_agent_prompt`, `subscribe_agent`, `unsubscribe_agent`, `get_agent_status`, `get_agent_activity`, `list_agents`, `list_profiles`, `list_providers`, `list_models`, `inspect_provider`, `run_workflow`, `workflow_status`, `workflow_history`, `list_workflows`, `stop_workflow`, `start_swarm`, `swarm_status`, `swarm_summary` and `stop_swarm` accept `serverId`. Omit it for the calling daemon. Other MCP tools operate on the calling daemon.

Keep an agent's `{ serverId, agentId }` together. For example, call `send_agent_prompt` with:

```json
{ "serverId": "srv_build", "agentId": "agent_123", "prompt": "Continue" }
```

Agent callers can use `create_agent`, `send_agent_prompt`, `run_workflow` and `start_swarm` with `files`, an array of up to 16 absolute paths on the **calling host**, even with `serverId`. Use regular files up to 50 MiB each and 100 MiB total. Daemon state outside uploads is off limits. For example, pass `"files": ["/tmp/spec.md", "/tmp/shot.png"]` alongside the prompt. The destination saves a copy of each file. Agent prompts show raster images inline. Run launches return destination paths in `files`. Workflow scripts receive `meta.files` and swarm peers see the references with the goal.

Other remote paths and workspace IDs belong to the destination. `list_agents` searches the whole target host unless you pass `cwd` or `workspaceId`.

Manage registrations through the CLI; use the returned `registrationId` for updates and removal:

```bash
ren-daemon --host localhost:6768 host add localhost:6779 --label build
ren-daemon --host localhost:6768 host ls --json
```

## Projects

Manage the daemon's project registry through the CLI:

```bash
ren-daemon project create [path]
ren-daemon project ls
ren-daemon project rename <project-id> <name>
ren-daemon project rename <project-id> --reset
ren-daemon project delete <project-id> [--force]
```

For a local daemon, `project create` defaults to the current directory and resolves relative paths on the CLI machine. With `--host` or `REN_DAEMON_HOST`, always provide a path; the target daemon interprets it on its own machine. Deleting a project archives its active workspaces, disposes ren-managed worktrees, and removes the project from ren without deleting the project directory. If any workspace warns (such as uncommitted changes, a running agent, or a plugin guard), `project delete` exits `1` with `PROJECT_REMOVE_BLOCKED` without changing anything — report the warnings to the user and pass `--force` only when the user agreed or the work is known to be disposable.

## Workspaces

**`create_workspace`** — create a workspace independently of any agent. Required: `isolation` (`local`, `worktree`, or `managed`). `managed` creates a standalone directory without a project (`path` and `projectId` must be omitted). Worktree isolation supports `mode: "branch-off" | "checkout-branch" | "checkout-pr"`: use `branchName`/`baseBranch` for a new branch, `branch` for an existing branch, or `prNumber` plus optional `forge` for a change request. Use `path` for a local directory or source checkout and `projectId` for the owning project; when no path is supplied, a worktree may resolve its source from `projectId`. `worktreeSlug` controls the managed path, and `metadata` attaches initial structured JSON metadata. Returns the workspace descriptor centered on `workspaceId` (including `metadata`).

Choose `baseBranch` explicitly: `origin/main` selects the remote-tracking branch; `refs/heads/main` selects local main. A bare name such as `main` resolves remote-first, to `origin/main` when it exists. ren retains the resolved ref for workspace comparisons, even after rebasing the branch or changing its PR target.

Archiving a workspace archives its agents and terminals. Local directories remain; ren removes an owned worktree only after its final active workspace reference is archived. If `archive_workspace` fails with warnings, report them to the user and pass `force: true` only when the user agreed or the work is known to be disposable.

## Agents

Agent profiles are the preferred source for the `settings` of `create_agent` (see below).

Agent-scoped creation creates your subagent by default (`detached: false`). Pass `detached: true` to create an independent agent with no parent link, UI nesting, or archive cascade. On your own host, omit `workspaceId` to use your current workspace. On another host, first list or create a workspace with that `serverId`, then pass its `workspaceId` and the same `serverId` to `create_agent`. Placement never changes parentage.

To detach an existing local subagent, call `organize_thread({ threadId, detach: true })`; detaching also clears parent-bound subscriptions. A cross-workspace child remains your subagent even though it also appears as a normal tab in its workspace.

Agent-scoped `create_agent` defaults `subscribe` to `true` when attached (`detached: false`) and `false` when `detached: true`. Pass `subscribe` explicitly to override either default. Subscriptions are durable across turns and restarts.

### Agent delegation

Use **ren-workflow** for scripted or saved multi-step builds and reviews and **ren-swarm** for peers coordinating changes in one shared worktree. Both run locally or on a connected host with its `serverId` and destination `workspaceId`. Use **ren-delegate** for interactive single-agent delegation or detached handoffs and **ren-panel** for read-only consults and ad-hoc panels.

- Create a managed child from its intended ren parent using agent-scoped `create_agent`. Use `workspaceId` to place the child in another workspace. If a provider-native child cannot confirm its ren caller scope, have the intended parent make the call.
- Before delegating with the CLI, verify that `REN_DAEMON_AGENT_ID` identifies the intended parent on the target daemon. If the ID is missing or differs, have the intended parent make an agent-scoped call. User-initiated top-level launches can run without a caller.
- Read the created child on its host. Compare `get_agent_status` → `snapshot.labels["ren.parent-agent-id"]` or `ren-daemon agent inspect <child-id> --json` → `ParentAgentId` with the intended parent ID. If the relationship cannot be verified, report the child ID and observed state and pause creation retries until the existing child is accounted for.

## Sending prompts to agents

`send_agent_prompt` sends a follow-up to an existing agent and returns at once.

Leave `activeTurnBehavior` out unless you want non-default handling when the agent is mid-turn:

- `steer` (default): the agent reads the message at its next step and keeps working. If its provider cannot steer (or refuses steering mid-turn), the message waits until the turn ends instead of interrupting it.
- `queue`: wait until the running turn ends.
- `interrupt`: stop the running turn and start a new turn with the message.

Read `guidance` in the response. If your message is waiting for turn end and cannot wait, send a short `interrupt` follow-up instead of resending (agent follow-ups carry earlier agent-queued messages ahead of them).

A steer the agent has not read is lost if its turn stops or is interrupted, along with the messages it carried. For a message that must arrive, use `queue` or `interrupt`.

## Agent profiles and provider discovery

**`list_profiles`** — named launch bundles configured by the human. Before choosing how to launch a delegated agent, call this tool and read every profile's `notes`. When usage reporting is enabled, matching profiles reference the top-level `usage` map through `usageReportIds`; consider quota, balances, reset times, and staleness when choosing. Pick a named profile the user requested, or the profile whose notes best match the work.

There is no `profile` parameter on `create_agent`. Materialize the selected profile into the call:

- combine `provider` and `model` as the `provider/model` value for `create_agent.provider`
- copy `modeId` to `settings.modeId`
- copy `thinkingOptionId` to `settings.thinkingOptionId`
- copy `systemPrompt` to `settings.systemPrompt`
- copy `options` to `settings.features`

Omit absent values. Do not remember a selected profile or infer drift later; a profile is only launch configuration.

If no profiles are configured, or the user asks for a provider or model no profile covers, use the provider discovery tools below rather than guessing, and tell the user. When profiles exist but none fits the work, report that instead of improvising a launch configuration.

The full list from `list_models` can be large. Use it only when you need model IDs or thinking options.

For remote launches, pass the same `serverId` to discovery tools and `create_agent`. The optional `cwd` for remote `inspect_provider` belongs to the destination and defaults to its home directory.

Only set feature IDs returned by `inspect_provider`. For Codex fast mode, look for `service_tier` and pass `settings: { features: { "service_tier": "fast" } }` to `create_agent` or `update_agent`.

## Workflows

For a remote workflow, pass the same `serverId` on every call and a destination `workspaceId` for launch, validation, resume or template discovery. Only the launching thread can inspect remote runs. Call `list_workflows({ includeTemplates: true })` for runs and templates. Check a template with `run_workflow({ name, title, args, validateOnly: true })` (set a short `title` to distinguish parallel runs in the sidebar and waiting menu). Omit `validateOnly` to launch and save the returned `runId`. A terminal message wakes the launching thread.

From that thread use `workflow_status({ runId })` for progress and results, `workflow_history({ runId })` for logs and omitted results, and `stop_workflow({ runId })` to cancel. Use **ren-workflow** to write or debug QuickJS scripts and recover interrupted runs.

## Swarms

Use **ren-swarm** when 2–8 equal peers need to coordinate on one Git branch. Remote launches require the destination `workspaceId`. Pass its `serverId` to all four coordinator tools. Prepare a fresh worktree with dependencies ready. Call `start_swarm({ name, goal, workspaceId, expectedBranch, peers })` with one shared goal and a `name` and optional `profileId` per peer. Save the returned `runId`. There is no `list_swarms` tool.

Only the launching thread can call `swarm_status({ runId })` for progress, `swarm_summary({ runId })` for results or `stop_swarm({ runId })` to cancel. A terminal message wakes that thread when all peers sign off or the swarm stops.

## Schedules and heartbeats

Use `create_schedule` when the recurring work should live in fresh agents. Runs archive their workspace when they end; pass `archiveOnFinish: false` when someone reads or answers the run afterward.

Use `create_heartbeat` for reminders, PR/build babysitting, and status checks that should return to this conversation.

There is no heartbeat update tool. Delete and recreate a heartbeat when its task or cadence changes.

Write schedule and heartbeat prompts to stand on their own across runs: state the goal, what done or "nothing to do" looks like, where durable state lives, and any real limits with their scope, reason, and exception. Describe the outcome and checks rather than a fragile step-by-step recipe.

## Waiting

Attached subagents created with `create_agent` start with a durable subscription (`subscribe: true`) that notifies you when they settle (idle with no active work or PR watches), error, need input, or close while active — including across hosts.
`send_agent_prompt` never changes subscriptions and returns `subscribed: true | false`; call `subscribe_agent` if you want updates from an unsubscribed agent, and `unsubscribe_agent` to stop receiving them.
Finish your turn and wait for notifications instead of polling.

## CLI semantics

The CLI and tools use the same ownership semantics even where their syntax differs. Top-level `ren <command>` forwards agent and resource commands (`ls`, `run`, `logs`, `stop`, `delete`, `send`, `inspect`, `wait`, `archive`, `agent`, `host`, `plugin`, `project`, `provider`, `workspace`) to `ren-daemon` targeting ren's daemon home (`<REN_STATE_DIR>/daemon`, default `~/.local/state/ren/daemon`) automatically unless overridden with `--home`, `--host`, `REN_DAEMON_HOME`, or `REN_DAEMON_HOST`. Inside `ren`'s terminals, `ren-daemon` is also on `PATH` with `REN_DAEMON_HOME` inherited.

```bash
ren workspace create --isolation worktree --mode branch-off --new-branch fix-x --base origin/main
ren workspace create --isolation worktree --mode checkout-branch --branch existing-work
ren workspace create --isolation worktree --mode checkout-pr --pr-number 42
ren run --provider codex/gpt-5.4 --mode full-access --workspace <workspace-id> "<prompt>"
ren run --provider codex/gpt-5.4 --mode full-access --new-workspace worktree --worktree-mode branch-off --new-branch fix-x --base origin/main "<prompt>"
ren send <agent-id> "<follow-up>"
ren send <agent-id> --behavior steer "<follow-up that cannot wait>"
ren ls
```

Discover with `ren <cmd> --help` (or `ren-daemon --help` inside `ren`'s terminals).

For product questions, setup, logs, version problems, or troubleshooting, use the **ren-help** skill.
