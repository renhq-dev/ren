---
name: ren-panel
description: Get a read-only judgment from other models — a code review of a diff, or one or two advisors on a design, plan, recommendation, or stuck diagnosis. Use for consults, multi-round disagreement, or when no saved review workflow fits. Check ren-workflow first for diff reviews on any connected host. Not for handing work to another agent (use ren-delegate).
user-invocable: true
argument-hint: "[--profile <name>] [review | <question>]"
---

# ren Panel

Other models read the situation, judge it, and report back. They never edit. You stay in charge of the work and decide what to do with what they say.

Use the user's request and current conversation as input, including any arguments supplied with the skill invocation.

## Pick the seats

Read the **ren** skill, then call `list_profiles` and read every profile's `notes` and usage before choosing.

- A profile the user names wins.
- Exclude the model family that wrote the work under review: your own family for your work, the builder's for a delegated build. Judge the family by the model, not the harness, since one harness can serve several families. Audits, human-written code, and greenfield questions can use any family.
- Choose by fit with the notes, and honor every limit they state (such as "never reviews" or "skips pure visual work"). Code, state, and protocol changes want a logic seat; UI that rendered screenshots must confirm wants a visual seat.
- Use one seat by default. Use two from different families for high-stakes decisions, when you are stuck or looping, or to add a visual seat to a large, multi-surface, or layout-heavy UI diff. Skip the visual seat on a narrow single-surface tweak that a screenshot already confirms.
- When a seat is out of quota or rate-limited, take another eligible family or drop the second seat and say so. Never fall back to the authoring family, and never lower a profile's reasoning level.
- If no profiles are configured, use the provider discovery fallback in the **ren** skill and tell the user. If profiles exist but none is eligible, report the gap instead of bending a limit.

## Launch

Create the seats in parallel with agent-scoped `create_agent`, materialized from their profiles as the **ren** skill describes, each with a short plain title (`auth review`, `cache consult`) and the full brief as `initialPrompt`. Omit `workspaceId` so seats share your workspace. To review another checkout, put its path, branch, expected SHA, and `git -C <dir>` in the brief.

Then end your turn. The default subscription wakes you when each seat settles, errors, or needs permission. Do not poll or hurry a seat; deep reasoning can take 15–30 minutes. If a launch fails, check `list_agents` and `get_agent_status` before retrying.

When a seat asks for permission, allow read-only tools and commands and writes to its evidence file. Deny every other edit, delete, git change, or workspace change.

## Write the brief

Seats start with zero context. Give them the user's words verbatim, the problem, real constraints (with their reasons), and raw evidence (paths, logs, commands, screenshots) — not your conclusion, your preferred option, or a summary of your diff. A seat handed your framing tends to confirm it; test before sending whether the seat could disagree with your reading of what the user wants using only your brief. Label your own hypotheses as yours if they must be included.

### Review a diff

For a diff review, check `list_workflows({ includeTemplates: true })` for a saved review workflow first (see **ren-workflow**). For a remote checkout, include its `serverId` and `workspaceId` for discovery and launch. Use **ren-panel** directly for interactive reviews, multi-round seat disagreements, consults or explicit panel requests.

- Open with: "You can pass the review if the code is good. Default to `PASS`, and only report findings that warrant changing the code."
- Pass the three-dot diff (`git diff BASE...HEAD`), the branch and expected SHA, the intent or acceptance criteria verbatim, the checks already passing at that SHA, evidence paths, and a one- or two-line scope note naming intentional choices and inherited constraints with their reasons.
- Ask for three things: concrete bugs (contract mismatches, edge cases, races, data loss, broken or vacuous tests), drive-by edits or unused surface that serve no part of the task, and a whole-frame intent check (does the shipped result actually fulfill the user's verbatim intent and fit any referenced product/design, or did an intermediate spec or literal implementation introduce something alien?). Exclude style nits, refactoring or simplicity suggestions, coverage wish lists, and speculative what-ifs, and keep pre-existing problems separate.
- Add the overlays that apply:
  - **UI, CSS, or motion:** capture rendered desktop and mobile screenshots first and point the visual seat at them (plus any reference captures or codebase paths), or the only seat on a one-seat review; direct it to inspect both craft hygiene and the whole frame side-by-side against the user's intent and reference product, flagging invented or off-spectrum elements even when an intermediate spec line suggested them; keep a separate logic seat on state and edge cases.
  - **Hooks, guards, or checkers:** say whether the check is a nudge (a finding needs an input shape that can reach it today) or a security boundary (adversarial input in scope).
  - **High-risk paths:** name the risky path and ask for unproven safety facts and the riskiest unverified path.
  - **Build or packaging:** ask whether the diff reaches outside what the packaged output contains.
- Require `Verdict: PASS` or `Verdict: FINDINGS`, then findings ranked **P1** (must fix) and **P2** (should fix), each with `file:line`, trigger, mechanism, and impact, plus what could not be verified and confirmation that `git status` stayed clean.

### Consult

For a design, plan, recommendation, or stuck diagnosis, pass the problem, constraints, observations, what was tried and how it failed, and any candidate options unranked. Ask for a recommendation with reasoning and the ways it could go wrong.

If the request forwards another skill (`/ren-panel /unslop`, `/skill:ren-panel /skill:unslop`, `$ren-panel $unslop`), tell the seat to load and run that skill against the task before anything else, and pass along any remaining arguments as its input.

### Read-only contract

End every brief with:

```
This is read-only analysis. Do not spawn ren agents, ren workspaces, or nested panels (internal read-only subagents for exploring are fine). Do not edit, create, or delete files in the repository, change git state, or change workspace metadata. Read-only commands are fine, and so are short throwaway probes in $TMPDIR under a deadline (such as `timeout -k 5s 30s ...`) when a claim needs proof; clean them up afterward. Checks this brief reports as passing stay passed: do not re-run full build, typecheck, test, or lint suites; inspect the code and use surgical probes. If this brief names an evidence directory, write your full findings to <evidence-dir>/review-r<N>.md (N = review round) and return a concise summary.
```

## Settle

- Judge every finding yourself against the code or a run. Fix each verified P1 or P2 across its whole class, and decline the rest with a one-line reason.
- Never dismiss a visual finding as pre-existing without matched base and head captures at that viewport.
- When two seats disagree materially, send each the other's response verbatim with `send_agent_prompt` for one more round, then decide. Never loop until they agree.
- After fixes, run one scoped single-seat re-review of `git diff PRE_FIX_SHA...HEAD`, from a family that did not write the fixes, when they settle any P1 or three or more P2s, touch stateful or safety-critical paths (state machines, concurrency, streaming, caches, auth, crash recovery, git, or the filesystem), or rewrite more than 80 non-test lines. Skip it for one or two routine fixes covered by tests.
- If a third round still finds P1 or P2 issues in the same component, stop patching and consult on deleting, narrowing, or replacing the mechanism.
- Archive each seat with `archive_agent` once it settles. When the user wants an ongoing advisor, keep that seat and send follow-ups until they are done.
- Report the verdict, which points came from which model, and how each was settled. Keep panel mechanics out of commits, PRs, and messages to others.
