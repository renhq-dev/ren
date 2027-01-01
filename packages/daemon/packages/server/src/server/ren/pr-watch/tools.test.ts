import type { WatchView } from "@ren/protocol/ren/pr-watch";
import type { PluginServerContext } from "@ren/plugin/server";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DaemonBackgroundWorkInput } from "../../agent/background-work/index.js";
import type { RenTool } from "../tools.js";
import { createPrWatch, type PrWatchHost } from "./contribute.js";
import type * as GhModule from "./gh.js";
import { createWatchService, type CreateWatchInput, type WatchService } from "./service.js";
import type * as StoreModule from "./store.js";
import { wakeSummary } from "./message.js";
import { afterMergeLine, createPrWatchTools } from "./tools.js";
import type { WatchStateFile } from "./types.js";

type GhRunner = GhModule.GhRunner;

let mockDefaultRunner: GhRunner = async () => "";
let loadStateHook: (() => Promise<void>) | null = null;

vi.mock("./store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof StoreModule>();
  return {
    ...actual,
    loadState: async (file: string) => {
      if (loadStateHook) await loadStateHook();
      return actual.loadState(file);
    },
  };
});

vi.mock("./gh.js", async (importOriginal) => ({
  ...(await importOriginal<typeof GhModule>()),
  defaultRunner: (...args: Parameters<GhRunner>) => mockDefaultRunner(...args),
}));

let hookTmpDir = "";

beforeAll(async () => {
  hookTmpDir = await mkdtemp(join(tmpdir(), "ren-pr-watch-hook-"));
  vi.stubEnv("REN_STATE_DIR", hookTmpDir);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (hookTmpDir) await rm(hookTmpDir, { recursive: true, force: true });
});

const context = { agentId: "t1", signal: new AbortController().signal };
const threadCwd = () => "/repo";

function view(input: CreateWatchInput, extra: Partial<WatchView> = {}): WatchView {
  return {
    id: "pw_1",
    agentId: input.agentId,
    prs: input.prs,
    wakeOn: input.wakeOn,
    workflow: input.workflow ?? null,
    ignore: input.ignore ?? [],
    startedAt: "",
    status: "active",
    endReason: null,
    endedAt: null,
    endDetail: null,
    statuses: [],
    wakes: [],
    ...extra,
  };
}

function setup(runner: GhRunner = async () => "[]") {
  const created: CreateWatchInput[] = [];
  const watches: WatchView[] = [];
  const service = {
    create: vi.fn(async (input: CreateWatchInput) => {
      created.push(input);
      const watch = view(input);
      watches.push(watch);
      return watch;
    }),
    stop: vi.fn(async (id: string, _reason: string, pr: string | null = null) => {
      const watch = watches.find((entry) => entry.id === id)!;
      const prs = pr ? watch.prs.filter((url) => url !== pr) : [];
      return { ...watch, prs, status: prs.length ? "active" : "ended" };
    }),
    snapshot: () => ({ watches }),
  } as unknown as WatchService;
  const tools = createPrWatchTools({ service: () => service, run: runner, threadCwd });
  const tool = (name: string) => tools.find((entry) => entry.name === name) as RenTool;
  const call = async (name: string, input: unknown) =>
    tool(name).execute(await tool(name).input.parseAsync(input), context);
  return { created, watches, service, tools, call };
}

function tools0Description({ tools }: ReturnType<typeof setup>): string {
  return tools.at(0)!.description;
}

