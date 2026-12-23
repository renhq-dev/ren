import { describe, expect, it, vi } from "vitest";
import type { RemoteAccessStatus } from "./remoteAccess";
import { createRemoteAccessStore } from "./remoteAccessStore";

const status = (patch: Partial<RemoteAccessStatus> = {}): RemoteAccessStatus => ({
  state: "ready",
  signedOut: false,
  dnsName: "mac.tail0a1b2c.ts.net",
  url: null,
  servePort: 5173,
  conflict: null,
  exposure: "none",
  port: 5173,
  command: "tailscale serve",
  canManage: true,
  serverMode: "terminal",
  serviceInstalled: false,
  serviceCommand: "ren service install",
  ...patch,
});
const json = (body: unknown) => new Response(JSON.stringify(body));
const setup = (fetch: (init: RequestInit) => Promise<Response>) => {
  const wakes = new Set<() => void>();
  const store = createRemoteAccessStore({
    fetch: ((_url: string, init: RequestInit) => fetch(init)) as typeof globalThis.fetch,
    onWake: (handler) => {
      wakes.add(handler);
      return () => wakes.delete(handler);
    },
  });
  return { store, wakes, wake: () => wakes.forEach((handler) => handler()) };
};
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("remote access store", () => {
  it("refreshes on wake only while it is open", async () => {
    let current = status();
    const fetch = vi.fn(async () => json(current));
    const { store, wakes, wake } = setup(fetch);
    const close = store.open();
    await settle();
    expect(store.status()?.state).toBe("ready");
    current = status({ state: "active", url: "https://mac.tail0a1b2c.ts.net:5173" });
    wake();
    await settle();
    expect(store.status()?.state).toBe("active");
    close();
    expect(wakes.size).toBe(0);
  });

  it("keeps the refusal and its admin link until the state changes", async () => {
    let current = status({ state: "no_https" });
    const adminUrl = "https://login.tailscale.com/f/serve?node=n1";
    const { store } = setup(async (init) =>
      json(
        init.method === "POST" ? { status: current, error: "Turn on HTTPS.", adminUrl } : current,
      ),
    );
    await store.load();
    await store.act("enable");
    expect([store.actionError(), store.adminUrl(), store.pending()]).toEqual([
      "Turn on HTTPS.",
      adminUrl,
      null,
    ]);
    await store.load();
    expect(store.adminUrl()).toBe(adminUrl);
    current = status();
    await store.load();
    expect([store.actionError(), store.adminUrl()]).toEqual([null, null]);
  });

  it("forgets the old state when a change can't be confirmed", async () => {
    const { store } = setup(async (init) =>
      init.method === "POST"
        ? new Response(JSON.stringify({ error: "Couldn't read it." }), { status: 502 })
        : json(status()),
    );
    await store.load();
    await store.act("enable");
    expect([store.status(), store.loadError()]).toEqual([null, "Couldn't read it."]);
    await store.load();
    expect([store.status()?.state, store.loadError()]).toEqual(["ready", null]);
  });

  it("ignores a status read that a change has overtaken", async () => {
    let answerRead!: (res: Response) => void;
    const { store } = setup((init) =>
      init.method === "POST"
        ? Promise.resolve(
            json({ status: status({ state: "active" }), error: null, adminUrl: null }),
          )
        : new Promise((resolve) => (answerRead = resolve)),
    );
    const reading = store.load();
    await store.act("enable");
    answerRead(json(status()));
    await reading;
    expect(store.status()?.state).toBe("active");
  });

  it("tells an older web server from one that doesn't answer", async () => {
    const older = setup(async () => new Response("<html>"));
    await older.store.load();
    expect(older.store.loadError()).toContain("older");
    const gone = setup(async () => Promise.reject(new TypeError("offline")));
    await gone.store.load();
    expect(gone.store.loadError()).toContain("Couldn't reach");
    const refused = setup(
      async () =>
        new Response(JSON.stringify({ error: "Couldn't read Tailscale." }), { status: 502 }),
    );
    await refused.store.load();
    expect(refused.store.loadError()).toBe("Couldn't read Tailscale.");
  });
});
