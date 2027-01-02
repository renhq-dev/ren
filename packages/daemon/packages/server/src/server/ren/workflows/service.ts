import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { RemoteOrigin, RunFiles } from "@ren/protocol/ren/run-origin";
import type { RenAgentConfig, RenApi } from "@ren/client";
import {
  wakeMessageId,
  WorkflowLaunchSchema,
  type WorkflowLaunch,
  type WorkflowLaunchInputSchema,
  type WorkflowCall,
  type WorkflowRun,
} from "@ren/protocol/ren/workflows";
import { z } from "zod";
import {
  resolveWorkspace,
  resolveProfile,
  resolveProvider,
  RunError,
  type AgentRunHost,
  type RunOwner,
  runOwner,
  runParent,
  type Origin,
} from "../run-host.js";
import { createWakeRetry } from "../wake-retry.js";
import { errorText, sliceSafeHead } from "../utils.js";
import { executeScript, WorkflowScriptError, type Request } from "./runtime.js";
import { parseScript, source, templates } from "./scripts.js";
import {
  WorkflowStore,
  type ArchivedOriginLookup,
  type Program,
  type WorkflowHistoryPruneResult,
  type WorkflowPruneOptions,
} from "./store.js";
import { badge, compact, display, finish, stripDisplay } from "./view.js";
import { bounded, createWorkers, resolveWorker } from "./workers.js";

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
  host: AgentRunHost,
  ren: RenApi,
  directory: string,
  admit?: () => void,
) {
  const store = new WorkflowStore(directory);
  const workers = createWorkers();
  const active = new Map<
    string,
    {
      run: WorkflowRun;
      controller: AbortController;
      resumableSessions: Set<string>;
      archivedWorkers: Set<string>;
    }
  >();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  let disposed = false;
  const isDisposed = () => disposed;
  const retries = createWakeRetry(isDisposed);

  async function archiveThreads(ids: Iterable<string>) {
    const unique = [...new Set(ids)];
    if (!unique.length) return;
    await Promise.allSettled(
      unique.map((id) =>
        ren.agents
          .ref(id)
          .archive()
          .catch(() => undefined),
      ),
    );
  }

  function collectWorkerIds(run: WorkflowRun): string[] {
    const ids = new Set<string>();
    const visited = new Set<string>();
    let currentRun: WorkflowRun = run;
    while (!visited.has(currentRun.id)) {
      visited.add(currentRun.id);
      for (const call of currentRun.calls) {
        if (call.childThreadId) ids.add(call.childThreadId);
      }
      if (!currentRun.resumeRunId) break;
      try {
        currentRun = store.get(currentRun.resumeRunId, runOwner(currentRun));
      } catch {
        break;
      }
    }
    return [...ids];
  }

  function wake(run: WorkflowRun) {
    return retries.send(
      run.id,
      async () => {
        if (disposed) return;
        if (!(await host.isThreadActive(run.originAgentId))) {
          if (!isDisposed()) store.delivered(run.id);
          return;
        }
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
      },
      (error) => console.error("[ren-workflows] Could not wake thread", error),
    );
  }
  for (const run of store.list(undefined, "wake=1")) void wake(run);

  function end(
    run: WorkflowRun,
    status: Exclude<WorkflowRun["status"], "running">,
    options?: {
      error?: string;
      parallelErrors?: readonly string[];
      historyResult?: unknown;
    },
  ) {
    const current = active.get(run.id);
    if (!current) return;
    active.delete(run.id);
    current.controller.abort();
    finish(run, status, options?.error, options?.parallelErrors);
    store.save(
      run,
      options?.historyResult !== undefined
        ? { kind: "result", result: options.historyResult }
        : undefined,
    );
    if (!run.originServerId) host.removeBackgroundWork(key(run));
    notify();
    if (!disposed) {
      const protectedWorkers = new Set<string>();
      for (const other of active.values()) {
        for (const id of collectWorkerIds(other.run)) protectedWorkers.add(id);
      }
      const toArchive = collectWorkerIds(run).filter(
        (id) =>
          !current.archivedWorkers.has(id) &&
          !protectedWorkers.has(id) &&
          (status === "succeeded" || !current.resumableSessions.has(id)),
      );
      for (const id of toArchive) current.archivedWorkers.add(id);
      if (toArchive.length) void archiveThreads(toArchive);
      if (!run.originServerId) void wake(run);
    }
  }

  function stop(id: string, agentId?: RunOwner) {
    const run = store.get(id, agentId);
    const current = active.get(run.id);
    if (current) end(current.run, "stopped");
    return current?.run ?? run;
  }

  function stopFor(agentId: string) {
    for (const { run } of active.values())
      if (!run.originServerId && run.originAgentId === agentId) end(run, "stopped");
  }

  async function archiveFor(agentId: string) {
    stopFor(agentId);
    const ids = new Set<string>();
    for (const run of store.list(agentId)) {
      for (const call of run.calls) {
        if (call.childThreadId) ids.add(call.childThreadId);
      }
    }
    await archiveThreads(ids);
  }

  async function validateScript(script: string, target: Origin) {
    const parsed = parseScript(script);
    const checked = new Set<string>();
    for (const { profileId, provider: explicit, workspaceId } of parsed.selections) {
      const name = profileId ? resolveProfile(host, profileId).provider : explicit;
      if (workspaceId === null) continue;
      const { cwd } =
        workspaceId === undefined ? target : await resolveWorkspace(host, workspaceId);
      const key = JSON.stringify([name, cwd]);
      if (!name || checked.has(key)) continue;
      await resolveProvider(host, name, cwd);
      checked.add(key);
    }
    return parsed;
  }

  async function prepare(
    owner: string | RemoteOrigin,
    input: z.output<typeof WorkflowLaunchInputSchema>,
    files?: RunFiles,
  ) {
    const previous = input.resumeRunId ? store.get(input.resumeRunId, owner) : null;
    if (previous && !["interrupted", "failed", "stopped"].includes(previous.status))
      throw new RunError("NOT_RESUMABLE", previous.status);
    const count = [input.name, input.script, input.scriptPath].filter(Boolean).length;
    if (count > 1 || (!previous && count !== 1))
      throw new Error("Choose one of name, script or scriptPath, or supply resumeRunId");
    const local = typeof owner === "string" ? await host.runOrigin(owner) : undefined;
    const saved = previous ? store.program(previous.id) : null;
    const workspaceId = saved?.workspaceId ?? local?.workspaceId;
    if (saved && input.workspaceId && input.workspaceId !== workspaceId)
      throw new RunError("RESUME_MISMATCH", "Workspace changed");
    const targetId = input.workspaceId ?? workspaceId;
    const resolved = targetId ? await resolveWorkspace(host, targetId) : null;
    const target = local
      ? { ...local, ...resolved }
      : resolved && typeof owner !== "string"
        ? { ...resolved, config: owner.config, denyTools: owner.denyTools }
        : null;
    if (!target) throw new Error("Remote launch requires workspaceId");
    if (previous && files?.length)
      throw new RunError("RESUME_MISMATCH", "Cannot replace saved files");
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
      throw new RunError("RESUME_MISMATCH", "Script or arguments changed");
    const parsed = await validateScript(script, target);
    const workspaceTitle =
      resolved && resolved.workspaceId !== local?.workspaceId
        ? sliceSafeHead(resolved.name.trim() || basename(resolved.cwd).trim(), 120).trimEnd() ||
          undefined
        : undefined;
    return { parsed, program, target, previous, workspaceTitle };
  }

  async function launch(
    owner: string | RemoteOrigin,
    input: z.output<typeof WorkflowLaunchInputSchema>,
    files?: RunFiles,
  ) {
    const agentId = typeof owner === "string" ? owner : owner.originAgentId;
    const { parsed, program, target, previous, workspaceTitle } = await prepare(
      owner,
      input,
      files,
    );
    const references = files ?? previous?.files;
    const { meta } = parsed;
    if (input.validateOnly) return { ...meta, valid: true as const };
    if (disposed || (typeof owner === "string" && !(await host.isThreadActive(agentId))))
      throw new Error("Origin thread is inactive");
    const run: WorkflowRun = {
      ...meta,
      title: input.title ?? previous?.title ?? workspaceTitle,
      phases: meta.phases.map((p) => ({ ...p, status: "pending" })),
      id: randomUUID(),
      originAgentId: agentId,
      ...(typeof owner === "string" ? {} : { originServerId: owner.originServerId }),
      ...(references ? { files: references } : {}),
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
    const resumableSessions = new Set<string>();
    const archivedWorkers = new Set<string>();
    admit?.();
    store.create(run, program);
    active.set(run.id, { run, controller, resumableSessions, archivedWorkers });
    if (!run.originServerId)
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
    function finishCallSuccess(
      call: WorkflowCall,
      childThreadId: string,
      session: string | undefined,
      cached: ReturnType<WorkflowStore["cached"]>,
      sessionState: { schemaKey: string | undefined },
      schemaKey: string | undefined,
      record: (result?: unknown) => void,
      result: unknown,
    ) {
      if (session) {
        if (!cached) sessionState.schemaKey = schemaKey;
        resumableSessions.add(childThreadId);
      }
      if (cached) {
        call.cached = true;
        run.cachedCallCount++;
      }
      call.status = "succeeded";
      call.finishedAt = cached?.finishedAt ?? now();
      run.completedCalls++;
      record(result);
      if (!session && !cached && !disposed) {
        archivedWorkers.add(childThreadId);
        void archiveThreads([childThreadId]);
      }
    }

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
        throw new RunError("SESSION_MISMATCH", session);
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
          throw new RunError("SESSION_UNAVAILABLE", childThreadId);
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
              runParent(owner),
            );
        signal.throwIfAborted();
        finishCallSuccess(
          call,
          childThreadId,
          session,
          cached,
          sessionState,
          schemaKey,
          record,
          result,
        );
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
      run.files ? { ...parsed, meta: { ...parsed.meta, files: run.files } } : parsed,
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
        run.display = display(result);
        run.result = run.display ? stripDisplay(result) : result;
        end(run, "succeeded", { historyResult: result });
      })
      .catch((error: unknown) =>
        end(
          run,
          "failed",
          error instanceof WorkflowScriptError
            ? { error: error.rawMessage, parallelErrors: error.parallelErrors }
            : { error: errorText(error) },
        ),
      );
    return WorkflowLaunchSchema.parse({ ...run, runId: run.id });
  }

  return {
    activeCount: () => active.size,
    launch,
    stop,
    stopFor,
    archiveFor,
    workerTools: workers.tools,
    resume: (
      id: string,
      remote?: { origin: RemoteOrigin; workspaceId?: string | undefined },
    ): Promise<WorkflowLaunch> => {
      const run = store.get(id, remote?.origin);
      if (!remote && run.originServerId)
        throw new RunError(
          "REMOTE_ORIGIN_REQUIRED",
          "Resume this workflow from its originating thread on " + run.originServerId,
        );
      return launch(remote?.origin ?? run.originAgentId, {
        resumeRunId: run.id,
        workspaceId: remote?.workspaceId,
      }).then((value) => WorkflowLaunchSchema.parse(value));
    },
    status: (id: string, agentId: RunOwner) => compact(store.get(id, agentId)),
    history: (
      input: {
        runId: string;
        cursor?: number | undefined;
        limit?: number | undefined;
        includePrompts?: boolean | undefined;
      },
      agentId?: RunOwner,
    ) =>
      store.history(
        store.get(input.runId, agentId),
        input.cursor,
        input.limit,
        input.includePrompts,
      ),
    templates: async (agentId: string) => templates((await host.runOrigin(agentId)).cwd),
    list: (agentId?: string, serverId?: string) => store.list(agentId, undefined, serverId),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    fileReferences: store.fileReferences.bind(store),
    pruneHistory(
      findArchivedOrigins: ArchivedOriginLookup,
      options?: WorkflowPruneOptions,
    ): WorkflowHistoryPruneResult | null {
      if (disposed) return null;
      return store.pruneHistory(findArchivedOrigins, options, (ids) => void archiveThreads(ids));
    },
    delete(agentId: string) {
      stopFor(agentId);
      const ids = new Set<string>();
      for (const run of store.list(agentId)) {
        for (const call of run.calls) {
          if (call.childThreadId) ids.add(call.childThreadId);
        }
      }
      store.delete(agentId);
      notify();
      if (!disposed) void archiveThreads(ids);
    },
    dispose() {
      disposed = true;
      retries.dispose();
      listeners.clear();
      for (const { run } of active.values()) end(run, "interrupted", { error: "Daemon shutdown" });
      store.close();
    },
  };
}
