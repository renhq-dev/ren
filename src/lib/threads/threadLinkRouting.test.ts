import { fakeHostPool } from "../../test/fakeDaemon";
import { asHostId, type HostId } from "../daemon/hostRef";
import type { Thread } from "../daemon/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../daemon/daemon";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { RESOLVED_THREAD, threadLinkSource } from "./threadLinks";
import { createThreadLinkRouting } from "./threadLinkRouting";

const cached = vi.hoisted(() => new Map<unknown, unknown>());
vi.mock("../harnesses/harnesses", () => ({
  hostHarnessCatalog: (client: unknown) => ({ getCached: () => cached.get(client) ?? [] }),
}));

type Options = Parameters<typeof createThreadLinkRouting>[0];

const LOCAL = "aaaaaaaa-1111-4111-8111-111111111111";
const REMOTE = "bbbbbbbb-2222-4222-8222-222222222222";
const UNLISTED = "cccccccc-3333-4333-8333-333333333333";
const thread = (id: string, extra: Partial<Thread> = {}) =>
  ({
    id,
    title: id,
    status: "idle",
    provider: "claude",
    model: "m",
    labels: {},
    pendingPermissions: [],
    ...extra,
  }) as unknown as Thread;
const catalogNaming = (label: string): HarnessCatalogEntry[] => [
  {
    harnessId: "claude",
    label: "Claude Code",
    models: [{ id: "m", label, reasoningOptions: [] }],
    permissions: [],
  },
];

function setup() {
  const clients = new Map<string, RenDaemonClient>();
  const looked = new Map<string, Thread | null>();
  const spies = {
    peek: vi.fn(),
    close: vi.fn(),
    request: vi.fn(),
    selectThread: vi.fn(),
    recordReturn: vi.fn(),
    closeSettings: vi.fn(),
  };
  const state = {
    threads: [thread(LOCAL), thread(`gpu:${REMOTE}`)],
    selectable: true,
    peeking: null as string | null,
    peekingHarness: false,
    scopeHost: null as HostId | null,
  };
  const routing = createThreadLinkRouting({
    daemon: {
      threads: () => state.threads,
      selectedId: () => LOCAL,
      connState: () => "connected",
      hostPool: fakeHostPool({ primaryHost: () => ({ serverId: "self", label: "Home" }) }),
      getHostContext: (hostId: string | null) => ({
        isPrimary: hostId === null,
        alternateAccounts: [],
      }),
      getClientForHost: (id: string) => clients.get(id) ?? null,
    } as unknown as Options["daemon"],
    navigation: {
      sidebarNodeMap: () => new Map(),
      isSelectable: () => state.selectable,
      routeThreadId: () => LOCAL,
      selectThread: spies.selectThread,
    },
    visibleLocations: () => [],
    peek: {
      open: () => Boolean(state.peeking) || state.peekingHarness,
      threadId: () => state.peeking,
      peek: spies.peek,
      close: spies.close,
      promote: (commit: () => void) => (commit(), true),
    } as unknown as Options["peek"],
    threadLookup: { get: (id) => looked.get(id), request: spies.request, reset: () => {} },
    unreadThreadIds: () => new Set([LOCAL]),
    primaryCatalog: () => catalogNaming("Primary"),
    loadedScopes: [{ hostId: () => state.scopeHost, catalog: () => catalogNaming("Scope") }],
    recordReturn: spies.recordReturn,
    afterSwitch: (run) => run(),
    closeSettings: spies.closeSettings,
  });
  return { ...spies, ...routing, state, clients, looked };
}

