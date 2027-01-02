---
name: ren-workflow
description: Write, validate, run, debug, or resume native ren QuickJS workflows. Use for saved .js templates, inline run_workflow scripts, worker sessions, structured results, and workflow cards.
user-invocable: true
---

# ren workflows

Use a workflow when JavaScript can decide what to run next from worker results. Keep decisions in QuickJS and give workers the parts that need repository access or judgment. Use the user's request, including any arguments supplied with this skill. If asked only to write or check a script, stop after validation.

## Find and validate a script

Omit `serverId` to run locally. For a connected host, use its `serverId` from `list_hosts` on all five workflow tools, including status, history and stop. Pass a destination `workspaceId` for remote launch, validation, resume and template discovery. Scripts, profiles and worker workspaces belong to that host. Workers inherit the caller's selection and tool restrictions by default. Only the launching thread can inspect its remote runs.

Agent callers can pass `files` to `run_workflow` with up to 16 absolute paths on the calling host, 50 MiB each and 100 MiB total. Use regular files outside daemon state or in uploads. Validation checks the files without saving copies. Launch returns `files`, also available as `meta.files` in the script, with `fileName`, `path`, `mimeType` and `size`. Pass destination paths such as `meta.files[0].path` to workers. Resume reuses the saved references. The caller daemon tracks progress through reconnects, wakes the thread with the execution host ID and stops active runs on archive or deletion.

1. Call `list_workflows({ includeTemplates: true })` for this thread's runs and templates. Optional `agentId` lists another local thread's runs and templates without transferring ownership. Discovery checks `<cwd>/.ren/workflows/*.js` before `~/.config/ren/workflows/*.js`. The first matching `meta.name` wins. Use the returned `scriptPath` to disambiguate.
2. For a new run choose exactly one of `name`, inline `script`, or `scriptPath`. Pass a short `title` (up to 120 characters) to distinguish parallel runs in the sidebar and waiting menu; cross-workspace launches default to the target workspace name and persist across resume unless overridden. Pass JSON `args` (default `{}`) and optionally `workspaceId` to select the directory for lookup, relative paths and default worker placement. Symlinks work. A user template can point outside its directory. A repo link must resolve inside the workspace or directly in the user workflows directory. The target must be a regular `.js` file.
3. Call `run_workflow({ scriptPath, args, validateOnly: true })` with the intended inputs. This returns metadata and `valid: true` without running the body or creating workers. It checks parsing, metadata and statically visible workspace, profile and provider selections. Dynamic selections, worker option combinations and schemas can still fail during execution. Discovery skips invalid files, so validate by path to diagnose a missing template or `UNKNOWN_WORKFLOW`.

## Write the body

Start with a literal `export const meta` as the first statement. Use strings, arrays and plain objects. Give `name` up to 120 characters and `description` up to 600. For multiple stages add `phases: [{ title: "Inspect" }, { title: "Decide", detail: "Compare findings" }]` (up to 32, titles up to 120, details up to 240). Call `phase(title)` with the exact title as each stage starts. It finishes the previous active phase and sets the default phase for subsequent calls.

For a single stage omit `phases` or use `phases: []`. This example takes `args.text` and checks two aspects of a draft without tools.

```js
export const meta = { name: "Draft check", description: "Find gaps in instructions" };

if (typeof args.text !== "string" || !args.text.trim()) throw new Error("Provide args.text");
const checks = ["Prerequisites", "Step order"];
const replies = await parallel(checks.map(label => () =>
  agent(`Check ${label} in this draft. Give one issue or an empty string if clear.\n${args.text}`, {
    label,
    tools: "deny",
    schema: {
      type: "object",
      properties: { issue: { type: "string", maxLength: 240 } },
      required: ["issue"],
      additionalProperties: false
    },
    summarize: ({ issue }) => issue
      ? { label: "Gap", tone: "warn" }
      : { label: "Clear", tone: "ok" }
  })
));
if (replies.includes(null)) throw new Error("Incomplete draft check");
const items = replies.flatMap(({ issue }, i) => issue ? [{ title: checks[i], detail: issue }] : []);
return {
  replies,
  display: {
    verdict: items.length ? { label: "Revise", tone: "warn" } : { label: "Clear", tone: "ok" },
    summary: `${items.length} of ${checks.length} checks found gaps.`,
    items
  }
};
```

