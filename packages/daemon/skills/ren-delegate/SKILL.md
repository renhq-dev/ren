---
name: ren-delegate
description: Delegate a build to another agent in its own nested worktree, then verify and integrate what it returns, or hand the task off entirely. Use when the user says "delegate", "hand off", "hand this to", or "have X build it", or when independent slices can run in parallel. Not for read-only reviews or second opinions (use ren-panel).
user-invocable: true
argument-hint: "[--profile <name>] <task>"
---

# ren Delegate

Another agent does the writing. By default you stay responsible: the worker builds in its own worktree, and you verify and integrate what it returns. When the user wants to pass the task on and stop tracking it, hand it off instead.

Use the user's request and current conversation as input, including any arguments supplied with the skill invocation.

## Decide what to delegate

Delegate independent, branchable work with clear acceptance criteria, and split parallel slices so no two workers edit the same files. Keep tightly coupled work, open design questions, turn-by-turn steering, and tiny edits yourself.

## Pick the builder

Read the **ren** skill, then call `list_profiles` and read every profile's `notes` and usage. Use the profile the user names, or the one whose notes and remaining quota best fit the work as a builder, and honor every limit the notes state (such as "never edits code"). Materialize it into `create_agent` as the **ren** skill describes. If no profiles are configured, use the provider discovery fallback in the **ren** skill and tell the user. If profiles exist but none is eligible, report the gap instead of bending a limit.

## Place the worker

1. Create a nested worktree with `create_workspace({ isolation: "worktree", mode: "branch-off", branchName, baseBranch, worktreeSlug, title, metadata: { parentAgentId } })`, where `parentAgentId` is your own agent ID (`$REN_DAEMON_AGENT_ID`). The workspace nests under yours, and the worker shows under you before its first turn. Pass `baseBranch` explicitly: usually `origin/main`, or your branch when the work builds on it. For another registered project, pass its `projectId` from `ren-daemon project ls --json` instead of `path`.
2. Call `create_agent({ workspaceId, title, provider, settings, initialPrompt })` with a short plain title and the brief below, then follow **Agent delegation** in the **ren** skill to verify parentage.

Never put a builder in your own workspace: two writers in one checkout collide. When the repository provides its own delegation command (one that also provisions setup, devboxes, or services), use it in place of these two steps.

## Write the brief

The worker starts with zero context, so the brief is a self-contained contract. Never write "as discussed above" or assume shared taste: quote the exact paths, excerpts, tokens, and values to reuse. Drop sections that don't apply.

```
## Task
[Imperative description. Say whether to implement, refactor (not rewrite), or investigate only.]

## Context
[Why this task exists.]

## Relevant files
- `path/to/file.ts` — [what it is and why it matters]

## Current state
[What's done, what works, what doesn't.]

## What was tried
- [Approach] — [why it failed or was abandoned]

## Decisions
- [Decision] — [rationale]

## Acceptance criteria
- [ ] [Criterion]

## Verification
[Exact commands to run and what must pass.]

## Review
[By default, run ren-panel on your own diff and settle every finding before reporting, then report the verdict and how each finding was settled. Or: "The parent reviews", when batching several tiny slices into one review.]

## Constraints
[Non-goals, files not to touch, and the delivery limit: local commits only, push, open a PR, or nothing.]
```

## Integrate

Keep the default subscription and end your turn; ren wakes you when the worker settles, errors, or needs input. Then:

- Read the whole diff and run the key checks yourself instead of trusting the summary. Check the reported review verdict, and challenge a declined P1 or P2 or a skipped review.
- When combining several workers took a nontrivial conflict resolution or cross-slice change, run one scoped **ren-panel** review on it.
- Once the work is merged, integrated, or explicitly parked, archive the workspace with `archive_workspace`. Pass `force: true` only when discarding uncommitted work on purpose.

## Hand off

When the user wants to pass the task on and stop tracking it:

- Use the same builder choice and brief. "What was tried" and "Decisions" matter most here.
- Place the receiver in your current workspace when it should continue uncommitted work there, and stop editing it yourself. Otherwise create a worktree as above, without `metadata.parentAgentId`.
- Create it with `create_agent({ detached: true, ... })` so it has no parent link, subscription, or archive cascade, then return its agent and workspace without waiting.
- To promote an existing subagent instead, call `organize_thread({ threadId, detach: true })`.
