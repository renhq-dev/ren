import { flush as flushSync, createRenderEffect, createRoot, createSignal } from "solid-js";
import { must } from "../../test/assert";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { RenProject, RenWorkspace } from "@ren/client";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { hostHomeDir } from "../daemon/client";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import {
  BLACK_TERMINAL_COLORS,
  ARCTIC_INK_TERMINAL_COLORS,
  type TerminalInfo,
} from "./terminalProtocol";
import {
  createTerminalsStore,
  draftTerminalScope,
  partitionTerminals,
  readTerminalRename,
  terminalAlias,
  terminalLocationTag,
  terminalShortLabel,
  terminalTooltipParts,
  type TerminalRemoteHost,
} from "./terminalsStore";
import type { LocationSources, TerminalScope } from "./terminalLocations";

const TREE = "/home/me/.ren-daemon/worktrees/x/brawny-tiger";
const SCOPE: TerminalScope = { locationId: "wks_tree", cwd: TREE };
const terminal = (id: string, over: Partial<TerminalInfo> = {}): TerminalInfo => ({
  id,
  name: id,
  cwd: "/home/me/ren",
  ...over,
});
const local = (id: string) => terminal(id, { cwd: TREE });
const ids = (terminals: readonly TerminalInfo[]) => terminals.map((t) => t.id);

const places: LocationSources = {
  scopeCwd: TREE,
  locations: [
    {
      id: "wks_tree",
      projectId: "ren",
      projectDisplayName: "ren",
      workspaceKind: "worktree",
      workspaceDirectory: TREE,
      worktreeSlug: "brawny-tiger",
      branch: "feature",
      gitRuntime: null,
      archivingAt: null,
      activityAt: null,
    },
    {
      id: "wks_calm_owl",
      projectId: "notes",
      projectDisplayName: "notes",
      workspaceKind: "worktree",
      workspaceDirectory: "/home/me/.ren-daemon/worktrees/y/calm-owl",
      worktreeSlug: "calm-owl",
      branch: "calm-owl",
      gitRuntime: null,
      archivingAt: null,
      activityAt: null,
    },
  ],
  projects: [
    {
      projectId: "ren",
      projectKind: "git",
      projectRootPath: "/home/me/ren",
      projectDisplayName: "ren",
    },
    {
      projectId: "acme",
      projectKind: "git",
      projectRootPath: "/home/me/acme",
      projectDisplayName: "acme",
    },
  ],
};

type Observer = {
  snapshot: (s: unknown) => void;
  update: (u: unknown) => void;
  error: (err: unknown) => void;
};

describe("terminal helpers", () => {
  it("partitions by folder boundary and sorts oldest first with unknown age last", () => {
    const groups = partitionTerminals(
      [
        terminal("new-tree", {
          workspaceId: "wks_tree",
          cwd: TREE,
          createdAt: "2026-12-15T10:00:00.000Z",
        }),
        terminal("inside", { workspaceId: "wks_old", cwd: `${TREE}/src` }),
        terminal("old-tree", { cwd: `${TREE}/`, createdAt: "2026-12-01T10:00:00.000Z" }),
        terminal("sibling", { cwd: `${TREE}-2` }),
        terminal("home", { workspaceId: "wks_tree", cwd: "/home/me" }),
        terminal("unknown", { cwd: undefined }),
      ],
      SCOPE,
    );
    expect([ids(groups.local), ids(groups.other)]).toEqual([
      ["old-tree", "new-tree", "inside"],
      ["home", "sibling", "unknown"],
    ]);
    const reversed = partitionTerminals(
      [
        terminal("unknown", { cwd: undefined }),
        terminal("home", { workspaceId: "wks_tree", cwd: "/home/me" }),
        terminal("sibling", { cwd: `${TREE}-2` }),
      ],
      SCOPE,
    );
    expect(ids(reversed.other)).toEqual(["home", "sibling", "unknown"]);
    expect(ids(partitionTerminals([terminal("u", { cwd: undefined })], null).other)).toEqual(["u"]);
    expect(
      ids(
        partitionTerminals([terminal("u", { cwd: undefined })], { locationId: null, cwd: "" })
          .other,
      ),
    ).toEqual(["u"]);
  });

  it("resolves draftTerminalScope only for existing workspaces or non-empty directories", () => {
    const catalog = buildNewThreadCatalog(
      [
        {
          projectId: "ren",
          projectDisplayName: "ren",
          projectRootPath: "/home/me/ren",
          projectKind: "git",
        },
      ] as RenProject[],
      [
        {
          id: "wks_tree",
          name: "brawny-tiger",
          projectId: "ren",
          projectDisplayName: "ren",
          projectRootPath: "/home/me/ren",
          projectKind: "git",
          workspaceKind: "worktree",
          workspaceDirectory: TREE,
        },
      ] as RenWorkspace[],
      [],
    );
    expect(draftTerminalScope({ kind: "workspace", workspaceId: "wks_tree" }, catalog)).toEqual(
      SCOPE,
    );
    expect(
      draftTerminalScope({ kind: "directory", directoryPath: "/home/me/notes" }, catalog),
    ).toEqual({ locationId: null, cwd: "/home/me/notes" });
    expect(draftTerminalScope({ kind: "worktree", projectId: "ren" }, catalog)).toBeNull();
    expect(draftTerminalScope({ kind: "workspace", workspaceId: "wks_gone" }, catalog)).toBeNull();
    expect(draftTerminalScope({ kind: "directory", directoryPath: " " }, catalog)).toBeNull();
    expect(draftTerminalScope(null, catalog)).toBeNull();
  });

  it("handles rename validation, disambiguating aliases, and place tags", () => {
    expect(terminalAlias({ name: "ren-dev", title: "pnpm run dev" })).toBe("ren-dev");
    expect(terminalAlias({ name: "Terminal 2", title: "~/scratch" })).toBe("");
    expect(terminalAlias({ name: "logs", title: "logs" })).toBe("");
    expect(terminalLocationTag({ name: "Terminal 1", title: "~/scratch" }, "scratch")).toBe("");
    expect(terminalLocationTag({ name: "Terminal 1", title: "~/scratchpad" }, "pad")).toBe("pad");
    expect(readTerminalRename("ren-app", "  logs  ")).toBe("logs");
    expect(readTerminalRename("ren-app", " ren-app ")).toBeNull();
    expect(readTerminalRename("ren-app", "   ")).toBeNull();
    expect(readTerminalRename("ren-app", "x".repeat(200))).toBe("x".repeat(200));
    expect(readTerminalRename("ren-app", "x".repeat(201))).toBeNull();
  });
});