describe("pr watch tools", () => {
  it("say plainly that they wake the thread and cover every PR wait", () => {
    const { tools } = setup();
    const watch = tools.at(0)!;
    expect(tools.map((tool) => tool.name)).toEqual([
      "watch_pull_request",
      "stop_pull_request_watch",
      "list_pull_request_watches",
    ]);
    expect(watch.description).toContain("wake this thread");
    expect(watch.description).toContain("end your turn");
    expect(watch.description).toContain("Use it for every PR wait.");
  });

  it("watches URLs and resolves a bare number against the thread's checkout", async () => {
    const runner = vi.fn<GhRunner>(async (args, options) => {
      expect(args).toEqual(["pr", "view", "12", "--json", "url"]);
      expect(options?.cwd).toBe("/repo");
      return JSON.stringify({ url: "https://github.com/acme/app/pull/12" });
    });
    const { call, created } = setup(runner);
    const result = await call("watch_pull_request", {
      prs: ["acme/app#7", "12"],
      wakeOn: ["check_failed", "checks_finished"],
      ignore: ["code-review-bot"],
    });
    expect(result.isError).toBeUndefined();
    expect(created[0]).toEqual({
      agentId: "t1",
      prs: ["https://github.com/acme/app/pull/7", "https://github.com/acme/app/pull/12"],
      wakeOn: ["check_failed", "checks_finished"],
      workflow: null,
      ignore: ["code-review-bot"],
    });
    expect(result.structuredContent).toMatchObject({ watchId: "pw_1", status: "active" });
    expect(result.text).toContain("End your turn now");
  });

  it("checks the workflow pairing and that the repo has that workflow", async () => {
    const runner: GhRunner = async () =>
      JSON.stringify([{ name: "deploy", path: ".github/workflows/deploy.yml", state: "active" }]);
    const { call, created } = setup(runner);
    expect(
      (await call("watch_pull_request", { prs: ["acme/app#7"], wakeOn: ["workflow_finished"] }))
        .isError,
    ).toBe(true);
    expect(
      (
        await call("watch_pull_request", {
          prs: ["acme/app#7"],
          wakeOn: ["merged_or_closed"],
          workflow: "deploy",
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await call("watch_pull_request", {
          prs: ["acme/app#7"],
          wakeOn: ["workflow_finished", "after_merge"],
          workflow: "deploy",
        })
      ).isError,
    ).toBe(true);
    const missing = await call("watch_pull_request", {
      prs: ["acme/app#7"],
      wakeOn: ["workflow_finished"],
      workflow: "release",
    });
    expect(missing).toMatchObject({ isError: true });
    expect(missing.text).toContain("Workflows: deploy");
    const ok = await call("watch_pull_request", {
      prs: ["acme/app#7"],
      wakeOn: ["workflow_finished"],
      workflow: "Deploy",
    });
    expect(ok.isError).toBeUndefined();
    expect(created).toHaveLength(1);
  });

  it("finds a workflow past the first 100 and caps the list it names when one is missing", async () => {
    const workflows = Array.from({ length: 185 }, (_, index) => ({
      name: `wf-${index}`,
      path: `.github/workflows/wf-${index}.yml`,
      state: "active",
    }));
    const runner = vi.fn<GhRunner>(async (args) => {
      expect(args).toContain("--limit");
      expect(args[args.indexOf("--limit") + 1]).toBe("1000");
      return JSON.stringify(workflows);
    });
    const { call } = setup(runner);
    expect(
      (
        await call("watch_pull_request", {
          prs: ["acme/app#7"],
          wakeOn: ["workflow_finished"],
          workflow: "wf-150",
        })
      ).isError,
    ).toBeUndefined();
    const missing = await call("watch_pull_request", {
      prs: ["acme/app#7"],
      wakeOn: ["workflow_finished"],
      workflow: "release",
    });
    expect(missing.text).toContain(
      "Workflows: wf-0, wf-1, wf-2, wf-3, wf-4, wf-5, wf-6, wf-7, wf-8, wf-9 and 175 more.",
    );
  });

  it("rejects input that isn't a PR and reports gh errors as tool errors", async () => {
    const { call } = setup(async () => {
      throw new Error("The GitHub CLI isn't signed in on this host. Run gh auth login.");
    });
    expect(
      (await call("watch_pull_request", { prs: ["hello"], wakeOn: ["check_failed"] })).text,
    ).toContain("isn't a pull request");
    expect(
      (await call("watch_pull_request", { prs: ["5"], wakeOn: ["check_failed"] })).text,
    ).toContain("gh auth login");
  });

  it("stops by ID, by PR, or the only active watch, and lists this thread's watches", async () => {
    const { call, service } = setup();
    await call("watch_pull_request", { prs: ["acme/app#7"], wakeOn: ["check_failed"] });
    expect((await call("stop_pull_request_watch", {})).text).toBe("Stopped watch pw_1.");
    expect(service.stop).toHaveBeenCalledWith("pw_1", "stopped", null);
    expect((await call("stop_pull_request_watch", { watch: "pw_9" })).isError).toBe(true);
    expect((await call("list_pull_request_watches", {})).text).toContain(
      "Watch pw_1 on acme/app#7: Wakes when a check fails, or it closes without merging.",
    );
  });

  it("stops one PR of a watch and keeps the others", async () => {
    const { call, service } = setup();
    await call("watch_pull_request", {
      prs: ["acme/app#7", "acme/app#8"],
      wakeOn: ["check_failed"],
    });
    const one = await call("stop_pull_request_watch", { pr: "acme/app#7" });
    expect(service.stop).toHaveBeenCalledWith(
      "pw_1",
      "stopped",
      "https://github.com/acme/app/pull/7",
    );
    expect(one.text).toBe("Stopped watching acme/app#7. Watch pw_1 keeps watching acme/app#8.");
    expect(one.structuredContent).toMatchObject({
      watchId: "pw_1",
      status: "active",
      endReason: null,
    });
    expect(
      (await call("stop_pull_request_watch", { watch: "pw_1", pr: "acme/app#9" })).isError,
    ).toBe(true);
  });

  it("says what it waits for after merge, or that nothing runs after merge", async () => {
    const { call, watches } = setup();
    await call("watch_pull_request", { prs: ["acme/app#7"], wakeOn: ["after_merge"] });
    const status = {
      url: "https://github.com/acme/app/pull/7",
      repo: "acme/app",
      number: 7,
      watching: true,
    } as WatchView["statuses"][number];
    const first = watches.at(0)!;
    first.statuses = [{ ...status, afterMerge: ["deploy", "docs"] }];
    expect(afterMergeLine(first)).toBe(
      "Waits for deploy and docs on the merge commit (deploy, docs).",
    );
    first.statuses = [{ ...status, afterMerge: [] }];
    expect(afterMergeLine(first)).toContain("No post-merge runs were found");
    expect(tools0Description(setup())).toContain("closed without merging always wakes");
  });

  it("summarizes wake choices in plain words", () => {
    expect(wakeSummary(["check_failed", "checks_finished", "merged_or_closed"], null)).toBe(
      "Wakes when a check fails, checks finish, or it merges or closes",
    );
    expect(wakeSummary(["workflow_finished"], "deploy")).toBe(
      "Wakes when deploy finishes after merge, or it closes without merging",
    );
  });

  it("waits for startup load before tools read, create, or stop watches", async () => {
    let releaseLoad = () => undefined as void;
    const loadGate = new Promise<void>((resolve) => (releaseLoad = resolve));
    const persisted: WatchStateFile = {
      version: 1,
      watches: [
        {
          id: "pw_saved",
          agentId: "t1",
          prs: ["https://github.com/acme/app/pull/5"],
          wakeOn: ["check_failed"],
          workflow: null,
          ignore: [],
          startedAt: "2026-12-01T00:00:00.000Z",
          status: "active",
          endReason: null,
          endedAt: null,
          endDetail: null,
          seq: 0,
          cursors: {},
          statuses: {},
          pending: null,
          wakes: [],
        },
      ],
    };
    const runner: GhRunner = async (args) => {
      if (args[0] === "auth") return "";
      const number = Number(args.find((arg) => arg.startsWith("number="))?.slice(7));
      return JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              number,
              title: `PR ${number}`,
              url: `https://github.com/acme/app/pull/${number}`,
              state: "OPEN",
              isDraft: false,
              mergeable: "MERGEABLE",
              mergeStateStatus: "CLEAN",
              reviewDecision: null,
              headRefOid: "abc1234",
              baseRefName: "main",
              author: { login: "octo" },
              mergeCommit: null,
              commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [] } } } }] },
              reviews: { nodes: [] },
              comments: { nodes: [] },
              reviewThreads: { nodes: [] },
            },
          },
        },
      });
    };
    let saved = persisted;
    const service = createWatchService({
      storage: {
        load: async () => {
          await loadGate;
          return structuredClone(saved);
        },
        save: async (state) => {
          saved = structuredClone(state);
        },
      },
      run: runner,
      send: async () => undefined,
      log: () => undefined,
    });
    const started = service.start();
    const tools = createPrWatchTools({
      service: async () => {
        await started;
        return service;
      },
      run: runner,
      threadCwd,
    });
    const call = async (name: string, input: unknown) => {
      const tool = tools.find((entry) => entry.name === name) as RenTool;
      return tool.execute(await tool.input.parseAsync(input), context);
    };

    const listing = call("list_pull_request_watches", {});
    const creating = call("watch_pull_request", { prs: ["acme/app#7"], wakeOn: ["check_failed"] });
    const stopping = call("stop_pull_request_watch", { watch: "pw_saved" });
    releaseLoad();

    const [listed, created, stopped] = await Promise.all([listing, creating, stopping]);
    expect(listed.text).toContain("pw_saved");
    expect(created.isError).toBeUndefined();
    expect(stopped.isError).toBeUndefined();
    expect(service.snapshot("t1").watches.map((entry) => [entry.prs[0], entry.status])).toEqual([
      ["https://github.com/acme/app/pull/5", "ended"],
      ["https://github.com/acme/app/pull/7", "active"],
    ]);
    await service.dispose();
  });

  it("reports startup failure cleanly from all tools without mutating state", async () => {
    const save = vi.fn(async () => undefined);
    const service = createWatchService({
      storage: {
        load: async () => {
          throw new Error("storage offline");
        },
        save,
      },
      run: async () => "",
      send: async () => undefined,
      log: () => undefined,
    });
    const started = service.start();
    started.catch(() => undefined);
    const tools = createPrWatchTools({
      service: async () => {
        await started;
        return service;
      },
      run: async () => "",
      threadCwd,
    });
    const call = async (name: string, input: unknown) => {
      const tool = tools.find((entry) => entry.name === name) as RenTool;
      return tool.execute(await tool.input.parseAsync(input), context);
    };

    const [created, stopped, listed] = await Promise.all([
      call("watch_pull_request", { prs: ["acme/app#7"], wakeOn: ["check_failed"] }),
      call("stop_pull_request_watch", {}),
      call("list_pull_request_watches", {}),
    ]);
    expect(created).toMatchObject({ isError: true, text: "storage offline" });
    expect(stopped).toMatchObject({ isError: true, text: "storage offline" });
    expect(listed).toMatchObject({ isError: true, text: "storage offline" });
    expect(save).not.toHaveBeenCalled();
    await service.dispose();
  });

  it("returns the actual endReason when stopping one PR flushes another PR's pending close", async () => {
    const { call, watches, service } = setup();
    watches.push(
      view(
        {
          agentId: "t1",
          prs: ["https://github.com/acme/app/pull/7", "https://github.com/acme/app/pull/8"],
          wakeOn: ["check_failed"],
        },
        { id: "pw_dual" },
      ),
    );
    service.stop = async () =>
      view(
        {
          agentId: "t1",
          prs: ["https://github.com/acme/app/pull/8"],
          wakeOn: ["check_failed"],
        },
        { id: "pw_dual", status: "ended", endReason: "closed" },
      );
    const result = await call("stop_pull_request_watch", { watch: "pw_dual", pr: "acme/app#7" });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      watchId: "pw_dual",
      pr: "https://github.com/acme/app/pull/7",
      status: "ended",
      endReason: "closed",
      prs: ["https://github.com/acme/app/pull/8"],
    });
  });
});

