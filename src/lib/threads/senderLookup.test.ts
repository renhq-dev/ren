import { makeToolItem } from "../../test/builders";
import { flush, createEffect, createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSenderLookup, createSenderModel, type SenderLookupClient } from "./senderLookup";
import { must } from "../../test/assert";

type Agent = { agent: { title: string | null; model: string | null; provider: string } } | null;

function client(reply: (agentId: string) => Promise<Agent>) {
  const fetchAgent = vi.fn(({ agentId }: { agentId: string }) => reply(agentId));
  return { fetchAgent, api: { fetchAgent } as unknown as SenderLookupClient };
}

const LIVE = [{ id: "live", title: "Live sender", model: "claude-opus-5-5", provider: "claude" }];
const archived = (model: string | null, title: string | null = null): Agent => ({
  agent: { title, model, provider: "codex" },
});

describe("createSenderLookup", () => {
  it("answers a live sender from threads without an RPC", async () => {
    const lookup = createSenderLookup();
    const { fetchAgent, api } = client(async () => null);
    expect(lookup.peek(api, "live", LIVE)).toEqual({
      title: "Live sender",
      model: "claude-opus-5-5",
      provider: "claude",
    });
    await expect(lookup.resolve(api, "live", LIVE)).resolves.toEqual({
      title: "Live sender",
      model: "claude-opus-5-5",
      provider: "claude",
    });
    expect(fetchAgent).not.toHaveBeenCalled();
  });

  it("keeps a sender seen live without an RPC once it is archived", async () => {
    const lookup = createSenderLookup();
    const { fetchAgent, api } = client(async () => null);
    lookup.peek(api, "live", LIVE);
    expect(lookup.peek(api, "live", [])).toEqual({
      title: "Live sender",
      model: "claude-opus-5-5",
      provider: "claude",
    });
    await expect(lookup.resolve(api, "live", [])).resolves.toEqual({
      title: "Live sender",
      model: "claude-opus-5-5",
      provider: "claude",
    });
    expect(fetchAgent).not.toHaveBeenCalled();
  });

  it("caches an archived sender after one RPC", async () => {
    const lookup = createSenderLookup();
    const { fetchAgent, api } = client(async () => archived("gpt-5.5"));
    expect(lookup.peek(api, "gone", LIVE)).toBeUndefined();
    await expect(lookup.resolve(api, "gone", LIVE)).resolves.toEqual({
      model: "gpt-5.5",
      provider: "codex",
    });
    expect(lookup.peek(api, "gone", LIVE)).toEqual({ model: "gpt-5.5", provider: "codex" });
    await lookup.resolve(api, "gone", LIVE);
    expect(fetchAgent).toHaveBeenCalledTimes(1);
    expect(fetchAgent).toHaveBeenCalledWith({ agentId: "gone" });
  });

  it("shares one request between concurrent lookups of the same sender", async () => {
    const lookup = createSenderLookup();
    const reply = Promise.withResolvers<Agent>();
    const { fetchAgent, api } = client(() => reply.promise);
    const first = lookup.resolve(api, "gone", []);
    const second = lookup.resolve(api, "gone", []);
    expect(fetchAgent).toHaveBeenCalledTimes(1);
    reply.resolve(archived(null));
    await expect(Promise.all([first, second])).resolves.toEqual([
      { model: undefined, provider: "codex" },
      { model: undefined, provider: "codex" },
    ]);
  });

  it("caches not found and failures as null without retrying while connected", async () => {
    const lookup = createSenderLookup();
    const { fetchAgent, api } = client(async (agentId) => {
      if (agentId === "missing") return null;
      throw new Error("Not connected");
    });
    await expect(lookup.resolve(api, "missing", [])).resolves.toBeNull();
    await expect(lookup.resolve(api, "broken", [])).resolves.toBeNull();
    expect(lookup.peek(api, "missing", [])).toBeNull();
    expect(lookup.peek(api, "broken", [])).toBeNull();
    await lookup.resolve(api, "missing", []);
    await lookup.resolve(api, "broken", []);
    expect(fetchAgent).toHaveBeenCalledTimes(2);
  });

  it("retries failures after a reconnect and keeps found and not found senders", async () => {
    const lookup = createSenderLookup();
    let down = true;
    const { fetchAgent, api } = client(async (agentId) => {
      if (agentId === "missing") return null;
      if (agentId === "broken" && down) throw new Error("Not connected");
      return archived("gpt-5.5");
    });
    await lookup.resolve(api, "found", []);
    await lookup.resolve(api, "missing", []);
    await lookup.resolve(api, "broken", []);
    expect(fetchAgent).toHaveBeenCalledTimes(3);
    const before = lookup.generation();
    down = false;
    lookup.reconnected(api);
    flush();
    expect(lookup.generation()).toBe(before + 1);
    expect(lookup.peek(api, "broken", [])).toBeUndefined();
    expect(lookup.peek(api, "found", [])).toEqual({ model: "gpt-5.5", provider: "codex" });
    expect(lookup.peek(api, "missing", [])).toBeNull();
    await expect(lookup.resolve(api, "broken", [])).resolves.toEqual({
      model: "gpt-5.5",
      provider: "codex",
    });
    await lookup.resolve(api, "found", []);
    await lookup.resolve(api, "missing", []);
    expect(fetchAgent).toHaveBeenCalledTimes(4);
  });

  it("leaves the generation alone on a reconnect with nothing to retry", async () => {
    const lookup = createSenderLookup();
    const { api } = client(async () => archived("gpt-5.5"));
    await lookup.resolve(api, "found", []);
    lookup.reconnected(api);
    flush();
    expect(lookup.generation()).toBe(0);
  });

  it("evicts cold sender metadata and failed requests independently", async () => {
    const lookup = createSenderLookup();
    const { api } = client(async (id) => {
      if (id.startsWith("fail")) throw new Error("offline");
      return archived("model");
    });
    for (let i = 0; i < 512; i++) {
      await lookup.resolve(api, String(i), []);
      await lookup.resolve(api, "fail" + i, []);
    }
    expect(lookup.peek(api, "0", [])?.model).toBe("model");
    expect(lookup.peek(api, "fail0", [])).toBeNull();
    await lookup.resolve(api, "new", []);
    await lookup.resolve(api, "fail-new", []);
    expect(lookup.peek(api, "1", [])).toBeUndefined();
    expect(lookup.peek(api, "fail1", [])).toBeUndefined();
    expect(lookup.peek(api, "0", [])?.model).toBe("model");
    expect(lookup.peek(api, "fail0", [])).toBeNull();
  });

  it("restores only resolved host-qualified metadata before a client is available", async () => {
    let saved: string | null = null;
    const storage = {
      getItem: () => saved,
      setItem: vi.fn((_key: string, value: string) => {
        saved = value;
      }),
    };
    const lookup = createSenderLookup(storage);
    const first = client(async (id) => (id === "gone" ? archived("gpt-5.5") : null));
    await lookup.resolve(first.api, "gone", []);
    await lookup.resolve(first.api, "missing", []);
    lookup.seed("peer:gone", must(LIVE[0]));
    lookup.seed("peer:other", must(LIVE[0]));
    await Promise.resolve();
    expect(storage.setItem).toHaveBeenCalledTimes(2);

    const next = client(async () => null);
    const restored = createSenderLookup(storage);
    for (const cache of [lookup, restored]) {
      expect(cache.peek(null, "peer:gone", [])).toEqual({
        title: "Live sender",
        model: "claude-opus-5-5",
        provider: "claude",
      });
      expect(cache.peek(next.api, "missing", [])).toBeUndefined();
      await expect(cache.resolve(next.api, "gone", [])).resolves.toEqual({
        model: "gpt-5.5",
        provider: "codex",
      });
    }
    expect(next.fetchAgent).not.toHaveBeenCalled();
    expect(createSenderLookup().peek(next.api, "gone", [])).toBeUndefined();
  });

  it("preloads once per routed sender without waiting for offline peers or overwriting live data", async () => {
    const lookup = createSenderLookup();
    const reply = Promise.withResolvers<Agent>();
    const { api, fetchAgent } = client(() => reply.promise);
    const item = (senderId: string, senderServerId?: string) => ({
      ...makeToolItem(senderId),
      key: senderId,
      threadMessage: {
        senderId,
        senderTitle: null,
        event: "message" as const,
        text: "Done",
        ...(senderServerId ? { senderServerId } : {}),
      },
    });
    const items = [
      item("same"),
      item("same"),
      item("same", "self"),
      item("live", "self"),
      item("same", "ci"),
    ];
    lookup.preload(api, items, "gpu:recipient", null, LIVE);
    expect(fetchAgent.mock.calls).toEqual([[{ agentId: "gpu:same" }]]);
    lookup.preload(api, items, "gpu:recipient", "self", LIVE);
    const mounted = lookup.resolve(api, "same", []);
    expect(fetchAgent.mock.calls.map(([arg]) => arg.agentId).sort()).toEqual([
      "ci:same",
      "gpu:same",
      "same",
    ]);
    lookup.seed("gpu:same", must(LIVE[0]));
    reply.resolve(archived("gpt-5.5"));
    await mounted;
    expect(lookup.peek(api, "gpu:same", [])?.provider).toBe("claude");
    expect(lookup.peek(api, "ci:same", [])?.provider).toBe("codex");
  });

  it("starts fresh for a new client after a miss", async () => {
    const lookup = createSenderLookup();
    const before = client(async () => null);
    const after = client(async () => archived("gpt-5.5"));
    await lookup.resolve(before.api, "gone", []);
    expect(lookup.peek(after.api, "gone", [])).toBeUndefined();
    await expect(lookup.resolve(after.api, "gone", [])).resolves.toEqual({
      model: "gpt-5.5",
      provider: "codex",
    });
    expect(after.fetchAgent).toHaveBeenCalledTimes(1);
  });

  it("indexes a threads snapshot once across repeated lookups", () => {
    const lookup = createSenderLookup();
    const { api } = client(async () => null);
    let idReads = 0;
    const makeThread = (id: string) => ({
      get id() {
        idReads += 1;
        return id;
      },
      title: `Thread ${id}`,
      model: "gpt-5.5",
      provider: "codex",
    });
    const snapshot = [makeThread("a"), makeThread("b"), makeThread("c"), makeThread("d")];
    expect(lookup.peek(api, "d", snapshot)?.title).toBe("Thread d");
    expect(idReads).toBe(4);
    expect(lookup.peek(api, "a", snapshot)?.title).toBe("Thread a");
    expect(lookup.peek(api, "c", snapshot)?.title).toBe("Thread c");
    expect(lookup.peek(api, "missing", snapshot)).toBeUndefined();
    expect(idReads).toBe(4);
  });
});