describe("live titles", () => {
  const short = (title: string | undefined, cwd = TREE) =>
    terminalShortLabel({ name: "Terminal 1", title, cwd });

  it("shortens path titles to the last folder and keeps commands and names whole", () => {
    expect(short("~/Code/horizon/stream-cache")).toBe("stream-cache");
    expect(short("/srv/app/")).toBe("app");
    expect(short("~")).toBe("~");
    expect(short("/")).toBe("/");
    expect(short("~/My Project/web app", "/Users/sam/My Project/web app")).toBe("web app");
    expect(short("sleep 20")).toBe("sleep 20");
    expect(short("/usr/bin/tail -f /var/log/system.log")).toBe(
      "/usr/bin/tail -f /var/log/system.log",
    );
    expect(short("vim src/app.ts")).toBe("vim src/app.ts");
    expect(short(undefined)).toBe("Terminal 1");
  });

  it("shows the full live title in the tooltip without the directory it started in", () => {
    expect(terminalTooltipParts(terminal("logs", { title: "~/Code/horizon", cwd: TREE }))).toEqual({
      title: "~/Code/horizon",
      detail: "logs",
    });
    expect(terminalTooltipParts({ name: "Terminal 1", title: "~/scratch" })).toEqual({
      title: "~/scratch",
    });
    expect(terminalTooltipParts(terminal("logs", { cwd: TREE }))).toEqual({ title: "logs" });
  });
});

describe("hostHomeDir", () => {
  it("matches normalized directories when the host's HOME ends in a slash", () => {
    const host = (homeDir?: string) =>
      ({ admin: { getLastServerInfoMessage: () => ({ homeDir }) } }) as unknown as RenDaemonClient;
    expect([hostHomeDir(host("/home/me/")), hostHomeDir(host())]).toEqual(["/home/me", null]);
  });
});