function fakeHost(overrides: Partial<PrWatchHost> = {}): PrWatchHost {
  return {
    threadCwd,
    isThreadActive: async () => true,
    onThreadDeleted: () => () => undefined,
    setBackgroundWork: () => undefined,
    removeBackgroundWork: () => undefined,
    ...overrides,
  };
}

const contribute = (server: PluginServerContext) => createPrWatch(fakeHost()).contribute(server);

describe("pr watch contribution", () => {
  it("registers the archive hook, the RPCs and the subscription, and removes the hook on dispose", async () => {
    const hooks: string[] = [];
    const remove = vi.fn();
    const handle = vi.fn();
    const server = {
      ren: { agents: { ref: () => ({ send: vi.fn() }) } },
      addHook: (name: string) => {
        hooks.push(name);
        return remove;
      },
      handle,
    } as unknown as PluginServerContext;
    const dispose = await contribute(server);
    expect(hooks).toEqual(["agent.archive.after"]);
    expect(handle.mock.calls.map(([contract]) => contract.name)).toEqual(["stop", "state"]);
    await dispose?.();
    expect(remove).toHaveBeenCalledOnce();
  });

  it("refuses tools until the service runs", async () => {
    const watch = createPrWatch(fakeHost()).tools.at(0)!;
    expect(await watch.execute({ prs: ["acme/app#7"], wakeOn: ["check_failed"] }, context)).toEqual(
      { isError: true, text: "Pull request watches aren't running on this host." },
    );
  });

  it("lists each watched PR as the thread's background work until it stops being watched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ren-pr-watch-work-"));
    const file = join(dir, "pr-watch.json");
    const prs = ["https://github.com/acme/app/pull/7", "https://github.com/acme/app/pull/8"];
    const saved = {
      version: 1,
      watches: [
        {
          id: "pw_1",
          agentId: "t1",
          prs,
          wakeOn: ["check_failed"],
          workflow: null,
          ignore: [],
          startedAt: "2026-12-01T00:00:00.000Z",
          status: "active",
          endReason: null,
          endedAt: null,
          endDetail: null,
          seq: 0,
          cursors: {},
          statuses: {},
          pending: null,
          wakes: [],
        },
      ],
    } satisfies WatchStateFile;
    await writeFile(file, JSON.stringify(saved));
    const previousDir = process.env.REN_STATE_DIR;
    process.env.REN_STATE_DIR = dir;
    try {
      const work = new Map<string, DaemonBackgroundWorkInput>();
      const watches = createPrWatch(
        fakeHost({
          setBackgroundWork: (item) => void work.set(item.id, item),
          removeBackgroundWork: ({ id }) => void work.delete(id),
        }),
      );
      const server = {
        ren: { agents: { ref: () => ({ send: vi.fn() }) } },
        addHook: () => vi.fn(),
        handle: vi.fn(),
      } as unknown as PluginServerContext;
      const dispose = await watches.contribute(server);
      await vi.waitFor(() => expect(work.size).toBe(2));
      expect(work.get(`pw_1:${prs[0]}`)).toMatchObject({
        agentId: "t1",
        namespace: "change-request-watch",
        kind: "monitor",
        description: "acme/app#7",
        startedAt: "2026-12-01T00:00:00.000Z",
        countsAsRunning: true,
      });
      await work.get(`pw_1:${prs[0]}`)?.stop();
      await vi.waitFor(() => expect([...work.keys()]).toEqual([`pw_1:${prs[1]}`]));
      await dispose?.();
      expect(work.size).toBe(0);
    } finally {
      process.env.REN_STATE_DIR = previousDir;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("sends restored wakes at load, before any hook or RPC runs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ren-pr-watch-ren-"));
    const file = join(dir, "pr-watch.json");
    const unsentState: WatchStateFile = {
      version: 1,
      watches: [
        {
          id: "pw_unsent",
          agentId: "t1",
          prs: ["https://github.com/acme/app/pull/7"],
          wakeOn: ["check_failed"],
          workflow: null,
          ignore: [],
          startedAt: "2026-12-01T00:00:00.000Z",
          status: "active",
          endReason: null,
          endedAt: null,
          endDetail: null,
          seq: 1,
          cursors: {},
          statuses: {},
          pending: null,
          wakes: [
            {
              seq: 1,
              messageId: "pr-watch:pw_unsent:1",
              at: "2026-12-01T00:01:00.000Z",
              events: [
                {
                  kind: "conflicts",
                  repo: "acme/app",
                  number: 7,
                  title: "Fix",
                  headSha: "abc1234",
                },
              ],
              ending: null,
              sent: false,
            },
          ],
        },
      ],
    };
    await writeFile(file, JSON.stringify(unsentState));
    const previousDir = process.env.REN_STATE_DIR;
    process.env.REN_STATE_DIR = dir;
    try {
      const send = vi.fn(async () => undefined);
      const ref = vi.fn(() => ({ send }));
      const server = {
        ren: { agents: { ref } },
        addHook: () => vi.fn(),
        handle: vi.fn(),
      } as unknown as PluginServerContext;
      const dispose = await contribute(server);
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(ref).toHaveBeenCalledWith("t1");
      expect(send).toHaveBeenCalledWith(expect.stringContaining("acme/app"), {
        activeTurnBehavior: "steer",
        messageId: "pr-watch:pw_unsent:1",
      });
      await dispose?.();
    } finally {
      process.env.REN_STATE_DIR = previousDir;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects tool mutations after plugin disposal during startup without overwriting persisted watches", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ren-pr-watch-disposed-"));
    const file = join(dir, "pr-watch.json");
    const persistedRaw = JSON.stringify({
      version: 1,
      watches: [
        {
          id: "pw_keep",
          agentId: "t1",
          prs: ["https://github.com/acme/app/pull/5"],
          wakeOn: ["check_failed"],
          workflow: null,
          ignore: [],
          startedAt: "2026-12-01T00:00:00.000Z",
          status: "active",
          endReason: null,
          endedAt: null,
          endDetail: null,
          seq: 0,
          cursors: {},
          statuses: {},
          pending: null,
          wakes: [],
        },
      ],
    });
    await writeFile(file, persistedRaw);
    const previousDir = process.env.REN_STATE_DIR;
    const previousRunner = mockDefaultRunner;
    process.env.REN_STATE_DIR = dir;
    let releaseLoad = () => undefined as void;
    const loadGate = new Promise<void>((resolve) => (releaseLoad = resolve));
    let loadReached = () => undefined as void;
    const loadStarted = new Promise<void>((resolve) => (loadReached = resolve));
    loadStateHook = async () => {
      loadReached();
      await loadGate;
    };
    mockDefaultRunner = async () =>
      JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              number: 7,
              title: "PR 7",
              url: "https://github.com/acme/app/pull/7",
              state: "OPEN",
              isDraft: false,
              mergeable: "MERGEABLE",
              mergeStateStatus: "CLEAN",
              reviewDecision: null,
              headRefOid: "abc1234",
              baseRefName: "main",
              author: { login: "octo" },
              mergeCommit: null,
              commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [] } } } }] },
              reviews: { nodes: [] },
              comments: { nodes: [] },
              reviewThreads: { nodes: [] },
            },
          },
        },
      });
    try {
      const ren = { agents: { ref: () => ({ send: vi.fn() }) } };
      const server = {
        ren,
        addHook: () => vi.fn(),
        handle: vi.fn(),
      } as unknown as PluginServerContext;
      const watches = createPrWatch(fakeHost());
      const dispose = await watches.contribute(server);
      await loadStarted;
      const watchTool = watches.tools.at(0)!;
      const creating = watchTool.execute(
        await watchTool.input.parseAsync({ prs: ["acme/app#7"], wakeOn: ["check_failed"] }),
        context,
      );
      await dispose?.();
      releaseLoad();
      const result = await creating;
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/disposed/i);
      expect(await readFile(file, "utf8")).toBe(persistedRaw);
    } finally {
      loadStateHook = null;
      mockDefaultRunner = previousRunner;
      process.env.REN_STATE_DIR = previousDir;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
