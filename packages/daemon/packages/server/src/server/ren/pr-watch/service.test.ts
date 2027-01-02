import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GhError, type GhRunner } from "./gh.js";
import { createWatchService, type WatchService, type WatchServiceDeps } from "./service.js";
import { loadState, saveState, WAKES_KEEP } from "./store.js";
import { check, comment, run as workflowRun, snapshot } from "./testkit.js";
import type { PrSnapshot, WatchStateFile, WorkflowRun } from "./types.js";

const URL = "https://github.com/acme/app/pull/7";

function toPayload(snap: PrSnapshot) {
  return {
    data: {
      repository: {
        pullRequest: {
          number: snap.number,
          title: snap.title,
          url: snap.url,
          state: snap.state.toUpperCase(),
          isDraft: snap.isDraft,
          mergeable: snap.mergeable,
          mergeStateStatus: snap.mergeStateStatus,
          reviewDecision: snap.reviewDecision,
          headRefOid: snap.headSha,
          baseRefName: snap.baseRef,
          author: { login: snap.author },
          mergeCommit: snap.mergeCommitSha ? { oid: snap.mergeCommitSha } : null,
          commits: {
            nodes: [
              {
                commit: {
                  statusCheckRollup: {
                    contexts: {
                      nodes: snap.checks.map((entry) => ({
                        __typename: "CheckRun",
                        databaseId: entry.key.replace(/\W/g, ""),
                        name: entry.name,
                        status: entry.state === "pending" ? "IN_PROGRESS" : "COMPLETED",
                        conclusion: entry.state === "pending" ? null : entry.state.toUpperCase(),
                        detailsUrl: entry.url,
                        title: entry.description,
                      })),
                    },
                  },
                },
              },
            ],
          },
          reviews: { nodes: [] },
          comments: {
            nodes: snap.activity.map((entry) => ({
              databaseId: entry.id.replace("comment:", ""),
              author: { login: entry.author },
              body: entry.body,
              url: entry.url,
            })),
          },
          reviewThreads: { nodes: [] },
        },
      },
    },
  };
}

interface Fake {
  snap: PrSnapshot | Error;
  byNumber: Record<number, PrSnapshot>;
  gate: Promise<void> | null;
  runsError: Error | null;
  fetches: number[];
  runs: WorkflowRun[];
  commits: Record<string, unknown>;
  sends: { agentId: string; text: string; messageId: string }[];
  failSends: number;
  sendGate: Promise<void> | null;
  runner: GhRunner;
}

function fake(): Fake {
  const state: Fake = {
    snap: snapshot(),
    byNumber: {},
    gate: null,
    runsError: null,
    fetches: [],
    runs: [],
    commits: {},
    sends: [],
    failSends: 0,
    sendGate: null,
    runner: async (args) => {
      if (args[0] === "auth") return "";
      if (args[0] === "run") {
        if (state.runsError) throw state.runsError;
        return JSON.stringify(
          state.runs.map((entry) => ({ ...entry, databaseId: entry.id, workflowName: entry.name })),
        );
      }
      const expr = args.find((arg) => arg.startsWith("expr="))?.slice(5);
      if (expr !== undefined)
        return JSON.stringify({ data: { repository: { object: state.commits[expr] ?? null } } });
      const number = Number(args.find((arg) => arg.startsWith("number="))?.slice(7));
      state.fetches.push(number);
      const snap = state.byNumber[number] ?? state.snap;
      const gate = state.gate;
      state.gate = null;
      if (gate) await gate;
      if (snap instanceof Error) throw snap;
      return JSON.stringify(toPayload(snap));
    },
  };
  return state;
}

