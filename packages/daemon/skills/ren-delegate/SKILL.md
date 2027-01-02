---
name: ren-delegate
description: Delegate an interactive build to another agent in its own nested worktree, then verify and integrate what it returns, or hand the task off entirely. Use for interactive steering, detached handoffs, or when no saved workflow fits. For repeatable multi-step build/review loops on any connected host, check ren-workflow first. Use ren-panel for read-only consults.
user-invocable: true
argument-hint: "[--profile <name>] <task>"
---

# ren Delegate

Another agent does the writing. By default you stay responsible: the worker builds in its own worktree, and you verify and integrate what it returns. When the user wants to pass the task on and stop tracking it, hand it off instead.

Use the user's request and current conversation as input, including any arguments supplied with the skill invocation.

## Decide what to delegate

For repeatable builds and reviews, check `list_workflows({ includeTemplates: true })` first and prefer a saved workflow (see **ren-workflow**). On a connected host, include its `serverId` and destination `workspaceId` for discovery and launch. Use **ren-delegate** for interactive steering, back-and-forth Q&A or a detached handoff.

Delegate independent, branchable work with clear acceptance criteria, and split parallel slices so no two workers edit the same files. Keep tightly coupled work, open design questions, turn-by-turn steering, and tiny edits yourself.

## Pick the builder

Read the **ren** skill, then call `list_profiles` and read every profile's `notes` and usage. Use the profile the user names, or the one whose notes and remaining quota best fit the work as a builder, and honor every limit the notes state (such as "never edits code"). Materialize it into `create_agent` as the **ren** skill describes. If no profiles are configured, use the provider discovery fallback in the **ren** skill and tell the user. If profiles exist but none is eligible, report the gap instead of bending a limit.

## Place the worker

1. Create a nested worktree with `create_workspace({ isolation: "worktree", mode: "branch-off", branchName, baseBranch, worktreeSlug, title, metadata: { parentAgentId } })`, where `parentAgentId` is your own agent ID (`$REN_DAEMON_AGENT_ID`). The workspace nests under yours, and the worker shows under you before its first turn. Pass `baseBranch` explicitly: usually `origin/main`, or your branch when the work builds on it. For another registered project, pass its `projectId` from `ren-daemon project ls --json` instead of `path`.
2. Call `create_agent({ workspaceId, title, provider, settings, initialPrompt })` with a short plain title and the brief below, then follow **Agent delegation** in the **ren** skill to verify parentage.

Never put a builder in your own workspace: two writers in one checkout collide. When the repository provides its own delegation command (one that also provisions setup, devboxes, or services), use it in place of these two steps.

## Write the brief

The worker starts with zero context, so the brief must stand on its own — never write "as discussed above" or assume shared taste.

- **Lead with the goal, governing principles, and primary references** (the user's intent, quality bar, exact paths to reference code/docs/captures the worker must inspect directly, and why the work exists). Point to primary sources instead of translating them into prescriptive checklists, and describe what success looks like and how to check it rather than a step-by-step recipe unless a protocol or ordering is a real invariant.
- **Transmit the user's words, not only your summary.** Quote the user's request and limits verbatim (or point to them), tag your own findings, hypotheses, or derived notes separately from user-locked requirements, and tell the worker that `user intent and principles > live reference and code reality > brief prose` — if a brief line contradicts the user's intent or the live reference, the worker should challenge or drop it instead of obeying blindly. Test before sending: using only this brief, could the worker disagree with your reading of what the user wants?
- **Give every constraint its scope, reason, and exception** in one sentence so literal models don't over-apply a narrow caution to routine work.
- **Keep only the sections the task needs** — the layout below is optional scaffolding, not a form to fill out:

```
## Goal & user request
[Why this work exists, how it fits the larger goal, and the user's request verbatim.]

## Context & relevant files
- `path/to/file.ts` — [what it is and why it matters]
[Exact tokens, excerpts, current state, decisions with rationale, or dead ends already tried — label your own findings as yours.]

## Done & verification
- [What done looks like / acceptance criteria.]
- [Exact commands or checks that prove it.]

## Review
[By default, run a contrasting review (a saved review workflow if present, or ren-panel) on your own diff and settle every finding before reporting, then report the verdict and how each finding was settled. Or: "The parent reviews", when batching several tiny slices into one review.]

## Constraints
[Real limits with scope, reason, and exception — non-goals, files not to touch, and delivery boundary: local commits only, push, open a PR, or nothing.]
```

## Integrate

Keep the default subscription and end your turn; ren wakes you when the worker settles, errors, or needs input. Then:

- Read the whole diff and run the key checks yourself instead of trusting the summary. Check the reported review verdict, and challenge a declined P1 or P2 or a skipped review.
- When combining several workers took a nontrivial conflict resolution or cross-slice change, run one scoped **ren-panel** review on it.
- Once the work is merged, integrated, or explicitly parked, archive the workspace with `archive_workspace`. Pass `force: true` only when discarding uncommitted work on purpose.

## Hand off

When the user wants to pass the task on and stop tracking it:

- Use the same builder choice and brief — include the user's original words, decisions with rationale, and what was already tried.
- Place the receiver in your current workspace when it should continue uncommitted work there, and stop editing it yourself. Otherwise create a worktree as above, without `metadata.parentAgentId`.
- Create it with `create_agent({ detached: true, ... })` so it has no parent link, subscription, or archive cascade, then return its agent and workspace without waiting.
- To promote an existing subagent instead, call `organize_thread({ threadId, detach: true })`.