describe("createThreadLinkRouting", () => {
  beforeEach(() => vi.stubGlobal("document", { activeElement: null, body: null }));
  afterEach(() => {
    cached.clear();
    vi.unstubAllGlobals();
  });

  it("keeps explicit primary and peer authors separate from absent and resolved sources", () => {
    const { linkHandler, state, peek, selectThread } = setup();
    state.threads.push(thread(`gpu:${LOCAL}`));
    const source = (origin: string | null, resolved = false) =>
      threadLinkSource({
        closest: () => (origin === null ? null : { getAttribute: () => origin }),
        getAttribute: () => (resolved ? "" : null),
      } as unknown as Element);
    expect(source(null)).toBeNull();
    linkHandler.follow(LOCAL, "peek", source("gpu"));
    expect(peek).toHaveBeenCalledWith(`gpu:${LOCAL}`);
    linkHandler.follow(LOCAL, "open", source(""), true);
    expect(selectThread).toHaveBeenCalledWith(LOCAL, true);
    expect(linkHandler.resolve(REMOTE, source("gpu", true))).toBe(REMOTE);
  });

  it("keys an unlisted link by the host that wrote it, except this host", () => {
    const { linkHandler } = setup();
    expect(linkHandler.resolve(REMOTE, "gpu")).toBe(`gpu:${REMOTE}`);
    expect(linkHandler.resolve(UNLISTED, "gpu")).toBe(`gpu:${UNLISTED}`);
    expect(linkHandler.resolve(UNLISTED, "self")).toBe(UNLISTED);
    expect(linkHandler.resolve(`mac:${UNLISTED}`, "gpu")).toBe(`mac:${UNLISTED}`);
    expect(linkHandler.resolve(UNLISTED, null)).toBe(UNLISTED);
  });

  it("uses the authored host for collisions across hover, peek and open in either list order", () => {
    const { linkHandler, state, peek, selectThread } = setup();
    const peer = `gpu:${LOCAL}`;
    state.threads.push(thread(peer));
    for (const threads of [state.threads, [...state.threads].reverse()]) {
      state.threads = threads;
      expect(linkHandler.describe(LOCAL, "gpu").title).toBe(peer);
      expect(linkHandler.describe(LOCAL, "").title).toBe(LOCAL);
      linkHandler.follow(LOCAL, "peek", "gpu");
      expect(peek).toHaveBeenLastCalledWith(peer);
      linkHandler.follow(LOCAL, "open", "");
      expect(selectThread).toHaveBeenLastCalledWith(LOCAL, true);
      expect(linkHandler.resolve(LOCAL.slice(0, 8), "gpu")).toBe(peer);
      expect(linkHandler.resolve(LOCAL.slice(0, 8), "")).toBe(LOCAL);
      expect(linkHandler.resolve(LOCAL.slice(0, 8))).toBe(LOCAL.slice(0, 8));
    }
  });

  it("keeps an unlisted primary sender distinct from unique cross-host shorthand", async () => {
    const { linkHandler, request, peek, selectThread } = setup();
    expect(linkHandler.resolve(REMOTE, "")).toBe(`gpu:${REMOTE}`);
    expect(linkHandler.resolve(REMOTE, RESOLVED_THREAD)).toBe(REMOTE);
    linkHandler.describe(REMOTE, RESOLVED_THREAD);
    await Promise.resolve();
    expect(request.mock.calls).toEqual([[REMOTE]]);
    linkHandler.follow(REMOTE, "peek", RESOLVED_THREAD);
    expect(peek).toHaveBeenCalledWith(REMOTE);
    linkHandler.follow(REMOTE, "open", RESOLVED_THREAD);
    expect(selectThread).toHaveBeenCalledWith(REMOTE, true);
  });

  it("leaves ambiguous peer prefixes unresolved and confines qualified links to their host", () => {
    const { linkHandler, state } = setup();
    const prefix = LOCAL.slice(0, 8);
    state.threads.push(thread(`gpu:${LOCAL}`), thread(`gpu:${prefix}-2222`), thread(`ci:${LOCAL}`));
    expect(linkHandler.resolve(prefix, "gpu")).toBe(`gpu:${prefix}`);
    expect(linkHandler.resolve(`ci:${prefix}`, "gpu")).toBe(`ci:${LOCAL}`);
    expect(linkHandler.resolve(`ci:${REMOTE}`, "gpu")).toBe(`ci:${REMOTE}`);
    expect(linkHandler.resolve(LOCAL, "mac")).toBe(`mac:${LOCAL}`);
  });

  it("resolves primary links from a peer once, including archived IDs shared with a peer", async () => {
    const ctx = setup();
    const { linkHandler } = ctx;
    ctx.state.threads.push(thread(UNLISTED, { title: "Home" }));
    expect(linkHandler.resolve(`self:${UNLISTED}`, "gpu")).toBe(UNLISTED);
    expect(linkHandler.describe(`self:${UNLISTED}`, "gpu").title).toBe("Home");
    linkHandler.follow(`self:${UNLISTED.slice(0, 8)}`, "peek", "gpu");
    expect(ctx.peek).toHaveBeenCalledWith(UNLISTED);
    linkHandler.follow(`self:${UNLISTED}`, "open", "gpu");
    expect(ctx.selectThread).toHaveBeenCalledWith(UNLISTED, true);
    ctx.state.selectable = false;
    const archived = `self:${REMOTE}`;
    expect(linkHandler.describe(archived, "gpu").title).toBe("Loading thread");
    await Promise.resolve();
    expect(ctx.request.mock.calls).toEqual([[REMOTE]]);
    ctx.looked.set(
      REMOTE,
      thread(REMOTE, { title: "Archived", archivedAt: "2026-12-01T00:00:00.000Z" }),
    );
    expect(linkHandler.describe(archived, "gpu").title).toBe("Archived");
    linkHandler.follow(archived, "peek", "gpu");
    expect(ctx.peek).toHaveBeenLastCalledWith(REMOTE);
  });

  it("peeks, opens with a way back, and closes the peek on a link to the open thread", () => {
    const ctx = setup();
    ctx.linkHandler.follow(REMOTE, "peek", "gpu");
    expect(ctx.peek).toHaveBeenLastCalledWith(`gpu:${REMOTE}`);

    ctx.linkHandler.follow(REMOTE, "open", "gpu");
    expect(ctx.recordReturn).toHaveBeenCalledWith(LOCAL, `gpu:${REMOTE}`);
    expect(ctx.selectThread).toHaveBeenCalledWith(`gpu:${REMOTE}`, true);
    expect(ctx.closeSettings).toHaveBeenCalledTimes(1);

    ctx.state.peeking = REMOTE;
    ctx.linkHandler.follow(LOCAL, "peek");
    expect(ctx.close).toHaveBeenCalledTimes(1);

    ctx.state.peeking = null;
    ctx.state.peekingHarness = true;
    ctx.linkHandler.follow(LOCAL, "peek");
    expect(ctx.close).toHaveBeenCalledTimes(2);
  });

  it("names a remote model from its own host's catalog and never from this host's", () => {
    const ctx = setup();
    const id = `gpu:${REMOTE}`;
    const label = () => ctx.summarizeThread(thread(id)).modelLabel;
    expect(ctx.summarizeThread(thread(LOCAL)).modelLabel).toBe("Primary");
    expect(label()).toBe("m");

    const client = {} as RenDaemonClient;
    ctx.clients.set("gpu", client);
    cached.set(client, catalogNaming("Cached"));
    expect(label()).toBe("Cached");

    ctx.state.scopeHost = asHostId("gpu");
    expect(label()).toBe("Scope");
  });

  it("describes an offline peer without scheduling a missing-thread lookup", async () => {
    const ctx = setup();
    const info = ctx.linkHandler.describe(UNLISTED, "gpu");
    expect(info.title).toMatch(/gpu.*offline/i);
    await Promise.resolve();
    expect(ctx.request).not.toHaveBeenCalled();
  });

  it("canonicalizes a primary-prefixed resolved key for lookup and peek instead of treating it as offline", async () => {
    const ctx = setup();
    expect(ctx.linkHandler.resolve(`self:${UNLISTED}`, RESOLVED_THREAD)).toBe(UNLISTED);
    const info = ctx.linkHandler.describe(`self:${UNLISTED}`, RESOLVED_THREAD);
    expect(info.title).toBe("Loading thread");
    await Promise.resolve();
    expect(ctx.request).toHaveBeenCalledWith(UNLISTED);
    ctx.linkHandler.follow(`self:${UNLISTED}`, "peek", RESOLVED_THREAD);
    expect(ctx.peek).toHaveBeenCalledWith(UNLISTED);
  });

  it("looks up an unlisted full id once described, and leaves short refs unknown", async () => {
    const ctx = setup();
    expect(ctx.linkHandler.describe(UNLISTED).title).toBe("Loading thread");
    await Promise.resolve();
    expect(ctx.request.mock.calls).toEqual([[UNLISTED]]);

    ctx.looked.set(UNLISTED, null);
    expect(ctx.linkHandler.describe(UNLISTED).title).toBe("Unknown thread");
    ctx.looked.set(
      UNLISTED,
      thread(UNLISTED, { title: "Found", archivedAt: "2026-12-01T00:00:00.000Z" }),
    );
    expect(ctx.linkHandler.describe(UNLISTED)).toEqual({
      title: "Found",
      detail: "Archived thread",
      glyph: null,
    });

    expect(ctx.linkHandler.describe("dddddddd").title).toBe("Unknown thread");
    await Promise.resolve();
    expect(ctx.request.mock.calls.some(([id]) => id === "dddddddd")).toBe(false);
  });

  it("attaches cross-host metadata for online cross-host thread links and omits it on same-host links", () => {
    const ctx = setup();
    expect(ctx.linkHandler.describe(`gpu:${REMOTE}`, "")).toMatchObject({
      hostId: "gpu",
      hostLabel: "gpu",
    });
    expect(ctx.linkHandler.describe(REMOTE, "gpu")).not.toHaveProperty("hostLabel");
    expect(ctx.linkHandler.describe(`self:${LOCAL}`, "gpu")).toMatchObject({
      hostId: null,
      hostLabel: "Home",
    });
  });
});