describe("createTerminalsStore", () => {
  let dispose = () => {};
  afterEach(() => {
    dispose();
    vi.unstubAllGlobals();
  });

  const makeApi = (created: TerminalInfo = local("new"), withId = false) => {
    let obs: Observer | undefined;
    const release = vi.fn(async () => {});
    let ready = true;
    let notify: ((state: { status: string }) => void) | undefined;
    const admin = {
      getLastServerInfoMessage: () =>
        ready ? { homeDir: "/home/me", features: { terminalCreateWithId: withId } } : null,
      subscribeConnectionStatus: (listener: (state: { status: string }) => void) => {
        notify = listener;
        listener({ status: ready ? "connected" : "connecting" });
        return () => {
          notify = undefined;
        };
      },
    };
    return {
      admin,
      setReady: (value: boolean) => {
        ready = value;
        notify?.({ status: ready ? "connected" : "disconnected" });
      },
      observer: () => must(obs),
      emitSnapshot: (terminals: TerminalInfo[]) => obs?.snapshot({ terminals }),
      emitUpdate: (terminals: TerminalInfo[]) => obs?.update({ terminals }),
      emitError: (err: unknown) => obs?.error(err),
      release,
      observeTerminals: vi.fn(() => {
        if (!admin.getLastServerInfoMessage()) throw new Error("Missing terminal collection");
        return {
          subscribe: (next: Observer) => {
            obs = next;
            return () => {
              obs = undefined;
            };
          },
          release,
        };
      }),
      createTerminal: vi.fn(async () => ({
        terminal: created as TerminalInfo | null,
        error: null as string | null,
      })),
      killTerminal: vi.fn(async () => ({ success: true })),
      renameTerminal: vi.fn(async () => ({ success: true, error: null as string | null })),
    };
  };

  const setup = (
    peerInit: TerminalRemoteHost[] = [],
    extra: {
      multiHost?: () => boolean;
      withId?: boolean;
      primaryHostId?: () => string | null;
      remoteHostLabel?: (hostId: string) => string;
    } = {},
  ) => {
    const api = makeApi(local("new"), extra.withId);
    const [client, setClient] = createSignal(api as unknown as RenDaemonClient);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const [scope, setScope] = createSignal<TerminalScope | null>(SCOPE);
    const [threadId, setThreadId] = createSignal<string | undefined>("thread");
    const [remoteHosts, setRemoteHosts] = createSignal<TerminalRemoteHost[]>(peerInit);
    const store = createRoot((d) => {
      dispose = d;
      return createTerminalsStore({
        client,
        connState,
        threadId,
        scope,
        locationSources: () => places,
        remoteHosts,
        ...(extra.remoteHostLabel ? { remoteHostLabel: extra.remoteHostLabel } : {}),
        primaryHostId: extra.primaryHostId ?? (() => "srv_mac"),
        primaryHostLabel: () => "Mac Studio",
        multiHost: extra.multiHost ?? (() => remoteHosts().length > 0),
      });
    });
    flushSync();
    return {
      api,
      store,
      setConnState,
      setScope,
      setThreadId,
      setRemoteHosts,
      client,
      replaceClient: () => setClient((prev) => ({ ...prev })),
      snapshot: api.emitSnapshot,
      update: api.emitUpdate,
      fail: api.emitError,
    };
  };

  it("tracks listState across pending, ready, offline, failed, retry, and reconnect", () => {
    const { api, store, fail, snapshot, setConnState, replaceClient, client } = setup();
    const first = client();
    expect(store.listState()).toBe("pending");
    replaceClient();
    flushSync();
    expect(store.client()).not.toBe(first);
    snapshot([local("zsh"), terminal("dev")]);
    flushSync();
    expect(store.listState()).toBe("ready");
    expect(store.hasTerminals()).toBe(true);

    setConnState("reconnecting");
    flushSync();
    expect([store.listState(), store.client(), api.release.mock.calls.length]).toEqual([
      "offline",
      null,
      2,
    ]);
    setConnState("connected");
    flushSync();
    expect([store.listState(), api.observeTerminals.mock.calls.length]).toEqual(["pending", 3]);

    fail({ message: "Raw requestType=x code=y", userMessage: "Timed out" });
    flushSync();
    expect([store.listState(), store.error()]).toEqual(["failed", "Timed out"]);
    store.open("dev");
    flushSync();
    store.clearError();
    flushSync();
    store.close();
    flushSync();
    store.open();
    flushSync();
    expect([store.listState(), store.listError()]).toEqual(["failed", "Timed out"]);

    const stale = api.observer();
    store.retryList();
    flushSync();
    stale.snapshot({ terminals: [] });
    stale.error(new Error("late"));
    flushSync();
    expect([store.listState(), store.error(), api.observeTerminals.mock.calls.length]).toEqual([
      "pending",
      null,
      4,
    ]);
    expect([ids(store.groups().local), ids(store.groups().other)]).toEqual([["zsh"], ["dev"]]);
    snapshot([local("zsh")]);
    flushSync();
    expect(store.listState()).toBe("ready");
  });

  it("keeps labeling the home directory while the host reconnects", () => {
    const { store, snapshot, setConnState } = setup();
    const home = terminal("zsh", { cwd: "/home/me" });
    snapshot([home]);
    flushSync();
    expect(store.summarizeLocation(home)?.label).toBe("~");
    setConnState("reconnecting");
    flushSync();
    expect(store.summarizeLocation(home)?.label).toBe("~");
  });

  it("turns an old host's throwing observeTerminals into a list failure without throwing", () => {
    const { api, store, setConnState, snapshot } = setup();
    const warn = vi.spyOn(console, "warn");
    onTestFinished(() => warn.mockRestore());
    api.observeTerminals.mockImplementationOnce(() => {
      throw new Error("Update the host to list terminals across workspaces.");
    });
    setConnState("reconnecting");
    flushSync();
    expect(() => {
      setConnState("connected");
      flushSync();
    }).not.toThrow();
    expect(store.listState()).toBe("failed");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("STRICT_READ_UNTRACKED");
    setConnState("reconnecting");
    flushSync();
    setConnState("connected");
    flushSync();
    snapshot([local("zsh")]);
    flushSync();
    expect(store.listState()).toBe("ready");
  });

  it("restores a list failure after an action error clears until recovery", async () => {
    const { api, store, fail, snapshot } = setup();
    snapshot([local("one"), local("two")]);
    flushSync();
    fail(new Error("Timed out"));
    flushSync();
    api.killTerminal.mockResolvedValue({ success: false });
    store.open();
    flushSync();
    await store.stop("two");
    expect(store.actionError()).not.toBeNull();
    store.clearError();
    flushSync();
    expect([store.actionError(), store.listError(), store.listState()]).toEqual([
      null,
      "Timed out",
      "failed",
    ]);
    snapshot([local("one")]);
    flushSync();
    expect(store.error()).toBeNull();
  });

  it("never swaps a disappeared active terminal for another shell, and selects adjacent on stop", async () => {
    const { store, snapshot, update } = setup();
    snapshot([local("a"), local("b"), terminal("c", { createdAt: "2026-12-01T10:00:00.000Z" })]);
    flushSync();
    store.open("b");
    flushSync();
    update([local("a"), terminal("c")]);
    flushSync();
    expect(store.activeId()).toBeNull();
    store.close();
    flushSync();
    store.open("gone");
    flushSync();
    expect(store.activeId()).toBeNull();
    store.close();
    flushSync();

    snapshot([local("a"), local("b"), terminal("c")]);
    flushSync();
    store.open("b");
    flushSync();
    await store.stop("b");
    expect(store.activeId()).toBe("a");
    await store.stop("a");
    expect(store.activeId()).toBe("c");
    await store.stop("c");
    expect(store.activeId()).toBeNull();
  });

  it("selects the surviving neighbor when a stop broadcast precedes the reply", async () => {
    const { api, store, snapshot, update } = setup();
    snapshot([local("a"), local("b"), local("c")]);
    flushSync();
    store.open("c");
    flushSync();
    const reply = Promise.withResolvers<{ success: boolean }>();
    api.killTerminal.mockReturnValueOnce(reply.promise);
    const stopping = store.stop("c");
    update([local("a"), local("b")]);
    flushSync();
    expect(store.activeId()).toBeNull();
    reply.resolve({ success: true });
    await stopping;
    expect(store.activeId()).toBe("b");
  });

  it("remembers synchronous selection before effects flush and resolves delayed targets by ID", () => {
    const { store, snapshot, update } = setup();
    store.open("b");
    flushSync();
    expect(store.activeId()).toBeNull();
    snapshot([local("a"), local("b"), local("c")]);
    flushSync();
    store.close();
    flushSync();
    store.open();
    flushSync();
    expect(store.activeId()).toBe("b");

    store.select("c");
    store.close();
    store.open();

    flushSync();
    expect(store.activeId()).toBe("c");
    const changes: (string | null)[] = [];
    const dispose = createRoot((dispose) => {
      createRenderEffect(store.activeId, (value) => {
        changes.push(value);
      });
      return dispose;
    });
    update([local("a"), local("b"), { ...local("c"), title: "build" }]);
    flushSync();
    expect(store.active()?.title).toBe("build");
    expect(changes).toEqual(["c"]);
    dispose();
  });

  it("keeps a closed session's neighbor but forgets the killed ID even if it returns", async () => {
    const { store, snapshot, setThreadId } = setup();
    snapshot([local("a"), local("b"), local("c")]);
    flushSync();
    store.open("a");
    flushSync();
    store.select("c");
    flushSync();
    store.close();
    flushSync();
    await store.stop("c");
    store.open();
    flushSync();
    expect(store.activeId()).toBe("b");
    store.close();
    flushSync();
    snapshot([local("a"), local("c")]);
    flushSync();
    setThreadId("other");
    flushSync();
    store.open();
    flushSync();
    expect(store.activeId()).toBe("a");
  });

  it("picks local MRU, then lastActiveId, then any terminal, and re-resolves after reconnect", () => {
    const { store, snapshot, setScope, setThreadId, setConnState } = setup();
    const first = terminal("first", { cwd: "/home/me/acme" });
    const second = terminal("second", { cwd: "/home/me/ren" });
    snapshot([local("a1"), local("a2"), first, second]);
    flushSync();
    store.open();
    flushSync();
    expect(store.activeId()).toBe("a1");
    store.close();
    flushSync();

    setThreadId("thread-b");
    setScope({ locationId: null, cwd: "/home/me/acme" });

    flushSync();
    store.open();
    flushSync();
    store.select("a2");
    flushSync();
    store.close();
    flushSync();

    setThreadId("thread");
    setScope(SCOPE);

    flushSync();
    store.open();
    flushSync();
    expect(store.activeId()).toBe("a2");
    store.close();
    flushSync();

    setThreadId("thread-empty");
    setScope({ locationId: null, cwd: "/home/me/empty" });

    flushSync();
    store.open();
    flushSync();
    expect(store.activeId()).toBe("a2");
    store.close();
    flushSync();
    setConnState("reconnecting");
    flushSync();
    setConnState("connected");
    flushSync();
    expect(store.listState()).toBe("pending");
    store.open();
    flushSync();
    expect(store.activeId()).toBe("a2");
    snapshot([first, second]);
    flushSync();
    expect(store.activeId()).toBe("first");
  });

  it("creates terminals in a workspace or standalone, and ignores late starts after thread switch or selection", async () => {
    const { api, store, snapshot, update, setScope, setThreadId } = setup();
    snapshot([local("one"), terminal("dev")]);
    flushSync();
    store.open();
    flushSync();

    let respond!: (value: { terminal: TerminalInfo | null; error: string | null }) => void;
    api.createTerminal.mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));
    const created = store.create(SCOPE);
    void store.create(SCOPE);
    flushSync();
    expect([store.creating(), store.active()?.id]).toEqual([true, "one"]);
    update([local("one"), terminal("dev"), local("new")]);
    flushSync();
    respond({ terminal: local("new"), error: null });
    await created;
    expect(api.createTerminal).toHaveBeenCalledWith(TREE, undefined, undefined, {
      workspaceId: "wks_tree",
      defaultColors: ARCTIC_INK_TERMINAL_COLORS,
    });
    expect(store.activeId()).toBe("new");

    let finishFirst!: (value: { terminal: TerminalInfo | null; error: string | null }) => void;
    api.createTerminal.mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)));
    const first = store.create(SCOPE);
    flushSync();
    store.select("dev");
    flushSync();
    finishFirst({ terminal: local("late"), error: null });
    await first;
    expect(store.activeId()).toBe("dev");

    const shown: Array<string | null> = [];
    createRoot(() =>
      createRenderEffect(store.activeId, (value) => {
        shown.push(value);
      }),
    );
    let finishSecond!: (value: { terminal: TerminalInfo | null; error: string | null }) => void;
    api.createTerminal.mockReturnValueOnce(new Promise((resolve) => (finishSecond = resolve)));
    const second = store.create(SCOPE);
    flushSync();

    setThreadId("other");
    setScope({ locationId: null, cwd: "/home/me/ren" });

    flushSync();
    expect([store.isOpen(), shown[0]]).toEqual([false, "dev"]);
    finishSecond({ terminal: local("later"), error: null });
    await second;
    expect(store.activeId()).toBe("dev");

    api.createTerminal.mockRejectedValueOnce(new Error("Path does not exist"));
    await store.create({ locationId: null, cwd: "/home/me/gone" });
    expect(store.error()).toBe("Path does not exist");

    const home: TerminalScope = { locationId: null, cwd: "/home/me" };
    store.open();
    flushSync();
    api.createTerminal.mockResolvedValueOnce({
      terminal: terminal("home", { cwd: "/home/me" }),
      error: null,
    });
    await store.create(home);
    expect(api.createTerminal).toHaveBeenLastCalledWith("/home/me", undefined, undefined, {
      defaultColors: ARCTIC_INK_TERMINAL_COLORS,
    });
    expect(store.activeId()).toBe("home");

    vi.stubGlobal("document", { documentElement: { dataset: { surface: "amoled" } } });
    api.createTerminal.mockResolvedValueOnce({
      terminal: terminal("amoled-home", { cwd: "/home/me" }),
      error: null,
    });
    await store.create(home);
    expect(api.createTerminal).toHaveBeenLastCalledWith("/home/me", undefined, undefined, {
      defaultColors: BLACK_TERMINAL_COLORS,
    });
  });

  it("never starts a terminal on opening empty, before or after the list loads, and still selects one that exists", () => {
    const { api, store, snapshot } = setup();
    store.open();
    flushSync();
    snapshot([]);
    flushSync();
    expect([store.listState(), store.creating(), store.activeId()]).toEqual(["ready", false, null]);
    store.close();
    flushSync();
    store.open();
    flushSync();
    expect([store.creating(), store.activeId()]).toEqual([false, null]);
    store.close();
    flushSync();
    snapshot([terminal("dev"), local("zsh")]);
    flushSync();
    store.open();
    flushSync();
    expect(store.activeId()).toBe("zsh");
    expect(api.createTerminal).not.toHaveBeenCalled();
  });

  it("keeps rename optimistic-free, allows concurrent renames on distinct terminals, and preserves title on failure", async () => {
    const { api, store, snapshot } = setup();
    snapshot([local("one"), local("two")]);
    flushSync();
    store.open();
    flushSync();
    let respondOne!: (value: { success: boolean; error: string | null }) => void;
    api.renameTerminal
      .mockReturnValueOnce(new Promise((resolve) => (respondOne = resolve)))
      .mockResolvedValueOnce({ success: true, error: null });
    const first = store.rename("one", "logs");
    flushSync();
    expect([store.isRenaming("one"), store.active()?.title]).toEqual([true, undefined]);
    expect(await store.rename("one", "again")).toBe(false);
    expect(await store.rename("two", "build")).toBe(true);
    respondOne({ success: true, error: null });
    expect(await first).toBe(true);
    expect(store.groups().local.map((t) => t.title)).toEqual(["logs", "build"]);

    api.renameTerminal.mockResolvedValueOnce({ success: false, error: "Terminal not found" });
    expect(await store.rename("one", "x")).toBe(false);
    expect([store.active()?.title, store.error()]).toEqual(["logs", "Terminal not found"]);
    api.renameTerminal.mockRejectedValueOnce(new Error("Not connected"));
    expect(await store.rename("one", "x")).toBe(false);
    expect([store.error(), store.isRenaming("one")]).toEqual(["Not connected", false]);
  });

  it("isolates runInTerminal and openDedicatedFailure from unrelated local terminals", async () => {
    const { api, store, snapshot } = setup();
    snapshot([local("existing")]);
    flushSync();
    store.open("existing");
    flushSync();
    store.close();
    flushSync();
    let respond!: (value: { terminal: TerminalInfo | null; error: string | null }) => void;
    api.createTerminal.mockReturnValueOnce(new Promise((resolve) => (respond = resolve)));
    store.runInTerminal(SCOPE, "claude auth login", "Sign in");
    flushSync();
    expect([store.isOpen(), store.creating(), store.activeId()]).toEqual([true, true, null]);
    respond({ terminal: local("signin-1"), error: null });
    await Promise.resolve();
    await Promise.resolve();
    expect([store.creating(), store.activeId()]).toEqual([false, "signin-1"]);

    store.close();
    flushSync();
    api.createTerminal.mockResolvedValueOnce({ terminal: null, error: "Spawn failed" });
    store.runInTerminal(SCOPE, "claude auth login", "Sign in");
    flushSync();
    await Promise.resolve();
    await Promise.resolve();
    expect([store.active(), store.error()]).toEqual([null, "Spawn failed"]);

    store.close();
    flushSync();
    store.openDedicatedFailure("No dir");
    flushSync();
    expect([store.isOpen(), store.active(), store.error()]).toEqual([true, null, "No dir"]);
    store.close();
    flushSync();
    store.open();
    flushSync();
    expect(store.activeId()).toBe("existing");
  });

  it("quick-creates in the thread's directory whatever is selected, and in Home without a thread", () => {
    const { store, snapshot, setScope } = setup();
    snapshot([
      local("one"),
      terminal("elsewhere", { cwd: "/home/me/acme", workspaceId: "wks_tree" }),
    ]);
    flushSync();
    store.open("elsewhere");
    flushSync();
    expect(store.quickCreateScope()).toEqual(SCOPE);
    setScope({ locationId: "wks_tree", cwd: `${TREE}/packages/sub` });
    flushSync();
    expect(store.quickCreateScope()).toEqual({ locationId: null, cwd: `${TREE}/packages/sub` });
    setScope({ locationId: "srv_gpu:wks_app", cwd: "/srv/app", hostId: "srv_gpu" });
    flushSync();
    expect(store.quickCreateScope()).toEqual({
      locationId: null,
      cwd: "/srv/app",
      hostId: "srv_gpu",
    });
    setScope(null);
    flushSync();
    expect(store.quickCreateScope()).toEqual({ locationId: null, cwd: "/home/me" });
  });

  it("routes peer host terminals with composite IDs and refuses to spawn remote thread terminals locally when offline", async () => {
    const peerApi = makeApi(terminal("t1", { cwd: "/srv/gpu/app", workspaceId: "wks_gpu" }));
    const peer: TerminalRemoteHost = {
      hostId: "srv_gpu",
      hostLabel: "GPU Box",
      client: peerApi as unknown as RenDaemonClient,
      locationSources: () => ({
        locations: [
          {
            ...must(places.locations[0]),
            id: "srv_gpu:wks_gpu",
            projectId: "app",
            projectDisplayName: "app",
            workspaceDirectory: "/srv/gpu/app",
          },
        ],
        projects: [
          {
            projectId: "app",
            projectKind: "git",
            projectRootPath: "/srv/gpu/app",
            projectDisplayName: "app",
          },
        ],
      }),
    };
    const { api, store, snapshot, setScope, setThreadId, setRemoteHosts } = setup([peer], {
      multiHost: () => true,
    });

    setThreadId("srv_gpu:a1");
    setScope({ locationId: "srv_gpu:wks_gpu", cwd: "/srv/gpu/app", hostId: "srv_gpu" });

    flushSync();
    snapshot([terminal("t1", { cwd: "/srv/gpu/app" })]);
    flushSync();
    peerApi.emitSnapshot([terminal("t1", { cwd: "/srv/gpu/app", workspaceId: "wks_gpu" })]);
    flushSync();

    expect([ids(store.groups().local), ids(store.groups().other)]).toEqual([
      ["srv_gpu:t1"],
      ["t1"],
    ]);
    expect([store.keyHostLabelFor("t1"), store.keyHostLabelFor("srv_gpu:t1")]).toEqual([
      null,
      "GPU Box",
    ]);
    expect(store.clientForTerminal("srv_gpu:t1")).toBe(peer.client);
    store.open();
    flushSync();
    expect(store.activeId()).toBe("srv_gpu:t1");

    await store.rename("srv_gpu:t1", "train");
    expect(peerApi.renameTerminal).toHaveBeenCalledWith({ terminalId: "t1", title: "train" });
    expect(api.renameTerminal).not.toHaveBeenCalled();

    await store.create({ locationId: "srv_gpu:wks_gpu", cwd: "/srv/gpu/app", hostId: "srv_gpu" });
    expect(peerApi.createTerminal).toHaveBeenCalledWith("/srv/gpu/app", undefined, undefined, {
      workspaceId: "wks_gpu",
      defaultColors: ARCTIC_INK_TERMINAL_COLORS,
    });
    await store.stop("srv_gpu:t1");
    expect(peerApi.killTerminal).toHaveBeenCalledWith("t1");
    expect(api.killTerminal).not.toHaveBeenCalled();

    store.close();
    flushSync();
    snapshot([]);
    flushSync();
    setRemoteHosts([]);
    flushSync();
    store.open();
    flushSync();
    await store.create({ locationId: "srv_gpu:wks_gpu", cwd: "/srv/gpu/app", hostId: "srv_gpu" });
    expect(store.error()).toBe("Host is offline.");
    expect(api.createTerminal).not.toHaveBeenCalled();
  });

  const remote = (hostId: string, api: ReturnType<typeof makeApi>): TerminalRemoteHost => ({
    hostId,
    hostLabel: hostId,
    client: api as unknown as RenDaemonClient,
    locationSources: () => places,
  });

  it("selects the optimistic tab before the create reply and keeps one row across list echoes and attach", async () => {
    const { store, api, snapshot, update } = setup([], { withId: true });
    snapshot([local("old")]);
    flushSync();
    store.open();
    flushSync();
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof api.createTerminal>>>();
    api.createTerminal.mockReturnValueOnce(reply.promise);
    const creating = store.create(SCOPE);
    flushSync();
    const id = must(store.activeId() ?? undefined);
    expect(id).toMatch(/^trm_[a-f0-9]{16}$/);
    expect(api.createTerminal).toHaveBeenCalledWith(
      TREE,
      undefined,
      undefined,
      expect.objectContaining({ terminalId: id, workspaceId: "wks_tree" }),
    );
    const start = store.active()?.startup;
    if (start?.kind !== "creating") throw new Error("expected an optimistic tab");
    start.input?.push("a");
    update([local("old")]);
    flushSync();
    expect(store.activeId()).toBe(id);
    update([local("old"), local(id)]);
    flushSync();
    expect(ids(store.list())).toEqual(["old", id]);
    reply.resolve({ terminal: local(id), error: null });
    await creating;
    expect(store.active()?.startup).toEqual({ kind: "attaching", input: start.input });
    store.finishStartup(id, { kind: "live" });
    flushSync();
    expect(store.active()).toEqual(local(id));
  });

  it("hides a closed pending remote tab through broadcast and kills only the late peer terminal", async () => {
    const peer = makeApi(local("peer"), true);
    const { store, api, snapshot } = setup([remote("srv_gpu", peer)]);
    snapshot([local("old")]);
    flushSync();
    peer.emitSnapshot([]);
    flushSync();
    store.open();
    flushSync();
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof peer.createTerminal>>>();
    peer.createTerminal.mockReturnValueOnce(reply.promise);
    const creating = store.create({
      cwd: "/app",
      hostId: "srv_gpu",
      locationId: "srv_gpu:wks_gpu",
    });
    flushSync();
    const id = must(store.activeId() ?? undefined);
    expect(id).toMatch(/^srv_gpu:trm_/);
    const raw = id.slice("srv_gpu:".length);
    expect(peer.createTerminal).toHaveBeenCalledWith(
      "/app",
      undefined,
      undefined,
      expect.objectContaining({ terminalId: raw, workspaceId: "wks_gpu" }),
    );
    await store.stop(id);
    peer.emitUpdate([terminal(raw)]);
    flushSync();
    expect(ids(store.list())).toEqual(["old"]);
    expect(store.activeId()).toBe("old");
    reply.resolve({ terminal: terminal(raw), error: null });
    await creating;
    expect(peer.killTerminal).toHaveBeenCalledWith(raw);
    expect(api.killTerminal).not.toHaveBeenCalled();
    expect(ids(store.list())).toEqual(["old"]);
  });

  it("retains a failed tab, retries with a fresh id and closes failures without killing an existing terminal", async () => {
    const { store, api, snapshot } = setup([], { withId: true });
    snapshot([]);
    flushSync();
    store.open();
    flushSync();
    api.createTerminal.mockResolvedValueOnce({ terminal: null, error: "terminal_id_in_use" });
    await store.create(SCOPE);
    const failed = must(store.active() ?? undefined);
    expect(failed.startup).toMatchObject({ kind: "failed", message: "terminal_id_in_use" });
    expect(store.error()).toBeNull();
    api.createTerminal.mockRejectedValueOnce(new Error("Missing path"));
    store.retryCreate(failed);
    flushSync();
    const next = must(store.activeId() ?? undefined);
    expect(next).not.toBe(failed.id);
    expect(ids(store.list())).toEqual([next]);
    await Promise.resolve();
    flushSync();
    expect(store.active()?.startup).toEqual({ kind: "failed", message: "Missing path" });
    await store.stop(next);
    expect(store.activeId()).toBeNull();
    expect(api.killTerminal).not.toHaveBeenCalled();
  });

  it("keeps a missing directory failure when the terminal disappears before its create reply", async () => {
    const { store, api, snapshot, update } = setup([], { withId: true });
    snapshot([]);
    flushSync();
    store.open();
    flushSync();
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof api.createTerminal>>>();
    api.createTerminal.mockReturnValueOnce(reply.promise);
    const creating = store.create(SCOPE);
    flushSync();
    const id = must(store.activeId() ?? undefined);
    update([local(id)]);
    flushSync();
    update([]);
    flushSync();
    reply.resolve({ terminal: local(id), error: null });
    await creating;
    expect(store.active()?.startup?.kind).toBe("failed");
    await store.stop(id);
    expect(store.list()).toEqual([]);
    expect(api.killTerminal).not.toHaveBeenCalled();
  });

  it.each(["creating", "attaching"])(
    "retires startup input when leaving a tab during %s",
    async (phase) => {
      const { store, api, snapshot, update } = setup([], { withId: true });
      snapshot([local("old")]);
      flushSync();
      store.open();
      flushSync();
      const reply = Promise.withResolvers<Awaited<ReturnType<typeof api.createTerminal>>>();
      api.createTerminal.mockReturnValueOnce(reply.promise);
      const creating = store.create(SCOPE);
      flushSync();
      const id = must(store.activeId() ?? undefined);
      const start = store.active()?.startup;
      if (start?.kind !== "creating" || !start.input) throw new Error("expected an optimistic tab");
      start.input.push("pwd");
      if (phase === "creating") store.select("old");
      flushSync();
      reply.resolve({ terminal: local(id), error: null });
      await creating;
      if (phase === "attaching") store.close();
      flushSync();
      expect(start.input.count()).toBe(0);
      expect(store.list().find((t) => t.id === id)).toEqual(local(id));
      update([local("old")]);
      flushSync();
      expect(ids(store.list())).toEqual(["old"]);
      expect(api.killTerminal).not.toHaveBeenCalled();
    },
  );

  it("discards early input across a disconnect even when creation succeeds after reconnect", async () => {
    const { store, api, snapshot, setConnState } = setup([], { withId: true });
    snapshot([]);
    flushSync();
    store.open();
    flushSync();
    const reply = Promise.withResolvers<Awaited<ReturnType<typeof api.createTerminal>>>();
    api.createTerminal.mockReturnValueOnce(reply.promise);
    const creating = store.create(SCOPE);
    flushSync();
    const id = must(store.activeId() ?? undefined);
    const start = store.active()?.startup;
    if (start?.kind !== "creating") throw new Error("expected an optimistic tab");
    start.input?.push("pwd");
    setConnState("reconnecting");
    flushSync();
    setConnState("connected");
    flushSync();
    expect(store.active()?.startup).toEqual({ kind: "creating", input: null });
    reply.resolve({ terminal: local(id), error: null });
    await creating;
    expect(store.active()?.startup).toBeUndefined();
  });

  it.each(["snapshot", "manual", "offline", "failure"])(
    "waits for the target peer before picking a terminal (%s)",
    (outcome) => {
      const peer = makeApi();
      const { store, setScope, setThreadId, snapshot, setRemoteHosts } = setup([
        remote("srv_gpu", peer),
      ]);
      setThreadId("srv_gpu:thread");
      flushSync();
      setScope({ ...SCOPE, hostId: "srv_gpu" });
      flushSync();
      snapshot([local("primary")]);
      flushSync();
      store.open();
      flushSync();
      expect(store.activeId()).toBeNull();
      if (outcome === "manual") store.select("primary");
      flushSync();
      if (outcome === "offline") setRemoteHosts([]);
      else if (outcome === "failure") peer.emitError(new Error("unsupported"));
      else peer.emitSnapshot([local("shell")]);
      flushSync();
      expect(store.activeId()).toBe(outcome === "snapshot" ? "srv_gpu:shell" : "primary");
    },
  );

  it("retains a peer subscription while the primary reconnects ahead of the routed handshake", async () => {
    const peer = makeApi();
    const { store, setConnState, snapshot } = setup([remote("srv_gpu", peer)]);
    snapshot([local("shell")]);
    flushSync();
    peer.emitSnapshot([terminal("one")]);
    flushSync();

    peer.setReady(false);
    flushSync();
    setConnState("reconnecting");
    flushSync();
    expect(store.listState()).toBe("offline");
    expect(store.onlineHosts()).toEqual([]);
    expect(store.isTerminalOnline("srv_gpu:one")).toBe(false);
    expect(ids(store.list())).toEqual(["shell"]);
    await store.stop("srv_gpu:one");
    expect(peer.killTerminal).not.toHaveBeenCalled();

    expect(() => {
      setConnState("connected");
      flushSync();
    }).not.toThrow();
    expect(peer.admin.getLastServerInfoMessage()).toBeNull();
    peer.setReady(true);
    flushSync();
    expect(peer.release).not.toHaveBeenCalled();
    expect(peer.observeTerminals).toHaveBeenCalledTimes(1);
    peer.emitSnapshot([terminal("two")]);
    flushSync();
    expect(ids(store.list())).toEqual(["shell", "srv_gpu:two"]);
    peer.emitUpdate([terminal("three")]);
    flushSync();
    expect(ids(store.list())).toEqual(["shell", "srv_gpu:three"]);
  });

  it("replaces just the changed peer and ignores callbacks from its old observation", () => {
    const peer = makeApi();
    const other = makeApi();
    const next = makeApi();
    const { store, setRemoteHosts } = setup([remote("gpu", peer)]);
    const stale = peer.observer();
    peer.emitSnapshot([terminal("old")]);
    flushSync();
    setRemoteHosts([{ ...remote("gpu", peer), hostLabel: "New" }, remote("box", other)]);
    flushSync();
    expect(store.keyHostLabelFor("gpu:old")).toBe("New");
    expect(peer.observeTerminals).toHaveBeenCalledOnce();
    expect(peer.release).not.toHaveBeenCalled();
    other.emitSnapshot([terminal("keep")]);
    flushSync();
    setRemoteHosts([remote("gpu", next), remote("box", other)]);
    flushSync();
    expect(peer.release).toHaveBeenCalledOnce();
    expect(ids(store.list())).toEqual(["box:keep"]);
    next.emitSnapshot([terminal("new")]);
    flushSync();
    stale.update({ terminals: [terminal("late")] });
    flushSync();
    expect(ids(store.list())).toEqual(["gpu:new", "box:keep"]);
    expect(other.observeTerminals).toHaveBeenCalledOnce();
    expect(other.release).not.toHaveBeenCalled();
    dispose();
    expect(other.release).toHaveBeenCalledOnce();
    expect(next.release).toHaveBeenCalledOnce();
  });

  it("renews a failed peer observation on reconnect and accepts its replacement snapshot", () => {
    const peer = makeApi();
    const { store } = setup([remote("srv_gpu", peer)]);
    peer.emitSnapshot([terminal("one")]);
    flushSync();
    const stale = peer.observer();
    peer.emitError(new Error("Subscription request failed"));
    flushSync();
    peer.setReady(false);
    flushSync();
    expect(peer.observeTerminals).toHaveBeenCalledTimes(1);

    peer.setReady(true);
    flushSync();
    expect(peer.observeTerminals).toHaveBeenCalledTimes(2);
    expect(peer.release).toHaveBeenCalledTimes(1);
    peer.emitSnapshot([terminal("two")]);
    stale.update({ terminals: [terminal("late")] });
    flushSync();
    expect(ids(store.list())).toEqual(["srv_gpu:two"]);
  });

  it("isolates unsupported peers and retries a newly attached peer when its handshake finishes", () => {
    const old = makeApi();
    old.observeTerminals.mockImplementation(() => {
      throw new Error("Update the host to list terminals across workspaces.");
    });
    const pending = makeApi();
    pending.setReady(false);
    flushSync();
    const healthy = makeApi();
    const { store, snapshot, setRemoteHosts } = setup([
      remote("srv_old", old),
      remote("srv_pending", pending),
      remote("srv_gpu", healthy),
    ]);
    snapshot([local("shell")]);
    flushSync();
    healthy.emitSnapshot([terminal("one")]);
    flushSync();
    expect(store.listState()).toBe("ready");
    expect(ids(store.list())).toEqual(["shell", "srv_gpu:one"]);
    expect(old.observeTerminals).toHaveBeenCalledTimes(1);
    expect(pending.observeTerminals).toHaveBeenCalledTimes(1);

    pending.setReady(true);
    flushSync();
    pending.emitSnapshot([terminal("two")]);
    flushSync();
    expect(ids(store.list())).toEqual(["shell", "srv_pending:two", "srv_gpu:one"]);
    expect(healthy.observeTerminals).toHaveBeenCalledTimes(1);
    setRemoteHosts([]);
    flushSync();
    old.setReady(true);
    flushSync();
    expect(old.observeTerminals).toHaveBeenCalledTimes(1);
    expect(pending.release).toHaveBeenCalledTimes(1);
  });

  it("keeps remote subscriptions and terminal lists isolated from location updates and reads latest primaryHostId", () => {
    const peerApi = makeApi();
    const [remoteSources, setRemoteSources] = createSignal<Omit<LocationSources, "scopeCwd">>({
      locations: [],
      projects: [],
    });
    const [primaryHostId, setPrimaryHostId] = createSignal<string | null>(null);
    const peer: TerminalRemoteHost = {
      hostId: "srv_gpu",
      hostLabel: "GPU Box",
      client: peerApi as unknown as RenDaemonClient,
      locationSources: remoteSources,
    };
    const { store } = setup([peer], { multiHost: () => true, primaryHostId });
    let listRuns = 0;
    let hostRuns = 0;
    const stopTracking = createRoot((d) => {
      createRenderEffect(store.list, () => {
        listRuns++;
      });
      createRenderEffect(store.onlineHosts, () => {
        hostRuns++;
      });
      return d;
    });
    peerApi.emitSnapshot([terminal("t1", { cwd: "/srv/gpu/app" })]);
    flushSync();
    expect([
      ids(store.list()),
      peerApi.observeTerminals.mock.calls.length,
      listRuns,
      hostRuns,
    ]).toEqual([["srv_gpu:t1"], 1, 2, 1]);

    setRemoteSources({
      locations: [
        {
          ...must(places.locations[0]),
          id: "srv_gpu:wks_gpu",
          projectId: "app",
          projectDisplayName: "app",
          workspaceDirectory: "/srv/gpu/app",
          worktreeSlug: "gpu-branch",
        },
      ],
      projects: [
        {
          projectId: "app",
          projectKind: "git",
          projectRootPath: "/srv/gpu/app",
          projectDisplayName: "app",
        },
      ],
    });
    flushSync();
    expect([peerApi.observeTerminals.mock.calls.length, listRuns, hostRuns]).toEqual([1, 2, 1]);
    expect(store.locations("srv_gpu").worktrees.map((w) => w.label)).toEqual(["gpu-branch"]);

    setPrimaryHostId("srv_gpu");
    flushSync();
    peerApi.emitUpdate([terminal("t1", { cwd: "/srv/gpu/app" })]);
    flushSync();
    expect([peerApi.observeTerminals.mock.calls.length, ids(store.list())]).toEqual([1, ["t1"]]);
    stopTracking();
  });

  it("retains the active remote terminal across host disconnect while open and reconciles on reconnect or close", () => {
    const peerApi = makeApi();
    const peer: TerminalRemoteHost = {
      hostId: "srv_gpu",
      hostLabel: "GPU Box",
      client: peerApi as unknown as RenDaemonClient,
      locationSources: () => ({ locations: [], projects: [] }),
    };
    const { store, snapshot, setRemoteHosts } = setup([peer], {
      multiHost: () => true,
      remoteHostLabel: (id) => (id === "srv_gpu" ? "GPU Box" : id),
    });
    snapshot([local("local-1")]);
    flushSync();
    peerApi.emitSnapshot([terminal("t1", { cwd: "/srv/gpu/app", title: "train" })]);
    flushSync();

    store.open("srv_gpu:t1");
    flushSync();
    expect(store.activeId()).toBe("srv_gpu:t1");
    expect(store.keyHostLabelFor("srv_gpu:t1")).toBe("GPU Box");

    setRemoteHosts([]);
    flushSync();
    expect(store.activeId()).toBe("srv_gpu:t1");
    expect(store.clientForTerminal("srv_gpu:t1")).toBeNull();
    expect(store.isTerminalOnline("srv_gpu:t1")).toBe(false);
    expect(store.isTerminalOnline("local-1")).toBe(true);
    expect(store.keyHostLabelFor("srv_gpu:t1")).toBe("GPU Box");
    expect(ids(store.list())).toContain("srv_gpu:t1");

    setRemoteHosts([peer]);
    flushSync();
    expect(store.activeId()).toBe("srv_gpu:t1");
    expect(store.clientForTerminal("srv_gpu:t1")).toBe(peer.client);
    expect(store.isTerminalOnline("srv_gpu:t1")).toBe(true);

    peerApi.emitSnapshot([]);
    flushSync();
    expect(store.activeId()).toBeNull();
    expect(ids(store.list())).toEqual(["local-1"]);

    peerApi.emitSnapshot([terminal("t2", { cwd: "/srv/gpu/app", title: "eval" })]);
    flushSync();
    store.select("srv_gpu:t2");
    flushSync();
    expect(store.activeId()).toBe("srv_gpu:t2");
    setRemoteHosts([]);
    flushSync();
    expect(store.activeId()).toBe("srv_gpu:t2");

    store.close();
    flushSync();
    expect(ids(store.list())).toEqual(["local-1"]);
  });

  it("ignores normal selection and creation while closed or dedicated", async () => {
    const { store, snapshot, api } = setup();
    snapshot([local("first"), local("second")]);
    flushSync();
    store.select("second");
    await store.create(SCOPE);
    expect(store.isOpen()).toBe(false);
    store.openDedicatedFailure("No dir");
    flushSync();
    store.select("second");
    await store.create(SCOPE);
    expect(store.activeId()).toBeNull();

    const reply = Promise.withResolvers<Awaited<ReturnType<typeof api.createTerminal>>>();
    api.createTerminal.mockReturnValueOnce(reply.promise);
    store.runInTerminal(SCOPE, "echo hi");
    flushSync();
    store.open();
    flushSync();
    expect(store.activeId()).toBe("first");
    reply.resolve({ terminal: local("late"), error: null });
    await reply.promise;
    flushSync();
    expect(store.activeId()).toBe("first");
  });

  it("classifies root-scope descendants as local with host isolation and clears creating state on disconnect during creation", async () => {
    const rootScope: TerminalScope = { locationId: null, cwd: "/" };
    const groups = partitionTerminals(
      [
        { id: "t1", name: "root", cwd: "/" },
        { id: "t2", name: "sub", cwd: "/home/me/ren" },
        { id: "srv_gpu:t3", name: "remote", cwd: "/home/me/ren" },
        { id: "t4", name: "none", cwd: undefined },
      ],
      rootScope,
    );
    expect(ids(groups.local)).toEqual(["t1", "t2"]);
    expect(ids(groups.other)).toEqual(["srv_gpu:t3", "t4"]);

    const { api, store, setConnState } = setup();
    let resolveCreate!: (value: { terminal: TerminalInfo | null; error: string | null }) => void;
    api.createTerminal.mockReturnValueOnce(new Promise((resolve) => (resolveCreate = resolve)));
    store.open();
    flushSync();
    const pending = store.create({ locationId: null, cwd: "/home/me/ren" });
    flushSync();
    expect(store.creating()).toBe(true);

    setConnState("reconnecting");
    flushSync();
    expect([store.listState(), store.creating()]).toEqual(["offline", false]);

    resolveCreate({ terminal: terminal("late-1", { cwd: "/home/me/ren" }), error: null });
    await pending;
    await Promise.resolve();
    expect([store.creating(), store.activeId()]).toEqual([false, null]);
  });
});