The remaining script runs as an async function with `meta` and `args`. Return JSON. Use `log(message)` for history (4,096 characters per entry). QuickJS has no imports, additional exports, filesystem, Git, network, `Date`, `performance` or `Math.random`. Have workers with suitable access inspect files, run Git or verify changes and return structured JSON.

- `await agent(prompt, options)` takes a nonblank string. A failed call rejects. Await every required call before returning.
- `await parallel(thunks)` runs zero-argument functions concurrently and preserves input order. A thrown error or rejection becomes `null` in that slot. Check explicitly and throw on missing required work. Filtering out nulls can turn a failed check into a false success. Use `await parallelSettled(thunks)` (or `parallel.settled(thunks)`) to receive `{ status: "fulfilled", value } | { status: "rejected", reason }` per slot without masking rejection reasons.
- `await pipeline(items, ...stages)` runs items concurrently. Each stage receives `(value, index)` and passes its awaited result straight to the next stage for that item. Results retain input order. A thrown stage error rejects the pipeline. A stage that returns `null` passes it on, so check for it before dependent work and in the final results. To isolate failures per item, wrap each item's sequence in a `parallel` thunk.

Budget for 64 agent calls, 6 active at once, two hours elapsed (one hour per worker turn) and one second of QuickJS CPU time excluding worker waits. QuickJS has 16 MiB memory and a 512 KiB stack. Keep the script, serialized args, each worker result and the entire final result (including `display`) within 128 KiB each. The sandbox allows 512 outgoing events, each at most 128 KiB including any wrapper. Keep prompts, options and logs small.

## Choose workers and validate results

All worker options are optional. The sandbox handles `summarize` locally. The daemon rejects unknown option keys.

- Set `workspaceId` to override placement for one worker. Missing or archived targets give `UNKNOWN_WORKSPACE`.
- Read `list_profiles` and each profile's `notes` before selecting a `profileId`. Pass the ID directly. Alternatively supply separate `provider` and `model` strings together, optionally with `thinkingOptionId`, `modeId` and an `options` object. Mixing these with a profile or omitting half the pair gives `INVALID_SELECTION`. Omit all selection fields to inherit the launcher's configuration. Check `UNKNOWN_PROFILE`, `PROVIDER_UNAVAILABLE` or `MODEL_REQUIRED` against the target's configuration.
- For read-only inspection, tell the worker in the prompt to inspect without editing files or taking other mutating actions. The harness does not enforce this guideline. For an explicit check, ask the worker to report `git status --porcelain=v1 -uall` before and after inspection and have the script compare the results.
- Set `tools: "deny"` for reasoning solely from the prompt. `tools: "allow"` cannot override inherited denial. Explicit and inherited tool denial require Codex, Claude or Antigravity. Other provider families fail with `TOOLS_DENY_UNSUPPORTED`. The only ren tool available to workflow workers is `submit_workflow_result` when enabled.
- Give each call a short `label` and optionally a `phase` to override its grouping without advancing the run. Keep `session`, `label` and `phase` within 120 characters each and other IDs within 256.
- Without `schema` the call returns the worker's last message. For decisions supply a JSON Schema object. The daemon validates the submitted `result` via `submit_workflow_result` or parses and validates a JSON-only reply when submission is unavailable or tools are denied. It allows up to two corrections. This validation also applies on follow-up turns using that call's schema.

