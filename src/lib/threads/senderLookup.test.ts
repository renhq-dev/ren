import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSenderLookup, createSenderModel, type SenderLookupClient } from "./senderLookup";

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
    expect(lookup.generation()).toBe(0);
  });

  it("starts fresh for a new client", async () => {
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
    setId("live");
    expect(model()?.title).toBe("Live sender");
    setThreads([{ ...LIVE[0], title: "Renamed sender" }]);
    expect(model()?.title).toBe("Renamed sender");
    setThreads([]);
    expect(model()?.title).toBe("Renamed sender");
    expect(fetchAgent).toHaveBeenCalledTimes(1);
  });

  it("prefers a live sender and ignores a lookup for a sender it no longer shows", async () => {
    const reply = Promise.withResolvers<Agent>();
    const { fetchAgent, api } = client(() => reply.promise);
    const { model, setId, setThreads } = setup(api, "gone");
    setThreads(LIVE);
    setId("live");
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
});
