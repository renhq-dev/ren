import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { RenAgentConfig, RenApi } from "@ren/client";
import {
  wakeMessageId,
  WorkflowLaunchSchema,
  type WorkflowLaunch,
  type WorkflowCall,
  type WorkflowRun,
} from "@ren/protocol/ren/workflows";
import { z } from "zod";
import type { PrWatchHost } from "../pr-watch/contribute.js";
import { errorText, sliceSafeHead } from "../utils.js";
import { executeScript, type Request } from "./runtime.js";
import { type LaunchInput, parseScript, source, templates, WorkflowError } from "./scripts.js";
import { WorkflowStore, type Program } from "./store.js";
import { badge, compact, display, finish } from "./view.js";
import {
  bounded,
  createWorkers,
  profile,
  provider,
  resolveWorker,
  workspace,
  type Origin,
  type WorkerHost,
} from "./workers.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const key = (run: WorkflowRun) => ({
  agentId: run.originAgentId,
  namespace: "workflow" as const,
  id: run.id,
});
const now = () => new Date().toISOString();

function nextWorkerTitle(
  label: string | undefined,
  priorTitle: string | undefined,
  cachedLabel: string | undefined,
) {
  return {
    title: label ?? priorTitle ?? cachedLabel ?? "Workflow worker",
    changed: Boolean(priorTitle && label && label !== priorTitle),
  };
}