Use only `type`, `title`, `description`, `properties`, boolean `additionalProperties`, `required`, `items`, `enum`, `const`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems` and `maxItems`. Schemas must compile under strict Ajv and fit 16,384 serialized characters, 128 schema nodes and depth 10 (root at 0).

## Continue a worker

By default each call creates a worker. Reuse a `session` string within the run for sequential turns on the same child thread. For example, await a call with `session: "editor"`, inspect the result, then pass the same session when requesting a correction. Keep the workspace, resolved configuration and effective tool permissions fixed. Labels, prompts and schemas may change.

- `SESSION_BUSY` means a turn is still outstanding. Await it or use distinct sessions for concurrent branches.
- `SESSION_MISMATCH` means the settings changed. Restore them or start a separate session.
- `SESSION_UNAVAILABLE` means the retained thread is missing or archived. Inspect what it did before starting fresh. A failed turn can leave a live session with partial work.

## Make results scannable

Give the workflow, stages and subagents distinct names, such as **Release notes**, **Collect** and **API changes**. Keep labels short for the Right Sidebar and Timeline End cards. Use `summarize(value)` to return a synchronous badge for a successful worker. Keep decisions in the actual result. A badge or verdict changes presentation only.

Return an optional top-level `display` alongside the data. Its shape is shown in TypeScript for reference.

```ts
type Badge = { label: string; tone?: "ok" | "warn" | "danger" | "neutral" };
type Display = {
  verdict?: Badge;
  summary?: string;
  badge?: { text: string; copy?: string; mono?: boolean };
  items?: {
    tag?: Badge;
    title: string;
    titleMono?: boolean;
    meta?: string;
    detail?: string;
  }[];
};
```

`verdict`, item `tag` and `summarize` share the 80-character badge label. Use `summary` for the preview and wake message (up to 1,200 characters). The separate copyable `badge` shows `text` (120) and copies `copy` (512) or the text by default. Use up to 32 items with a title (240), optional metadata (240) and detail (1,200). With `titleMono: true` and detail, the detail leads and the title appears below as a reference. ren strips markup and clips display text. A populated display replaces the raw JSON view in the card.

## Launch, inspect and recover

1. Remove `validateOnly` to launch. Save the returned `runId` and yield. A terminal message wakes the active launching thread when the run settles. Only the launching thread can stop or resume its run (`UNKNOWN_RUN` for an unknown or unowned ID). Pass optional `agentId` to `workflow_status` or `workflow_history` for read-only inspection of another local thread's run without transferring ownership.
2. Read `workflow_status({ runId })` for progress, calls, errors and the result. Compact status targets less than 8 KiB and may drop calls or display details. For `resultOmitted: true` or missing detail, read `workflow_history({ runId })` and pass each non-null `nextCursor` back as `cursor` until it is `null`. The default `limit` is 10 entries (1–20). By default `call` entries return status, metadata and `result` without worker prompts or options; pass `includePrompts: true` when debugging prompts or schemas.
3. Use `stop_workflow({ runId })` to cancel a running workflow and its active workers. Cancellation does not roll back writes. Before resuming an `interrupted`, `failed` or `stopped` run, compare history and child thread activity with actual Git HEAD, working tree and other side effects in each target workspace. Resolve partial writes and outstanding workers first. If replay would duplicate an action or rely on stale results, start a fresh run with reconciled inputs.
4. Use `run_workflow({ resumeRunId: runId })` to replay the saved script and args in the saved workspace under a new run ID. The execution host can expire remote history, worker sessions and replay 14 days after a run ends. Expired runs and other statuses give `NOT_RESUMABLE`. Changing the workspace, script bytes or serialized args gives `RESUME_MISMATCH`. Replay starts at the top and uses recorded completion order for successful calls. Keep call order, prompts, options and resolved settings deterministic. Only matching successes at the same call index can be cached. A reused session also needs a matching chain of prior cached turns. Uncached calls run again, and a live retained thread is needed to continue a cached session.
