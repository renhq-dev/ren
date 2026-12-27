import type { RenAgent } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../daemon/daemon";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { createThreadLinkRouting } from "./threadLinkRouting";

const cached = vi.hoisted(() => new Map<unknown, unknown>());
vi.mock("../harnesses/harnesses", () => ({
  hostHarnessCatalog: (client: unknown) => ({ getCached: () => cached.get(client) ?? [] }),
}));

type Options = Parameters<typeof createThreadLinkRouting>[0];

const LOCAL = "aaaaaaaa-1111-4111-8111-111111111111";
const REMOTE = "bbbbbbbb-2222-4222-8222-222222222222";
const UNLISTED = "cccccccc-3333-4333-8333-333333333333";
const thread = (id: string, extra: Partial<RenAgent> = {}) =>
  ({
    id,
    title: id,
    status: "idle",
    provider: "claude",
    model: "m",
    labels: {},
    pendingPermissions: [],
    ...extra,
  }) as unknown as RenAgent;
const catalogNaming = (label: string): HarnessCatalogEntry[] => [
  {
    provider: "claude",
    label: "Claude Code",
    models: [{ id: "m", label, thinkingOptions: [] }],
    modes: [],
  },
];

function setup() {
  const clients = new Map<string, RenDaemonClient>();
  const looked = new Map<string, RenAgent | null>();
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
    scopeHost: null as string | null,
  };
  const routing = createThreadLinkRouting({
    daemon: {
      threads: () => state.threads,
      selectedId: () => LOCAL,
      hostPool: { primaryHost: () => ({ serverId: "self" }) },
      getHostContext: (hostId: string | null) => ({
        isPrimary: hostId === null,
        alternateAccounts: [],
      }),
      getClientForThread: (id: string) => clients.get(id) ?? null,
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

  it("keys an unlisted link by the host that wrote it, except this host", () => {
    const { linkHandler } = setup();
    expect(linkHandler.resolve(REMOTE, "gpu")).toBe(`gpu:${REMOTE}`);
    expect(linkHandler.resolve(UNLISTED, "gpu")).toBe(`gpu:${UNLISTED}`);
    expect(linkHandler.resolve(UNLISTED, "self")).toBe(UNLISTED);
    expect(linkHandler.resolve(`mac:${UNLISTED}`, "gpu")).toBe(`mac:${UNLISTED}`);
    expect(linkHandler.resolve(UNLISTED, null)).toBe(UNLISTED);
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
    ctx.clients.set(id, client);
    cached.set(client, catalogNaming("Cached"));
    expect(label()).toBe("Cached");

    ctx.state.scopeHost = "gpu";
    expect(label()).toBe("Scope");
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
});