export function createService(
  host: WorkerHost & PrWatchHost,
  ren: RenApi,
  directory: string,
  admit?: () => void,
) {
  const store = new WorkflowStore(directory);
  const workers = createWorkers();
  const active = new Map<string, { run: WorkflowRun; controller: AbortController }>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  let disposed = false;
  const retries = new Set<ReturnType<typeof setTimeout>>();
  const isDisposed = () => disposed;
  async function wake(run: WorkflowRun, attempt = 0) {
    try {
      if (!(await host.isThreadActive(run.originAgentId)) || disposed) return;
      const summary =
        run.display?.summary ??
        run.errorSummary ??
        `${run.completedCalls}/${run.totalCalls} calls completed`;
      const label = run.title && run.title !== run.name ? `${run.name} (${run.title})` : run.name;
      const message = `Workflow ${label} ${run.status}. ${summary}\nUse workflow_status with runId ${run.id} for the result.`;
      await ren.agents
        .ref(run.originAgentId)
        .send(message, { activeTurnBehavior: "steer", messageId: wakeMessageId(run.id) });
      if (!isDisposed()) store.delivered(run.id);
    } catch (error) {
      if (isDisposed()) return;
      console.error("[ren-workflows] Could not wake thread", error);
      if (attempt < 4) {
        const timer = setTimeout(
          () => {
            retries.delete(timer);
            void wake(run, attempt + 1);
          },
          15000 * 2 ** attempt,
        );
        retries.add(timer);
      }
    }
  }
  for (const run of store.list(undefined, "wake=1")) void wake(run);

  function end(
    run: WorkflowRun,
    status: Exclude<WorkflowRun["status"], "running">,
    error?: string,
  ) {
    const current = active.get(run.id);
    if (!current) return;
    active.delete(run.id);
    current.controller.abort();
    finish(run, status, error);
    store.save(run, run.result !== undefined ? { kind: "result", result: run.result } : undefined);
    host.removeBackgroundWork(key(run));
    notify();
    if (!disposed) void wake(run);
  }

  function stop(id: string, agentId?: string) {
    const run = store.get(id, agentId);
    const current = active.get(id);
    if (current) end(current.run, "stopped");
    return current?.run ?? run;
  }

  function stopFor(agentId: string) {
    for (const { run } of active.values()) if (run.originAgentId === agentId) end(run, "stopped");
  }

  async function validateScript(script: string, target: Origin) {
    const parsed = parseScript(script);
    const checked = new Set<string>();
    for (const { profileId, provider: explicit, workspaceId } of parsed.selections) {
      const name = profileId ? profile(host, profileId).provider : explicit;
      if (workspaceId === null) continue;
      const { cwd } = workspaceId === undefined ? target : await workspace(host, workspaceId);
      const key = JSON.stringify([name, cwd]);
      if (!name || checked.has(key)) continue;
      await provider(host, name, cwd);
      checked.add(key);
    }
    return parsed;
  }

  async function launch(agentId: string, input: z.output<typeof LaunchInput>) {
    const previous = input.resumeRunId ? store.get(input.resumeRunId, agentId) : null;
    if (previous && !["interrupted", "failed", "stopped"].includes(previous.status))
      throw new WorkflowError("NOT_RESUMABLE", previous.status);
    const count = [input.name, input.script, input.scriptPath].filter(Boolean).length;
    if (count > 1 || (!previous && count !== 1))
      throw new Error("Choose one of name, script or scriptPath, or supply resumeRunId");
    const origin = await host.workflowOrigin(agentId);
    const saved = previous ? store.program(previous.id) : null;
    const workspaceId = saved?.workspaceId ?? origin.workspaceId;
    if (saved && input.workspaceId && input.workspaceId !== workspaceId)
      throw new WorkflowError("RESUME_MISMATCH", "Workspace changed");
    const targetId = input.workspaceId ?? workspaceId;
    const resolved = targetId ? await workspace(host, targetId) : null;
    const target = { ...origin, ...resolved };
    const script = count ? await source(input, target.cwd) : saved?.script;
    if (!script) throw new Error("Missing script");
    const program: Program = {
      script,
      hash: hash(script),
      workspaceId: target.workspaceId,
      args: bounded(input.args === undefined ? (saved ? saved.args : {}) : input.args),
    };
    if (
      saved &&
      (program.hash !== saved.hash || JSON.stringify(program.args) !== JSON.stringify(saved.args))
    )
      throw new WorkflowError("RESUME_MISMATCH", "Script or arguments changed");
    const parsed = await validateScript(script, target);
    const { meta } = parsed;
    if (input.validateOnly) return { ...meta, valid: true };
    if (disposed || !(await host.isThreadActive(agentId)))
      throw new Error("Origin thread is inactive");
    const workspaceTitle =
      resolved && resolved.workspaceId !== origin.workspaceId
        ? sliceSafeHead(resolved.name.trim() || basename(resolved.cwd).trim(), 120).trimEnd() ||
          undefined
        : undefined;
    const run: WorkflowRun = {
      ...meta,
      title: input.title ?? previous?.title ?? workspaceTitle,
      phases: meta.phases.map((p) => ({ ...p, status: "pending" })),
      id: randomUUID(),
      originAgentId: agentId,
      status: "running",
      startedAt: now(),
      resumeRunId: previous?.id,
      calls: [],
      cachedCallCount: 0,
      completedCalls: 0,
      totalCalls: 0,
    };
    const replayOrder = (previous?.calls ?? [])
      .filter((call) => call.status === "succeeded" && call.completionIndex !== undefined)
      .sort((a, b) => Number(a.completionIndex) - Number(b.completionIndex))
      .map((call) => call.callIndex);
    let delivered = 0;
    const controller = new AbortController();
    const { signal } = controller;
    admit?.();
    store.create(run, program);
    active.set(run.id, { run, controller });
    host.setBackgroundWork({
      ...key(run),
      kind: "monitor",
      description: run.title ?? run.name,
      startedAt: run.startedAt,
      countsAsRunning: true,
      stop: async () => {
        stop(run.id);
      },
    });
    notify();

    function update() {
      store.save(run);
      notify();
    }

    const sessions = new Map<
      string,
      {
        threadId: string;
        fingerprint: {
          workspaceId: string | undefined;
          config: RenAgentConfig;
          denied: boolean;
        };
        index: number;
        cached: boolean;
        schemaKey: string | undefined;
        title: string;
      }
    >();
    async function agent({ index, prompt, options }: Request) {
      if (typeof prompt !== "string" || !prompt.trim()) throw new Error("Expected a worker prompt");
      const spec = await resolveWorker(host, target, options);
      signal.throwIfAborted();
      const { session } = spec.opts;
      const prior = session ? sessions.get(session) : undefined;
      const fingerprint = {
        workspaceId: spec.target.workspaceId,
        config: spec.config,
        denied: spec.denied,
      };
      if (session && prior && !isDeepStrictEqual(prior.fingerprint, fingerprint))
        throw new WorkflowError("SESSION_MISMATCH", session);
      const cacheKey = hash(
        JSON.stringify([program.hash, prompt, options, fingerprint, prior?.threadId, prior?.index]),
      );
      const cached =
        previous && (!prior || prior.cached)
          ? store.cached(previous.id, index, cacheKey)
          : undefined;
      const childThreadId = prior?.threadId ?? cached?.childThreadId ?? randomUUID();
      const schemaKey = spec.opts.schema
        ? hash(JSON.stringify([spec.submit, spec.opts.schema]))
        : undefined;
      const sameSchema = Boolean(prior && schemaKey && prior.schemaKey === schemaKey);
      const { title, changed: updateTitle } = nextWorkerTitle(
        spec.opts.label,
        prior?.title,
        cached?.label,
      );
      const sessionState = {
        threadId: childThreadId,
        fingerprint,
        index,
        cached: !!cached,
        schemaKey: undefined as string | undefined,
        title,
      };
      if (session) sessions.set(session, sessionState);
      const call: WorkflowCall = {
        id: randomUUID(),
        callIndex: index,
        phase: spec.opts.phase,
        profileId: spec.opts.profileId,
        label: spec.opts.label,
        provider: spec.provider,
        model: spec.model,
        childThreadId,
        startedAt: cached?.startedAt ?? now(),
        status: "running",
      };
      run.calls.push(call);
      run.calls.sort((a, b) => a.callIndex - b.callIndex);
      run.totalCalls = run.calls.length;
      function record(result?: unknown) {
        store.save(run, { ...call, kind: "call", prompt, options, result }, cacheKey);
        notify();
      }
      if (!cached) record();
      try {
        if (prior && !cached && !(await host.isThreadActive(childThreadId)))
          throw new WorkflowError("SESSION_UNAVAILABLE", childThreadId);
        const result = cached
          ? cached.result
          : await workers.run(
              ren,
              childThreadId,
              prompt,
              spec,
              signal,
              !!prior,
              sameSchema,
              updateTitle,
            );
        signal.throwIfAborted();
        if (session && !cached) sessionState.schemaKey = schemaKey;
        if (cached) {
          call.cached = true;
          run.cachedCallCount++;
        }
        call.status = "succeeded";
        call.finishedAt = cached?.finishedAt ?? now();
        run.completedCalls++;
        record(result);
        return result;
      } catch (error) {
        if (!signal.aborted) {
          call.status = "failed";
          call.error = sliceSafeHead(errorText(error), 1024);
          call.finishedAt = now();
          run.completedCalls++;
          record();
          if (session && !prior && !(await host.isThreadActive(childThreadId)))
            sessions.delete(session);
        }
        throw error;
      }
    }

    void executeScript(
      parsed,
      program.args,
      {
        agent,
        replayOrder,
        delivered(index) {
          const call = run.calls.find((c) => c.callIndex === index);
          if (call) {
            call.completionIndex = delivered++;
            store.save(run);
          }
        },
        phase(title) {
          run.phase = z.string().trim().min(1).max(120).parse(title);
          const targetIndex = run.phases.findIndex((phase) => phase.title === run.phase);
          for (const [index, phase] of run.phases.entries()) {
            if (index === targetIndex) phase.status = "running";
            else if (targetIndex >= 0 && index > targetIndex) phase.status = "pending";
            else if (phase.status === "running") phase.status = "succeeded";
          }
          update();
        },
        log(message) {
          store.save(run, { kind: "log", message: sliceSafeHead(message, 4096), at: now() });
        },
        summary(index, value) {
          const call = run.calls.find((c) => c.callIndex === index);
          if (call) {
            call.summaryBadge = badge(value);
            update();
          }
        },
      },
      signal,
    )
      .then((result) => {
        run.result = result;
        run.display = display(result);
        end(run, "succeeded");
      })
      .catch((error) => end(run, "failed", errorText(error)));
    return WorkflowLaunchSchema.parse({ ...run, runId: run.id });
  }

  return {
    activeCount: () => active.size,
    launch,
    stop,
    stopFor,
    workerTools: workers.tools,
    resume: (id: string): Promise<WorkflowLaunch> =>
      launch(store.get(id).originAgentId, { resumeRunId: id }).then((value) =>
        WorkflowLaunchSchema.parse(value),
      ),
    status: (id: string, agentId: string) => compact(store.get(id, agentId)),
    history: (
      input: {
        runId: string;
        cursor?: number | undefined;
        limit?: number | undefined;
        includePrompts?: boolean | undefined;
      },
      agentId?: string,
    ) =>
      store.history(
        store.get(input.runId, agentId),
        input.cursor,
        input.limit,
        input.includePrompts,
      ),
    templates: async (agentId: string) => templates((await host.workflowOrigin(agentId)).cwd),
    list: (agentId?: string) => store.list(agentId),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    delete(agentId: string) {
      stopFor(agentId);
      store.delete(agentId);
      notify();
    },
    dispose() {
      disposed = true;
      for (const timer of retries) clearTimeout(timer);
      listeners.clear();
      for (const { run } of active.values()) end(run, "interrupted", "Daemon shutdown");
      store.close();
    },
  };
}