describe("createSenderModel", () => {
  let dispose = () => {};

  afterEach(() => {
    dispose();
  });

  const setup = (api: SenderLookupClient, senderId: string, lookup = createSenderLookup()) => {
    const [id, setId] = createSignal<string | null>(senderId);
    const [threads, setThreads] = createSignal<typeof LIVE>([]);
    const model = createRoot((d) => {
      dispose = d;
      return createSenderModel(() => api, id, threads, lookup);
    });
    flush();
    return { model, setId, setThreads, lookup };
  };

  it("fills in an archived sender once its lookup lands", async () => {
    const reply = Promise.withResolvers<Agent>();
    const { api } = client(() => reply.promise);
    const { model } = setup(api, "gone");
    expect(model()).toBeNull();
    reply.resolve(archived("gpt-5.5"));
    await vi.waitFor(() => expect(model()).toEqual({ model: "gpt-5.5", provider: "codex" }));
  });

  it("names an archived sender and follows a live sender's rename", async () => {
    const { fetchAgent, api } = client(async () => archived("gpt-5.5", " Archived sender "));
    const { model, setId, setThreads } = setup(api, "gone");
    await vi.waitFor(() => expect(model()?.title).toBe("Archived sender"));
    setThreads(LIVE);
    flush();
    setId("live");
    flush();
    expect(model()?.title).toBe("Live sender");
    setThreads([{ ...must(LIVE[0]), title: "Renamed sender" }]);
    flush();
    expect(model()?.title).toBe("Renamed sender");
    setThreads([]);
    flush();
    expect(model()?.title).toBe("Renamed sender");
    expect(fetchAgent).toHaveBeenCalledTimes(1);
  });

  it("prefers a live sender and ignores a lookup for a sender it no longer shows", async () => {
    const reply = Promise.withResolvers<Agent>();
    const { fetchAgent, api } = client(() => reply.promise);
    const { model, setId, setThreads } = setup(api, "gone");
    setThreads(LIVE);
    flush();
    setId("live");
    flush();
    expect(model()).toEqual({ title: "Live sender", model: "claude-opus-5-5", provider: "claude" });
    reply.resolve(archived("gpt-5.5"));
    await reply.promise;
    await Promise.resolve();
    expect(model()).toEqual({ title: "Live sender", model: "claude-opus-5-5", provider: "claude" });
    expect(fetchAgent).toHaveBeenCalledTimes(1);
  });

  it("retries a failed lookup on a mounted row once the client reconnects", async () => {
    let down = true;
    const { fetchAgent, api } = client(async () => {
      if (down) throw new Error("Not connected");
      return archived("gpt-5.5");
    });
    const { model, lookup } = setup(api, "gone");
    await vi.waitFor(() => expect(fetchAgent).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(model()).toBeNull();
    down = false;
    lookup.reconnected(api);
    flush();
    await vi.waitFor(() => expect(model()).toEqual({ model: "gpt-5.5", provider: "codex" }));
    expect(fetchAgent).toHaveBeenCalledTimes(2);
  });

  it("stays a lettermark when the sender is unknown", async () => {
    const { fetchAgent, api } = client(async () => null);
    const { model } = setup(api, "missing");
    await vi.waitFor(() => expect(fetchAgent).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(model()).toBeNull();
  });

  it("isolates unrelated thread updates while propagating live sender updates", () => {
    const lookup = createSenderLookup();
    const peekSpy = vi.spyOn(lookup, "peek");
    const { fetchAgent, api } = client(async () => null);
    const other = { id: "other", title: "Other", model: "gpt-5.5", provider: "codex" };
    const [threads, setThreads] = createSignal<typeof LIVE>([must(LIVE[0]), other]);
    let observerRuns = 0;
    const model = createRoot((d) => {
      dispose = d;
      const result = createSenderModel(
        () => api,
        () => "live",
        threads,
        lookup,
      );
      createEffect(result, () => {
        observerRuns += 1;
      });
      return result;
    });
    flush();
    expect(model()).toEqual({
      title: "Live sender",
      model: "claude-opus-5-5",
      provider: "claude",
    });
    expect(observerRuns).toBe(1);
    const peeksAfterMount = peekSpy.mock.calls.length;

    const live0 = must(LIVE[0]);
    setThreads([live0, { ...other, title: "Other renamed" }]);
    flush();
    setThreads([{ ...other, title: "Other reordered" }, live0]);
    flush();
    setThreads([{ ...live0 }, { id: "third", title: "Third", model: "o4", provider: "codex" }]);
    flush();
    expect(peekSpy).toHaveBeenCalledTimes(peeksAfterMount);
    expect(observerRuns).toBe(1);

    setThreads([{ ...live0, title: "Renamed live" }, other]);
    flush();
    expect(model()).toEqual({
      title: "Renamed live",
      model: "claude-opus-5-5",
      provider: "claude",
    });
    expect(observerRuns).toBe(2);

    setThreads([{ ...live0, title: "Renamed live", model: "gpt-5.5", provider: "codex" }, other]);
    flush();
    expect(model()).toEqual({
      title: "Renamed live",
      model: "gpt-5.5",
      provider: "codex",
    });
    expect(observerRuns).toBe(3);

    setThreads([other]);
    flush();
    expect(model()).toEqual({
      title: "Renamed live",
      model: "gpt-5.5",
      provider: "codex",
    });
    expect(observerRuns).toBe(3);
    expect(fetchAgent).not.toHaveBeenCalled();
  });

  it("ignores unrelated thread updates for an archived sender and switches to live when it appears", async () => {
    const lookup = createSenderLookup();
    const peekSpy = vi.spyOn(lookup, "peek");
    const { fetchAgent, api } = client(async () => archived("gpt-5.5", "Archived"));
    const other = { id: "other", title: "Other", model: "claude-opus-5-5", provider: "claude" };
    const [threads, setThreads] = createSignal<typeof LIVE>([other]);
    let observerRuns = 0;
    const model = createRoot((d) => {
      dispose = d;
      const result = createSenderModel(
        () => api,
        () => "gone",
        threads,
        lookup,
      );
      createEffect(result, () => {
        observerRuns += 1;
      });
      return result;
    });
    flush();
    await vi.waitFor(() =>
      expect(model()).toEqual({ title: "Archived", model: "gpt-5.5", provider: "codex" }),
    );
    const peeksAfterResolve = peekSpy.mock.calls.length;
    const runsAfterResolve = observerRuns;

    setThreads([{ ...other, title: "Other updated" }]);
    flush();
    setThreads([other, { id: "third", title: "Third", model: "o4", provider: "codex" }]);
    flush();
    setThreads([]);
    flush();
    expect(peekSpy).toHaveBeenCalledTimes(peeksAfterResolve);
    expect(observerRuns).toBe(runsAfterResolve);
    expect(fetchAgent).toHaveBeenCalledTimes(1);

    setThreads([{ id: "gone", title: "Back live", model: "claude-opus-5-5", provider: "claude" }]);
    flush();
    expect(model()).toEqual({
      title: "Back live",
      model: "claude-opus-5-5",
      provider: "claude",
    });
    expect(observerRuns).toBe(runsAfterResolve + 1);
    expect(fetchAgent).toHaveBeenCalledTimes(1);
  });

  it("tracks distinct live senders that share identical metadata", () => {
    const { fetchAgent, api } = client(async () => null);
    const first = { id: "first", title: "Bot", model: "gpt-5.5", provider: "codex" };
    const second = { id: "second", title: "Bot", model: "gpt-5.5", provider: "codex" };
    const [id, setId] = createSignal<string | null>("first");
    const [threads, setThreads] = createSignal<typeof LIVE>([first, second]);
    const model = createRoot((d) => {
      dispose = d;
      return createSenderModel(() => api, id, threads, createSenderLookup());
    });
    flush();
    expect(model()).toEqual({ title: "Bot", model: "gpt-5.5", provider: "codex" });
    setId("second");
    flush();
    expect(model()).toEqual({ title: "Bot", model: "gpt-5.5", provider: "codex" });
    setThreads([first]);
    flush();
    expect(model()).toEqual({ title: "Bot", model: "gpt-5.5", provider: "codex" });
    expect(fetchAgent).not.toHaveBeenCalled();
  });
});