describe("watch service", () => {
  let stored: WatchStateFile | null = null;
  let services: WatchService[] = [];
  let gh: Fake;

  const make = (extra: Partial<WatchServiceDeps> = {}) => {
    const service = createWatchService({
      storage: {
        load: async () => (stored ? structuredClone(stored) : { version: 1, watches: [] }),
        save: async (state) => {
          stored = structuredClone(state);
        },
      },
      run: gh.runner,
      log: () => undefined,
      send: async (agentId, text, messageId) => {
        if (gh.sendGate) await gh.sendGate;
        if (gh.failSends > 0) {
          gh.failSends -= 1;
          throw new Error("offline");
        }
        gh.sends.push({ agentId, text, messageId });
      },
      ...extra,
    });
    services.push(service);
    return service;
  };

  const start = async (extra: Partial<WatchServiceDeps> = {}) => {
    const service = make(extra);
    await service.start();
    return service;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stored = null;
    gh = fake();
    services = [];
  });

  afterEach(async () => {
    for (const service of services) await service.dispose();
    vi.useRealTimers();
  });

  it("baselines on create and returns the current status without waking", async () => {
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    expect(watch.status).toBe("active");
    expect(watch.statuses[0]).toMatchObject({ number: 7, checks: { total: 2, pending: 2 } });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(gh.sends).toEqual([]);
  });

  it("batches events from polls within the window into one wake with a pr-watch message ID", async () => {
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed", "review_or_comment"],
    });
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(4_000);
    gh.snap = snapshot({
      checks: [check("lint", "failure"), check("test", "pending")],
      activity: [comment("comment:5", "octo")],
    });
    await service.pollNow(URL);
    expect(gh.sends).toEqual([]);
    await vi.advanceTimersByTimeAsync(6_100);
    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]).toMatchObject({ agentId: "t1", messageId: `pr-watch:${watch.id}:1` });
    expect(gh.sends[0]?.text).toContain("check lint failed");
    expect(gh.sends[0]?.text).toContain("comment from octo");
    expect(service.snapshot("t1").watches[0]?.wakes[0]?.events.map((event) => event.kind)).toEqual([
      "check_failed",
      "review_or_comment",
    ]);
  });

  it("polls about every 30s while checks run and wakes from the scheduled poll", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await vi.advanceTimersByTimeAsync(30_000 + 10_000 + 100);
    expect(gh.sends).toHaveLength(1);
  });

  it("resumes after a restart without duplicate wakes", async () => {
    const first = await start();
    const watch = await first.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await first.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends).toHaveLength(1);
    await first.dispose();

    const second = await start();
    await second.pollNow(URL);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(gh.sends).toHaveLength(1);
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "failure")] });
    await second.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends.map((send) => send.messageId)).toEqual([
      `pr-watch:${watch.id}:1`,
      `pr-watch:${watch.id}:2`,
    ]);
  });

  it("keeps a pending batch across a restart and sends it once", async () => {
    const first = await start();
    const watch = await first.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await first.pollNow(URL);
    await first.dispose();
    expect(gh.sends).toEqual([]);
    await start();
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends.map((send) => send.messageId)).toEqual([`pr-watch:${watch.id}:1`]);
  });

  it("resends an unsent wake with the same message ID after a restart", async () => {
    gh.failSends = 10;
    const first = await start();
    const watch = await first.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await first.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    await first.dispose();
    gh.failSends = 0;
    await start();
    await vi.advanceTimersByTimeAsync(100);
    expect(gh.sends.map((send) => send.messageId)).toEqual([`pr-watch:${watch.id}:1`]);
  });

  it("ends on merge with a final wake naming the reason", async () => {
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["merged_or_closed"],
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10);
    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]?.text).toContain("This watch has ended (merged).");
    expect(service.snapshot().watches.find((entry) => entry.id === watch.id)).toMatchObject({
      status: "ended",
      endReason: "merged",
    });
    gh.snap = snapshot({
      state: "merged",
      mergeCommitSha: "merge123",
      activity: [comment("comment:8", "octo")],
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(gh.sends).toHaveLength(1);
  });

  it("ends as closed when the PR closes", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["merged_or_closed"],
    });
    gh.snap = snapshot({ state: "closed" });
    await service.pollNow(URL);
    expect(service.snapshot().watches[0]).toMatchObject({ status: "ended", endReason: "closed" });
    expect(gh.sends[0]?.text).toContain("closed without merging");
  });

  it("follows a merge to its workflow and ends when the workflow finishes", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["merged_or_closed", "workflow_finished"],
      workflow: "deploy",
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.runs = [workflowRun(5, { status: "in_progress", conclusion: null })];
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends).toHaveLength(1);
    expect(service.snapshot().watches[0]?.status).toBe("active");
    gh.runs = [workflowRun(5, { conclusion: "failure" })];
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(100);
    expect(gh.sends).toHaveLength(2);
    expect(gh.sends[1]?.text).toContain("workflow deploy finished with failure");
    expect(service.snapshot().watches[0]).toMatchObject({
      status: "ended",
      endReason: "workflow_finished",
    });
  });

  it("restores combined triggers and checks the workflow before falling back to base targets", async () => {
    const first = await start();
    await first.create({
      agentId: "t1",
      prs: [URL],
      workflow: "deploy",
      wakeOn: ["after_merge", "workflow_finished"],
    });
    await first.dispose();
    const service = await start();
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.runs = [
      workflowRun(4),
      workflowRun(7, { status: "in_progress", conclusion: null }),
      workflowRun(9, { headSha: "other" }),
    ];
    gh.commits.merge123 = {
      oid: "merge123",
      statusCheckRollup: null,
      deployments: { nodes: [] },
      parents: { nodes: [] },
    };
    await service.pollNow(URL);
    expect(service.snapshot().watches[0]).toMatchObject({
      status: "ended",
      endReason: "merged",
      statuses: [{ workflowRun: { status: "in_progress" } }],
    });
    expect(gh.sends).toEqual([]);
  });

  it("ends with an error wake when GitHub can't find the PR anymore", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.snap = new GhError("not_found", "Could not resolve to a PullRequest.");
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10);
    expect(service.snapshot().watches[0]).toMatchObject({
      status: "ended",
      endReason: "error",
      endDetail: "Could not resolve to a PullRequest.",
    });
    expect(gh.sends[0]?.text).toContain("This watch has ended (error).");
  });

  it("backs off on transient errors and rate limits without ending", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.snap = new GhError("rate_limit", "API rate limit exceeded");
    await service.pollNow(URL);
    expect(service.snapshot().watches[0]).toMatchObject({ status: "active" });
    expect(service.snapshot().watches[0]?.statuses[0]?.error).toBe("API rate limit exceeded");
    gh.snap = snapshot({ checks: [check("lint", "failure")] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gh.sends).toEqual([]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends).toHaveLength(1);
    expect(service.snapshot().watches[0]?.statuses[0]?.error).toBeNull();
  });

  it("refuses to create a watch when the first fetch fails, without waking", async () => {
    const service = await start();
    gh.snap = new GhError(
      "auth",
      "The GitHub CLI isn't signed in on this host. Run gh auth login.",
    );
    await expect(
      service.create({ agentId: "t1", prs: [URL], wakeOn: ["check_failed"] }),
    ).rejects.toThrow("gh auth login");
    expect(service.snapshot().watches).toEqual([]);
    expect(gh.sends).toEqual([]);
  });

  it("stops without waking, archives with the thread, and replaces a watch on the same PR", async () => {
    const service = await start();
    const first = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    const second = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["checks_finished"],
    });
    const other = await service.create({
      agentId: "t2",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    const view = (id: string) => service.snapshot().watches.find((watch) => watch.id === id);
    expect(view(first.id)).toMatchObject({ status: "ended", endReason: "replaced" });
    expect(view(second.id)).toMatchObject({ status: "active" });
    await service.stop(second.id);
    expect(view(second.id)).toMatchObject({ status: "ended", endReason: "stopped" });
    await service.stopForAgent("t2", "archived");
    expect(view(other.id)).toMatchObject({ status: "ended", endReason: "archived" });
    gh.snap = snapshot({ checks: [check("lint", "failure")] });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(gh.sends).toEqual([]);
  });

  it("forgets a deleted thread's watches and stops polling for them", async () => {
    const service = await start();
    for (const agentId of ["t1", "t2"]) {
      await service.create({ agentId, prs: [URL], wakeOn: ["check_failed"] });
    }
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await service.pollNow(URL);
    await service.deleteForAgent("t1");
    expect(stored?.watches.map((watch) => watch.agentId)).toEqual(["t2"]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(gh.sends.map((send) => send.agentId)).toEqual(["t2"]);

    await service.deleteForAgent("t2");
    expect(stored?.watches).toEqual([]);
    const fetches = gh.fetches.length;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(gh.fetches).toHaveLength(fetches);
  });

  it.each(["aborted", "inactive"] as const)(
    "leaves no watch, and keeps the earlier one, when the thread is %s during the first fetch",
    async (mode) => {
      let active = true;
      const service = await start({ isThreadActive: async () => active });
      const input = {
        agentId: "t1",
        prs: [URL],
        wakeOn: ["check_failed" as const],
      };
      const earlier = await service.create(input);
      const gate = Promise.withResolvers<void>();
      gh.gate = gate.promise;
      const abort = new AbortController();
      const creating = service.create(input, abort.signal);
      void creating.catch(() => undefined);
      if (mode === "aborted") abort.abort();
      else active = false;
      gate.resolve();
      await expect(creating).rejects.toThrow(
        mode === "aborted" ? /aborted/ : /archived or deleted/,
      );
      expect(service.snapshot().watches.map(({ id, status }) => [id, status])).toEqual([
        [earlier.id, "active"],
      ]);
      expect(stored?.watches.map(({ id }) => id)).toEqual([earlier.id]);
    },
  );

  it.each(["abort", "delete"] as const)(
    "leaves no watch or poller on %s while it learns what runs after merge",
    async (mode) => {
      const gate = Promise.withResolvers<void>();
      const learning = Promise.withResolvers<void>();
      let threadActive = true;
      const service = await start({
        isThreadActive: async () => threadActive,
        run: async (args, options) => {
          if (args.some((arg) => arg.startsWith("expr="))) {
            learning.resolve();
            await gate.promise;
          }
          return gh.runner(args, options);
        },
      });
      const abort = new AbortController();
      const creating = service
        .create({ agentId: "t1", prs: [URL], wakeOn: ["after_merge"] }, abort.signal)
        .catch((error: unknown) => error);
      await learning.promise;
      if (mode === "abort") abort.abort();
      else threadActive = false;
      gate.resolve();
      const result = await creating;
      const archivedMessage = expect.stringContaining("archived or deleted");
      const expected = mode === "abort" ? { name: "AbortError" } : { message: archivedMessage };
      expect(result).toMatchObject(expected);
      expect(service.snapshot().watches).toEqual([]);
      expect(stored?.watches ?? []).toEqual([]);
      const fetches = gh.fetches.length;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(gh.fetches).toHaveLength(fetches);
    },
  );

  it("drops pending events when stopped", async () => {
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await service.pollNow(URL);
    await service.stop(watch.id);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(gh.sends).toEqual([]);
  });

  it("ends at once when the PR is already merged at start", async () => {
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "m" });
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
      ignore: ["code-review-bot"],
    });
    expect(watch).toMatchObject({ status: "ended", endReason: "merged" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(gh.sends).toEqual([]);
  });

  it("stops one PR of a watch silently and keeps watching the others", async () => {
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[8] = snapshot({ url: other, number: 8 });
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL, other],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await service.pollNow(URL);
    const view = await service.stop(watch.id, "stopped", "https://github.com/Acme/App/pull/7");
    expect(view).toMatchObject({ status: "active", prs: [other] });
    expect(view?.statuses.map((status) => status.number)).toEqual([8]);
    gh.byNumber[8] = snapshot({ url: other, number: 8, checks: [check("lint", "failure")] });
    await service.pollNow(other);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends).toHaveLength(1);
    expect(
      service.snapshot().watches[0]?.wakes[0]?.events.map((event) => [event.number, event.kind]),
    ).toEqual([[8, "check_failed"]]);
    const fetches = gh.fetches.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(gh.fetches.slice(fetches).every((number) => number === 8)).toBe(true);
    expect(await service.stop(watch.id, "stopped", other)).toMatchObject({
      status: "ended",
      endReason: "stopped",
    });
    expect(
      await service.stop(watch.id, "stopped", "https://github.com/acme/app/pull/99"),
    ).toMatchObject({ status: "ended" });
    expect(gh.sends).toHaveLength(1);
  });

  it("still sends a close wake when the last open PR is stopped inside the batch window", async () => {
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[8] = snapshot({ url: other, number: 8 });
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL, other],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ state: "closed" });
    await service.pollNow(URL);
    expect(gh.sends).toEqual([]);
    expect(await service.stop(watch.id, "stopped", other)).toMatchObject({
      status: "ended",
      endReason: "closed",
    });
    expect(gh.sends).toHaveLength(1);
    expect(
      service.snapshot().watches[0]?.wakes[0]?.events.map((event) => [event.number, event.kind]),
    ).toEqual([[7, "merged_or_closed"]]);
  });

  it("marks which PRs it still watches, so a merged PR in a multi-PR watch reads as done", async () => {
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[8] = snapshot({ url: other, number: 8 });
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL, other],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "m" });
    await service.pollNow(URL);
    expect(
      service.snapshot().watches[0]?.statuses.map((status) => [status.number, status.watching]),
    ).toEqual([
      [7, false],
      [8, true],
    ]);
  });

  it("waits for what ran on the base branch after a merge, then wakes once and ends", async () => {
    const target = (name: string, status: string, conclusion: string | null) => ({
      __typename: "CheckRun",
      name,
      status,
      conclusion,
      detailsUrl: `https://gh.test/${name}`,
      checkSuite: { workflowRun: { url: `https://gh.test/runs/${name}`, workflow: { name } } },
    });
    const commit = (oid: string, contexts: unknown[], parent: unknown = null) => ({
      oid,
      statusCheckRollup: { contexts: { nodes: contexts } },
      deployments: { nodes: [] },
      parents: { nodes: parent ? [parent] : [] },
    });
    gh.commits.main = commit("base1", [target("deploy", "COMPLETED", "SUCCESS")]);
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["after_merge"],
    });
    expect(watch.statuses[0]?.afterMerge).toEqual(["deploy"]);
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.commits.merge123 = commit(
      "merge123",
      [target("deploy", "IN_PROGRESS", null)],
      commit("base2", [target("deploy", "COMPLETED", "SUCCESS")]),
    );
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends).toEqual([]);
    expect(service.snapshot().watches[0]).toMatchObject({
      status: "active",
      statuses: [{ state: "merged", watching: true }],
    });
    gh.commits.merge123 = commit(
      "merge123",
      [target("deploy", "COMPLETED", "SUCCESS")],
      commit("base2", [target("deploy", "COMPLETED", "SUCCESS")]),
    );
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(100);
    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]?.text).toContain("deploy finished");
    expect(service.snapshot().watches[0]).toMatchObject({
      status: "ended",
      endReason: "after_merge",
    });
    expect(service.snapshot().watches[0]?.wakes[0]?.events[0]).toMatchObject({
      kind: "after_merge",
      target: "deploy",
      title: "Fix queue edit",
    });
  });

  it("ends quietly on merge when nothing ran on the base branch", async () => {
    gh.commits.main = {
      oid: "base1",
      statusCheckRollup: null,
      deployments: { nodes: [] },
      parents: { nodes: [] },
    };
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["after_merge"],
    });
    expect(watch.statuses[0]?.afterMerge).toEqual([]);
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.commits.merge123 = {
      oid: "merge123",
      statusCheckRollup: null,
      deployments: { nodes: [] },
      parents: { nodes: [{ oid: "base1" }] },
    };
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(100);
    expect(service.snapshot().watches[0]).toMatchObject({ status: "ended", endReason: "merged" });
    expect(gh.sends).toEqual([]);
  });

  it("delivers a final wake that failed to send before a restart", async () => {
    gh.failSends = 10;
    const first = await start();
    const watch = await first.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["merged_or_closed"],
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    await first.pollNow(URL);
    await vi.advanceTimersByTimeAsync(100);
    expect(first.snapshot().watches[0]).toMatchObject({ status: "ended", endReason: "merged" });
    await first.dispose();
    gh.failSends = 0;
    await start();
    await vi.advanceTimersByTimeAsync(100);
    expect(gh.sends.map((send) => send.messageId)).toEqual([`pr-watch:${watch.id}:1`]);
  });

  it("backs off four times for an undeliverable final wake and keeps its message ID", async () => {
    const send = vi.fn(async () => {
      throw new Error("offline");
    });
    const service = await start({ send });
    const watch = await service.create({ agentId: "t1", prs: [URL], wakeOn: ["merged_or_closed"] });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    for (const [index, delay] of [15_000, 30_000, 60_000, 120_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(send).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(send).toHaveBeenLastCalledWith("t1", expect.any(String), `pr-watch:${watch.id}:1`);
    }
    await vi.advanceTimersByTimeAsync(600_000);
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("never retries a wake after the watch is stopped", async () => {
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.failSends = 1;
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    await service.stop(watch.id);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(gh.sends).toEqual([]);
  });

  it("never applies a poll that started before a replacement watch to the replacement", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    let release = () => undefined as void;
    gh.gate = new Promise<void>((resolve) => (release = resolve));
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    const stale = service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    gh.snap = snapshot({
      headSha: "bbbbbbb2222",
      checks: [check("lint", "pending", 2), check("test", "pending", 2)],
    });
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    release();
    await stale;
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends).toEqual([]);
  });

  it("finishes a workflow named differently from the file the watch names", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["workflow_finished"],
      workflow: "deploy.yml",
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.runs = [workflowRun(5, { name: "Deploy" })];
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(100);
    expect(service.snapshot().watches[0]).toMatchObject({
      status: "ended",
      endReason: "workflow_finished",
    });
    expect(gh.sends[0]?.text).toContain("workflow Deploy finished with success");
  });

  it("ends with an error when the workflow's runs stay unreadable for 30 minutes after the merge", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["workflow_finished"],
      workflow: "deploy",
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.runsError = new GhError("auth", "HTTP 403");
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(service.snapshot().watches[0]?.status).toBe("active");
    await vi.advanceTimersByTimeAsync(12 * 60_000);
    expect(service.snapshot().watches[0]).toMatchObject({ status: "ended", endReason: "error" });
    expect(gh.sends[0]?.text).toContain("HTTP 403");
  });

  it("stops polling a merged PR while the rest of a multi-PR watch goes on", async () => {
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[8] = snapshot({ url: other, number: 8 });
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL, other],
      wakeOn: ["merged_or_closed"],
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    await service.pollNow(URL);
    gh.fetches = [];
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(gh.fetches.length).toBeGreaterThan(0);
    expect(gh.fetches.every((number) => number === 8)).toBe(true);
    expect(service.snapshot().watches[0]?.status).toBe("active");
  });

  it("ends the rest of a multi-PR watch when an edit takes its last open PR", async () => {
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[8] = snapshot({ url: other, number: 8, checks: [check("lint", "pending")] });
    const service = await start();
    const first = await service.create({
      agentId: "t1",
      prs: [URL, other],
      wakeOn: ["check_failed", "merged_or_closed"],
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    gh.sends = [];
    gh.byNumber[8] = snapshot({ url: other, number: 8, checks: [check("lint", "failure")] });
    await service.pollNow(other);
    await service.create({
      agentId: "t1",
      prs: [other],
      wakeOn: ["checks_finished"],
    });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(service.snapshot().watches.find((watch) => watch.id === first.id)).toMatchObject({
      status: "ended",
      endReason: "replaced",
    });
    expect(gh.sends).toEqual([]);
  });

  it("never delivers a wake still retrying when the watch is replaced", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.failSends = 1;
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["checks_finished"],
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(gh.sends).toEqual([]);
  });

  it("drops an ended watch's unsent final wake when the thread is archived, even across a restart", async () => {
    gh.failSends = 10;
    const first = await start();
    await first.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["merged_or_closed"],
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    await first.pollNow(URL);
    await vi.advanceTimersByTimeAsync(100);
    await first.stopForAgent("t1", "archived");
    await first.dispose();
    gh.failSends = 0;
    await start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(gh.sends).toEqual([]);
  });

  it("keeps waiting on a workflow through transient lookup failures past the grace period", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["workflow_finished"],
      workflow: "deploy",
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.runs = [workflowRun(5, { status: "in_progress", conclusion: null })];
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(32 * 60_000);
    gh.runsError = new GhError("transient", "timeout");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.snapshot().watches[0]?.status).toBe("active");
    gh.runsError = null;
    gh.runs = [workflowRun(5)];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.snapshot().watches[0]).toMatchObject({
      status: "ended",
      endReason: "workflow_finished",
    });
  });

  it("never lets a stale poll's failure end the watch that replaced it", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    let release = () => undefined as void;
    gh.gate = new Promise<void>((resolve) => (release = resolve));
    gh.snap = new GhError("not_found", "Could not resolve to a PullRequest.");
    const stale = service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    gh.snap = snapshot();
    const next = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    release();
    await stale;
    await vi.advanceTimersByTimeAsync(10_100);
    expect(service.snapshot().watches.find((watch) => watch.id === next.id)?.status).toBe("active");
    expect(gh.sends).toEqual([]);
  });

  it("never wakes the original multi-PR watch with a workflow result for a PR moved out mid-lookup", async () => {
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[8] = snapshot({ url: other, number: 8 });
    let releaseRuns: () => void = () => undefined;
    const runsGate = new Promise<void>((resolve) => (releaseRuns = resolve));
    const runner = gh.runner;
    gh.runner = async (args, options) => {
      if (args[0] === "run") await runsGate;
      return runner(args, options);
    };
    const service = await start();
    const original = await service.create({
      agentId: "t1",
      prs: [URL, other],
      wakeOn: ["workflow_finished"],
      workflow: "deploy",
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.runs = [workflowRun(5)];
    const polling = service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    gh.snap = snapshot();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    releaseRuns();
    await polling;
    await vi.advanceTimersByTimeAsync(10_100);
    expect(service.snapshot().watches.find((watch) => watch.id === original.id)).toMatchObject({
      status: "active",
      prs: [other],
    });
    expect(gh.sends).toEqual([]);
  });

  it("keeps polling a replacement that inherited a poll whose PR lookup failed", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    await service.create({
      agentId: "t2",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    let release = () => undefined as void;
    gh.gate = new Promise<void>((resolve) => (release = resolve));
    gh.snap = new GhError("not_found", "Could not resolve to a PullRequest.");
    const stale = service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    gh.snap = snapshot();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    release();
    await stale;
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await vi.advanceTimersByTimeAsync(60_000 + 10_100);
    expect(gh.sends.filter((send) => send.agentId === "t1")).toHaveLength(1);
  });

  it("still delivers a merge wake that was batching when an edit took the watch's last open PR", async () => {
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[8] = snapshot({ url: other, number: 8 });
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL, other],
      wakeOn: ["merged_or_closed"],
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    await service.pollNow(URL);
    await service.create({
      agentId: "t1",
      prs: [other],
      wakeOn: ["merged_or_closed"],
    });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]?.text).toContain("merged");
  });

  it("never retries a final wake whose send was in flight when the thread was archived", async () => {
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["merged_or_closed"],
    });
    let release = () => undefined as void;
    gh.sendGate = new Promise<void>((resolve) => (release = resolve));
    gh.failSends = 1;
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    await service.stopForAgent("t1", "archived");
    gh.sendGate = null;
    release();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(gh.sends).toEqual([]);
  });

  it("pushes snapshots to subscribers", async () => {
    const service = await start();
    const seen: number[] = [];
    service.subscribe((snap) => seen.push(snap.watches.length));
    await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(seen.at(-1)).toBe(1);
  });

  it("drops or filters unsent wakes for a PR removed by stop or partial replacement", async () => {
    const other = "https://github.com/acme/app/pull/8";
    const seedTwoPrUnsent = async () => {
      stored = null;
      gh.sends = [];
      gh.failSends = 10;
      gh.snap = snapshot({ url: URL, number: 7 });
      gh.byNumber[8] = snapshot({ url: other, number: 8 });
      const first = await start();
      const watch = await first.create({
        agentId: "t1",
        prs: [URL, other],
        wakeOn: ["conflicts", "check_failed"],
      });
      gh.snap = snapshot({
        url: URL,
        number: 7,
        mergeable: "CONFLICTING",
        mergeStateStatus: "DIRTY",
      });
      await first.pollNow(URL);
      await vi.advanceTimersByTimeAsync(10_100);
      gh.snap = snapshot({
        url: URL,
        number: 7,
        mergeable: "CONFLICTING",
        mergeStateStatus: "DIRTY",
        checks: [check("lint", "failure")],
      });
      gh.byNumber[8] = snapshot({
        url: other,
        number: 8,
        mergeable: "CONFLICTING",
        mergeStateStatus: "DIRTY",
      });
      await first.pollNow(URL);
      await first.pollNow(other);
      await vi.advanceTimersByTimeAsync(10_100);
      await first.dispose();
      gh.failSends = 0;
      gh.sends = [];
      return watch.id;
    };

    const stopWatchId = await seedTwoPrUnsent();
    gh.failSends = 2;
    const afterStop = await start();
    await afterStop.stop(stopWatchId, "stopped", URL);
    gh.failSends = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]?.text).toContain("acme/app#8");
    expect(gh.sends[0]?.text).not.toContain("acme/app#7");
    await afterStop.dispose();

    await seedTwoPrUnsent();
    gh.failSends = 2;
    const afterReplace = await start();
    gh.snap = snapshot({ url: URL, number: 7 });
    await afterReplace.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["checks_finished"],
    });
    gh.failSends = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]?.text).toContain("acme/app#8");
    expect(gh.sends[0]?.text).not.toContain("acme/app#7");
    await afterReplace.dispose();
  });

  it("discards a late poll instead of overwriting a restarted service", async () => {
    const first = await start();
    const watch = await first.create({ agentId: "t1", prs: [URL], wakeOn: ["merged_or_closed"] });
    gh.snap = snapshot({ state: "closed" });
    const gate = Promise.withResolvers<void>();
    gh.gate = gate.promise;
    const polling = first.pollNow(URL);
    await first.dispose();
    const next = await start();
    await next.stop(watch.id);
    gate.resolve();
    await polling;
    await vi.advanceTimersByTimeAsync(0);
    expect(stored!.watches[0]?.endReason).toBe("stopped");
    expect(first.snapshot().watches[0]?.statuses[0]?.state).toBe("open");
  });

  it("does not resurrect a deleted watch when an old send succeeds after disposal", async () => {
    const gate = Promise.withResolvers<void>();
    gh.sendGate = gate.promise;
    const first = await start();
    await first.create({ agentId: "t1", prs: [URL], wakeOn: ["merged_or_closed"] });
    gh.snap = snapshot({ state: "closed" });
    await first.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    await first.dispose();
    gh.sendGate = null;
    const next = await start();
    await vi.advanceTimersByTimeAsync(0);
    await next.deleteForAgent("t1");
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(gh.sends).toHaveLength(2);
    expect(stored!.watches).toEqual([]);
  });

  it("cancels a shared workflow lookup only after the last watcher stops", async () => {
    const gate = Promise.withResolvers<void>();
    const lookup = Promise.withResolvers<AbortSignal | undefined>();
    const service = await start({
      run: async (args, options) => {
        if (args[0] === "run") {
          lookup.resolve(options?.signal);
          await gate.promise;
        }
        return gh.runner(args, options);
      },
    });
    const watch = (agentId: string) =>
      service.create({ agentId, prs: [URL], wakeOn: ["workflow_finished"], workflow: "deploy" });
    const first = await watch("t1");
    const second = await watch("t2");
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    const polling = service.pollNow(URL);
    const signal = await lookup.promise;
    await service.stop(first.id);
    expect(signal?.aborted).toBe(false);
    await service.stop(second.id);
    expect(signal?.aborted).toBe(true);
    gate.resolve();
    await polling;
    expect(gh.sends).toEqual([]);
  });

  it("validates every URL before launching parallel reads", async () => {
    const service = await start();
    await expect(
      service.create({
        agentId: "t1",
        prs: [URL, "invalid"],
        wakeOn: ["check_failed"],
      }),
    ).rejects.toThrow(/pull request URL/);
    expect(gh.fetches).toEqual([]);
  });

  it("aborts outstanding baseline reads when a sibling fails or the service closes", async () => {
    const reads: AbortSignal[] = [];
    const service = await start({
      run: async (args, options) => {
        if (args.includes("number=8")) throw new GhError("not_found", "missing PR");
        if (options?.signal) reads.push(options.signal);
        return gh.runner(args, options);
      },
    });
    const gate = Promise.withResolvers<void>();
    gh.gate = gate.promise;
    const input = { agentId: "t1", prs: [URL] };
    await expect(
      service.create({
        ...input,
        prs: [URL, "https://github.com/acme/app/pull/8"],
        wakeOn: ["check_failed"],
      }),
    ).rejects.toThrow("missing PR");
    gh.gate = gate.promise;
    const creating = service.create({ ...input, wakeOn: ["check_failed"] });
    await service.dispose();
    gate.resolve();
    await expect(creating).rejects.toThrow(/disposed/i);
    expect(reads.map((signal) => signal.aborted)).toEqual([true, true]);
  });

  it("rejects startup and mutations after disposal without overwriting storage", async () => {
    let releaseLoad = () => undefined as void;
    const loadGate = new Promise<void>((resolve) => (releaseLoad = resolve));
    const saves: WatchStateFile[] = [];
    const service = make({
      storage: {
        load: async () => {
          await loadGate;
          return { version: 1, watches: [] };
        },
        save: async (state) => {
          saves.push(structuredClone(state));
        },
      },
    });
    const starting = service.start();
    const disposing = service.dispose();
    releaseLoad();
    await expect(starting).rejects.toThrow(/disposed/i);
    await disposing;
    await expect(
      service.create({ agentId: "t1", prs: [URL], wakeOn: ["check_failed"] }),
    ).rejects.toThrow(/disposed/i);
    await expect(service.stop("pw_1")).rejects.toThrow(/disposed/i);
    await expect(service.stopForAgent("t1", "archived")).rejects.toThrow(/disposed/i);
    expect(saves).toEqual([]);

    const active = await start({
      storage: {
        load: async () => ({ version: 1, watches: [] }),
        save: async (state) => {
          saves.push(structuredClone(state));
        },
      },
    });
    let releaseFetch = () => undefined as void;
    gh.gate = new Promise<void>((resolve) => (releaseFetch = resolve));
    const creating = active.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    await vi.advanceTimersByTimeAsync(0);
    await active.dispose();
    releaseFetch();
    await expect(creating).rejects.toThrow(/disposed/i);
    expect(saves).toEqual([]);
  });

  it("stop cancels in-flight retries past WAKES_KEEP", async () => {
    const first = await start();
    const watch = await first.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    await first.dispose();
    const record = stored!.watches.at(0)!;
    for (let index = 1; index <= WAKES_KEEP; index += 1) {
      record.wakes.push({
        seq: index,
        messageId: `pr-watch:${watch.id}:${index}`,
        at: new Date().toISOString(),
        events: [],
        ending: null,
        sent: true,
      });
    }
    record.seq = WAKES_KEEP;
    const service = await start();
    gh.failSends = 1;
    gh.snap = snapshot({ checks: [check("lint", "failure", 99), check("test", "pending")] });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(service.snapshot().watches[0]?.wakes).toHaveLength(WAKES_KEEP);
    expect(gh.sends).toEqual([]);
    await service.stop(watch.id);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(gh.sends).toEqual([]);
  });

  it("clears an empty pending batch and timer when per-PR stop removes the only pending events", async () => {
    const url8 = "https://github.com/acme/app/pull/8";
    gh.byNumber[7] = snapshot({ number: 7, url: URL });
    gh.byNumber[8] = snapshot({ number: 8, url: url8 });
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL, url8],
      wakeOn: ["check_failed"],
    });

    gh.byNumber[7] = snapshot({
      number: 7,
      url: URL,
      checks: [check("lint", "failure", 1), check("test", "pending")],
    });
    await service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    expect(stored!.watches[0]?.pending?.events).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(8_000);
    await service.stop(watch.id, "stopped", URL);
    expect(stored!.watches[0]?.pending).toBeNull();

    await vi.advanceTimersByTimeAsync(1_000);
    gh.byNumber[8] = snapshot({
      number: 8,
      url: url8,
      checks: [check("build", "failure", 2), check("test", "pending")],
    });
    await service.pollNow(url8);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(gh.sends).toEqual([]);

    await vi.advanceTimersByTimeAsync(5_100);
    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]?.text).toContain("acme/app#8");
    expect(gh.sends[0]?.text).not.toContain("acme/app#7");
  });

  it("does not spawn gh auth status on startup", async () => {
    const run = vi.fn<GhRunner>(async () => "");
    await start({ run });
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps the existing watch active when a replacement aborts during base-branch lookup", async () => {
    const gate = Promise.withResolvers<void>();
    const learning = Promise.withResolvers<void>();
    const service = await start({
      run: async (args, options) => {
        if (args.some((arg) => arg.startsWith("expr="))) {
          learning.resolve();
          await gate.promise;
        }
        return gh.runner(args, options);
      },
    });
    const original = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });

    const controller = new AbortController();
    const pending = service.create(
      {
        agentId: "t1",
        prs: [URL],
        wakeOn: ["after_merge"],
      },
      controller.signal,
    );
    await learning.promise;
    controller.abort();
    gate.resolve();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(service.snapshot().watches).toHaveLength(1);
    expect(service.snapshot().watches[0]).toMatchObject({
      id: original.id,
      status: "active",
      prs: [URL],
    });
    gh.snap = snapshot({ checks: [check("lint", "failure"), check("test", "pending")] });
    await vi.advanceTimersByTimeAsync(60_000 + 10_100);
    expect(gh.sends).toHaveLength(1);
  });

  it("releases replaced pollers and records no ghost unsent wakes when replacing with an already-finished workflow", async () => {
    const first = await start();
    await first.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed"],
    });
    gh.snap = snapshot({ state: "merged", mergeCommitSha: "merge123" });
    gh.runs = [workflowRun(5, { name: "Deploy" })];

    const replacement = await first.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["workflow_finished"],
      workflow: "deploy",
    });
    expect(replacement).toMatchObject({
      status: "ended",
      endReason: "workflow_finished",
      wakes: [],
    });
    expect(gh.sends).toEqual([]);

    const fetchesAfterCreate = gh.fetches.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(gh.fetches.length).toBe(fetchesAfterCreate);

    await first.dispose();
    await start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(gh.sends).toEqual([]);
  });

  it("delivers both closure events when two PRs in a multi-PR watch close concurrently", async () => {
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[7] = snapshot({ url: URL, number: 7 });
    gh.byNumber[8] = snapshot({ url: other, number: 8 });
    const service = await start();
    await service.create({
      agentId: "t1",
      prs: [URL, other],
      wakeOn: ["merged_or_closed"],
    });

    gh.byNumber[7] = snapshot({ url: URL, number: 7, state: "closed" });
    gh.byNumber[8] = snapshot({ url: other, number: 8, state: "closed" });
    await Promise.all([service.pollNow(URL), service.pollNow(other)]);
    await vi.advanceTimersByTimeAsync(100);

    const events = service
      .snapshot("t1")
      .watches[0]?.wakes.flatMap((wake) => wake.events.map((ev) => [ev.number, ev.kind]));
    expect(events).toEqual([
      [7, "merged_or_closed"],
      [8, "merged_or_closed"],
    ]);
    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]?.text).toContain("acme/app#7");
    expect(gh.sends[0]?.text).toContain("acme/app#8");
  });

  it("deduplicates overlapping pollNow calls with strict wake seq monotonicity", async () => {
    const service = await start();
    const watch = await service.create({
      agentId: "t1",
      prs: [URL],
      wakeOn: ["check_failed", "review_or_comment"],
    });

    const gate = Promise.withResolvers<void>();
    gh.gate = gate.promise;
    gh.snap = snapshot({
      checks: [check("lint", "failure", 1), check("test", "pending", 1)],
      activity: [comment("comment:11", "bob")],
    });

    const p1 = service.pollNow(URL);
    const p2 = service.pollNow(URL);
    await vi.advanceTimersByTimeAsync(0);
    gate.resolve();
    await Promise.all([p1, p2]);
    await vi.advanceTimersByTimeAsync(10_100);

    expect(gh.sends).toHaveLength(1);
    expect(gh.sends[0]?.messageId).toBe(`pr-watch:${watch.id}:1`);
    const savedWatch = stored?.watches.find((entry) => entry.id === watch.id);
    expect(savedWatch?.seq).toBe(1);
    expect(savedWatch?.wakes).toHaveLength(1);
    expect(savedWatch?.wakes[0]?.events.map((ev) => ev.kind)).toEqual([
      "check_failed",
      "review_or_comment",
    ]);
  });

  it("preserves dedup cursors, agent isolation, and quiet terminal teardown across disk saveState/loadState restarts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ren-pr-watch-roundtrip-"));
    const stateFile = join(dir, "watches.json");
    const other = "https://github.com/acme/app/pull/8";
    gh.byNumber[7] = snapshot({ url: URL, number: 7 });
    gh.byNumber[8] = snapshot({ url: other, number: 8 });

    try {
      const mixedUrl = "https://github.com/Acme/App/pull/7";
      const first = await start();
      const w1 = await first.create({
        agentId: "t1",
        prs: [mixedUrl],
        wakeOn: ["check_failed", "review_or_comment"],
      });
      const w2 = await first.create({
        agentId: "t2",
        prs: [other],
        wakeOn: ["check_failed"],
      });

      gh.byNumber[7] = snapshot({
        url: URL,
        number: 7,
        checks: [check("lint", "failure", 1), check("test", "pending", 1)],
        activity: [comment("comment:21", "carol")],
      });
      await first.pollNow(mixedUrl);
      await vi.advanceTimersByTimeAsync(10_100);
      expect(gh.sends.map((s) => s.messageId)).toEqual([`pr-watch:${w1.id}:1`]);

      await saveState(stateFile, stored!);
      const reloaded = await loadState(stateFile);
      expect(reloaded.watches).toHaveLength(2);
      await first.dispose();
      stored = reloaded;

      const second = await start();
      await second.pollNow(mixedUrl);
      await vi.advanceTimersByTimeAsync(10_100);
      expect(gh.sends).toHaveLength(1);

      await second.stopForAgent("t1", "archived");
      expect(second.snapshot().watches.find((w) => w.id === w1.id)).toMatchObject({
        status: "ended",
        endReason: "archived",
      });
      expect(second.snapshot().watches.find((w) => w.id === w2.id)).toMatchObject({
        status: "active",
      });

      gh.byNumber[8] = snapshot({
        url: other,
        number: 8,
        checks: [check("lint", "failure", 1), check("test", "pending", 1)],
      });
      await second.pollNow(other);
      await vi.advanceTimersByTimeAsync(10_100);
      expect(gh.sends.map((s) => s.messageId)).toEqual([
        `pr-watch:${w1.id}:1`,
        `pr-watch:${w2.id}:1`,
      ]);

      await second.deleteForAgent("t2");
      const fetchesBeforeQuiet = gh.fetches.length;
      const sendsBeforeQuiet = gh.sends.length;
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(gh.fetches).toHaveLength(fetchesBeforeQuiet);
      expect(gh.sends).toHaveLength(sendsBeforeQuiet);

      await saveState(stateFile, stored);
      const finalLoaded = await loadState(stateFile);
      expect(finalLoaded.watches.every((w) => w.status === "ended")).toBe(true);
      expect(finalLoaded.watches.every((w) => w.pending === null)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
