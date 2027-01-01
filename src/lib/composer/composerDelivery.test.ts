import { HostRuntimeContext, defaultHostRuntime } from "../hostRuntime";
import { createComponent, createRoot, flush } from "solid-js";
import { asHostId } from "../daemon/hostRef";
import { DaemonConnectionError, DaemonRpcError } from "@ren/client/internal/daemon-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { imageAttachment, pdfUpload } from "../../test/attachments.fixtures";
import { createComposerDelivery, deliveryPlan, type DeliveryRequest } from "./composerDelivery";
import { EMPTY_DRAFT, type ThreadDraft } from "./composerDrafts";
import { collectConfirmedMessageIds, mergeOptimisticItems } from "../timeline/timelineReconcile";
import type { HarnessSelection } from "../harnesses/models";
import type { PromptRequest } from "./prompts";
import type { TransferPlan } from "./pendingHarnessSwitch";
import { must } from "../../test/assert";

const tick = () => new Promise<void>((r) => setTimeout(r));
const prompt = (id: string, provider: string, name: string) =>
  ({ id, provider, name, kind: "tool", input: {} }) as unknown as PromptRequest;
const codexSwitch = (patch: Partial<HarnessSelection> = {}): HarnessSelection => ({
  provider: "codex",
  modelId: "m1",
  thinkingOptionId: "low",
  permissionId: "auto",
  ...patch,
});
const planFor = (target: HarnessSelection, patch: Partial<TransferPlan> = {}): TransferPlan => ({
  target,
  issue: null,
  sameHarness: false,
  switchQueued: false,
  delivery: "send",
  ...patch,
});

let dispose = () => {};
afterEach(() => dispose());

function setup() {
  const drafts: Record<string, ThreadDraft> = {};
  let pendingHarnessSwitch: HarnessSelection | null = null;
  const ops = {
    optimistic: {
      startSend: vi.fn(),
      ackSend: vi.fn(),
      rejectSend: vi.fn(),
      confirmMessages: vi.fn(),
      startQueue: vi.fn(),
      ackQueue: vi.fn(),
      dismissQueue: vi.fn(),
      rejectQueue: vi.fn(),
    },
    updateDraft: vi.fn((id: string, fn: (c: ThreadDraft) => ThreadDraft) => {
      drafts[id] = fn(drafts[id] ?? EMPTY_DRAFT);
    }),
    setError: vi.fn(),
    clearCarriedOptions: vi.fn(() => {
      if (pendingHarnessSwitch)
        pendingHarnessSwitch = {
          ...pendingHarnessSwitch,
          providerOptions: null,
          carriesOptions: false,
        };
    }),
    clearPendingHarnessSwitch: vi.fn((_id: string, expected: HarnessSelection) => {
      if (pendingHarnessSwitch === expected) pendingHarnessSwitch = null;
    }),
    onHarnessSwitched: vi.fn(),
    onEngage: vi.fn(),
    onAccepted: vi.fn(),
    onRejected: vi.fn(),
  };
  const sends: PromiseWithResolvers<{ deliveryStatus?: string; messageId: string }>[] = [];
  const switches: PromiseWithResolvers<{ deliveryStatus?: "queued" }>[] = [];
  const client = {
    sendAgentMessage: vi.fn(() => {
      const d = Promise.withResolvers<{ deliveryStatus?: string; messageId: string }>();
      sends.push(d);
      return d.promise;
    }),
    switchAgentProvider: vi.fn(() => {
      const d = Promise.withResolvers<{ deliveryStatus?: "queued" }>();
      switches.push(d);
      return d.promise;
    }),
  };
  const delivery = createRoot((d) => {
    dispose = d;
    let result!: ReturnType<typeof createComposerDelivery>;
    const mount = createComponent(HostRuntimeContext, {
      value: { ...defaultHostRuntime, primaryHostId: () => asHostId("srv_mac") },
      get children() {
        result = createComposerDelivery(ops);
        return null;
      },
    }) as unknown as () => unknown;
    mount();
    return result;
  });
  const request = (patch: Partial<DeliveryRequest> = {}): DeliveryRequest => ({
    client: client as never,
    threadId: "a",
    mode: "send",
    draft: { ...EMPTY_DRAFT, text: "hello" },
    reading: false,
    plan: null,
    pendingHarnessSwitch: () => pendingHarnessSwitch,
    prompts: [],
    running: false,
    ...patch,
  });
  return {
    delivery,
    ops,
    client,
    drafts,
    sends,
    switches,
    request,
    switchTo: (n: HarnessSelection | null) => {
      pendingHarnessSwitch = n;
    },
    pendingHarnessSwitch: () => pendingHarnessSwitch,
  };
}

describe("composerDelivery contract", () => {
  it("combines previews and replaces the sent item with its acknowledged row", async () => {
    const t = setup();
    const image = imageAttachment();
    const upload = { ...image.uploaded!, id: "upload_2", path: "/uploads/second.png" };
    const draft = {
      ...EMPTY_DRAFT,
      text: "look",
      images: [image],
      attachments: [upload, pdfUpload()],
    };
    const send = t.delivery.deliver(t.request({ draft }));
    const { id, item } = t.ops.optimistic.startSend.mock.calls[0]![0];
    must(t.sends[0]).resolve({ messageId: "server" });
    await send;
    expect(t.ops.optimistic.ackSend).toHaveBeenCalledWith("a", id);
    expect(item).toMatchObject({
      type: "user_message",
      key: `user:${id}`,
      messageId: id,
      clientMessageId: id,
      images: [{ path: image.previewUrl }, { path: upload.path }],
      files: [{ fileName: "spec.pdf" }],
    });
    const echo = {
      type: "user_message" as const,
      text: item.text,
      key: "user:server",
      messageId: "server",
      clientMessageId: id,
    };
    expect(mergeOptimisticItems([echo], [{ id, item }])).toEqual([echo]);
  });

  it("rebases remote sends and queued switches without changing the displayed or rejected draft", async () => {
    const t = setup();
    const threadId = "srv_mini:thread";
    const draft = {
      ...EMPTY_DRAFT,
      text: "@home @mini @gpu `[@sample](thread://c57a)`",
      mentions: [
        { start: 0, end: 5, label: "home", threadId: "c57a" },
        { start: 6, end: 11, label: "mini", threadId: "srv_mini:8c17" },
        { start: 12, end: 16, label: "gpu", threadId: "srv_gpu:9999" },
      ],
    };
    const shown =
      "[@home](thread://c57a) [@mini](thread://srv_mini:8c17) [@gpu](thread://srv_gpu:9999) `[@sample](thread://c57a)`";
    const wire =
      "[@home](thread://srv_mac:c57a) [@mini](thread://8c17) [@gpu](thread://srv_gpu:9999) `[@sample](thread://c57a)`";
    const send = t.delivery.deliver(t.request({ threadId, draft }));
    expect(t.client.sendAgentMessage).toHaveBeenCalledWith(threadId, wire, expect.anything());
    expect(t.ops.optimistic.startSend.mock.calls[0]?.[0].item.text).toBe(shown);
    must(t.sends[0]).reject(new Error("offline"));
    await send;
    expect(t.drafts[threadId]).toMatchObject({ text: draft.text, mentions: draft.mentions });
    const queue = t.delivery.deliver(
      t.request({ threadId, draft, plan: planFor(codexSwitch(), { delivery: "queue" }) }),
    );
    expect(t.client.switchAgentProvider).toHaveBeenCalledWith(
      threadId,
      expect.objectContaining({ text: wire }),
    );
    expect(t.ops.optimistic.startQueue.mock.calls[0]?.[0].text).toBe(shown);
    must(t.switches[0]).resolve({ deliveryStatus: "queued" });
    await queue;
  });

  it("drops the pending switch plan on pending prompt, steers without consuming switch, then runs switch on next send", async () => {
    const t = setup();
    const target = codexSwitch({ providerOptions: { fast: true }, carriesOptions: true });
    expect(deliveryPlan(planFor(target), [prompt("p", "claude", "Bash")])).toBeNull();
    t.switchTo(target);

    const steer = t.delivery.deliver(
      t.request({
        plan: planFor(target),
        prompts: [prompt("a", "codex", "request_user_input_async"), prompt("b", "claude", "Bash")],
        running: true,
      }),
    );
    expect(t.client.switchAgentProvider).not.toHaveBeenCalled();
    expect(t.client.sendAgentMessage).toHaveBeenCalledWith(
      "a",
      "hello",
      expect.objectContaining({ activeTurnBehavior: "steer" }),
    );
    must(t.sends[0]).resolve({ messageId: "srv-1" });
    await steer;
    expect(t.pendingHarnessSwitch()).toBe(target);

    const next = t.delivery.deliver(
      t.request({ draft: { ...EMPTY_DRAFT, text: "again" }, plan: planFor(target) }),
    );
    flush();
    const patched = t.pendingHarnessSwitch();
    expect(t.delivery.sendState("a")).toBe("switch");
    must(t.switches[0]).resolve({});
    await next;
    flush();
    expect(t.ops.clearPendingHarnessSwitch).toHaveBeenCalledWith("a", patched);
    expect(t.pendingHarnessSwitch()).toBeNull();
    expect(t.delivery.sendState("a")).toBe("idle");
  });

  it("steers with an ordinary send, waits with a queued one, and leaves a harness switch alone", async () => {
    const t = setup();
    const wire = { messageId: expect.any(String) };
    for (const running of [true, false]) {
      const send = t.delivery.deliver(t.request({ running }));
      expect(t.client.sendAgentMessage).toHaveBeenLastCalledWith("a", "hello", {
        ...wire,
        activeTurnBehavior: "steer",
      });
      t.sends.at(-1)!.resolve({ messageId: "srv" });
      await send;
    }

    const queued = t.delivery.deliver(t.request({ mode: "queue", running: true }));
    expect(t.client.sendAgentMessage).toHaveBeenLastCalledWith("a", "hello", {
      ...wire,
      activeTurnBehavior: "queue",
    });
    t.sends.at(-1)!.resolve({ deliveryStatus: "queued", messageId: "srv-q" });
    await queued;

    const switched = t.delivery.deliver(t.request({ plan: planFor(codexSwitch()) }));
    expect(t.client.switchAgentProvider).toHaveBeenCalledWith(
      "a",
      expect.not.objectContaining({ activeTurnBehavior: expect.anything() }),
    );
    must(t.switches[0]).resolve({});
    await switched;
  });

  it("carries image uploads and files through a harness switch", async () => {
    const t = setup();
    const target = codexSwitch();
    t.switchTo(target);
    const shot = imageAttachment();
    const pdf = pdfUpload();
    const send = t.delivery.deliver(
      t.request({
        draft: { ...EMPTY_DRAFT, text: "look", images: [shot], attachments: [pdf] },
        plan: planFor(target),
      }),
    );
    expect(t.client.switchAgentProvider).toHaveBeenCalledWith(
      "a",
      expect.objectContaining({
        provider: "codex",
        text: "look",
        attachments: [shot.uploaded, pdf],
      }),
    );
    expect(t.client.switchAgentProvider).not.toHaveBeenCalledWith(
      "a",
      expect.objectContaining({ images: expect.anything() }),
    );
    must(t.switches[0]).resolve({});
    await send;
  });

  it("blocks invalid sends, isolates per-thread sendState, and handles queued vs direct acks", async () => {
    const t = setup();
    await t.delivery.deliver(t.request({ reading: true }));
    await t.delivery.deliver(t.request({ draft: { ...EMPTY_DRAFT, text: "   " } }));
    const broken = codexSwitch();
    t.switchTo(broken);
    await t.delivery.deliver(t.request({ plan: planFor(broken, { issue: "model" }) }));
    expect(t.client.sendAgentMessage).not.toHaveBeenCalled();
    t.switchTo(null);

    const s1 = t.delivery.deliver(t.request({ running: true }));
    flush();
    await t.delivery.deliver(t.request({ draft: { ...EMPTY_DRAFT, text: "dup" } }));
    const s2 = t.delivery.deliver(t.request({ threadId: "b", mode: "queue" }));
    flush();
    expect(t.client.sendAgentMessage).toHaveBeenCalledTimes(2);
    expect(t.delivery.sendState("a")).toBe("ordinary");
    must(t.sends[0]).resolve({ deliveryStatus: "queued", messageId: "srv-q" });
    must(t.sends[1]).resolve({ messageId: "srv-b" });
    await Promise.all([s1, s2]);
    flush();
    expect(t.ops.optimistic.ackQueue).toHaveBeenCalledOnce();
    expect(t.ops.optimistic.dismissQueue).toHaveBeenCalledOnce();
    expect(t.delivery.sendState("a")).toBe("idle");
  });

  it("restores rejected sends with ren nouns or beside newer drafts", async () => {
    const t = setup();
    const m = { start: 5, end: 11, label: "Alpha", threadId: "x1" };
    const f1 = t.delivery.deliver(
      t.request({ draft: { ...EMPTY_DRAFT, text: " ask @Alpha ", mentions: [m] } }),
    );
    must(t.sends[0]).reject(new Error("The agent is gone requestType=send code=404"));
    await f1;
    expect(t.drafts.a).toMatchObject({
      text: "ask @Alpha",
      mentions: [{ ...m, start: 4, end: 10 }],
      error: "The thread is gone",
      failedSends: [],
    });

    const f2 = t.delivery.deliver(t.request({ draft: { ...EMPTY_DRAFT, text: "retry" } }));
    t.drafts.a = { ...must(t.drafts.a), text: "newer" };
    must(t.sends[1]).reject(
      new DaemonRpcError({
        requestId: "r1",
        error: "",
        requestType: "send_agent_message_request",
        code: "timeout",
      }),
    );
    await f2;
    await tick();
    expect(t.drafts.a).toMatchObject({
      text: "newer",
      error: "Couldn't send message.",
      failedSends: [{ text: "retry" }],
    });
  });

  it("rejects overlapping continuations and reports send failures without touching newer drafts", async () => {
    const t = setup();
    const { client } = t.request();
    const { sendText } = t.delivery;
    t.drafts.a = { ...EMPTY_DRAFT, text: "editing" };
    const tx = sendText(client, "a", "continue");
    const id = t.ops.optimistic.startSend.mock.calls[0]![0].id;
    expect(t.client.sendAgentMessage).toHaveBeenCalledWith("a", "continue", {
      messageId: id,
      activeTurnBehavior: "steer",
    });
    expect(t.ops.onEngage).toHaveBeenCalledWith("a");
    expect(t.delivery.sendState("a")).toBe("idle");
    await expect(sendText(client, "a", "continue")).rejects.toThrow("already sending");
    expect(t.client.sendAgentMessage).toHaveBeenCalledOnce();
    const newer = { ...EMPTY_DRAFT, text: "newer" };
    t.drafts.a = newer;
    must(t.sends[0]).reject(new Error("The agent is gone requestType=send code=404"));
    await expect(tx).rejects.toThrow("The thread is gone");
    expect(t.ops.optimistic.rejectSend).toHaveBeenCalledWith("a", id);
    expect(t.drafts.a).toBe(newer);
    expect(t.ops.updateDraft).not.toHaveBeenCalled();
    expect(t.ops.onRejected).not.toHaveBeenCalled();
    expect(t.ops.onAccepted).not.toHaveBeenCalled();

    const retry = sendText(client, "a", "continue");
    must(t.sends[1]).resolve({ messageId: "m1" });
    await retry;
    expect(t.ops.optimistic.ackSend).toHaveBeenCalledOnce();
  });

  it("reconciles queued continuations independently of editor sends and other threads", async () => {
    const t = setup();
    const { client } = t.request();
    const editor = t.delivery.deliver(t.request());
    const tx = t.delivery.sendText(client, "a", "continue");
    const other = t.delivery.sendText(client, "b", "continue");
    const id = t.ops.optimistic.startSend.mock.calls[1]![0].id;
    must(t.sends[1]).resolve({ messageId: "server", deliveryStatus: "queued" });
    await tx;
    expect(t.ops.optimistic.confirmMessages).toHaveBeenCalledWith("a", [id]);
    const queued = expect.objectContaining({ threadId: "a", id, text: "continue" });
    expect(t.ops.optimistic.startQueue).toHaveBeenCalledWith(queued);
    expect(t.ops.optimistic.ackQueue).toHaveBeenCalledWith(queued);
    expect(t.ops.optimistic.ackSend).not.toHaveBeenCalled();
    expect(t.delivery.sendState("a")).toBe("ordinary");
    must(t.sends[0]).resolve({ messageId: "editor" });
    must(t.sends[2]).resolve({ messageId: "other" });
    await Promise.all([editor, other]);
  });

  it("tracks rejected messageId only for ambiguous transport/unknown outcomes and always releases sendState", async () => {
    const t = setup();
    const delivery = t.delivery.deliver(
      t.request({ draft: { ...EMPTY_DRAFT, text: "2 kurumafu" } }),
    );
    flush();
    const sentArgs = t.client.sendAgentMessage.mock.calls[0] as unknown as [
      string,
      string,
      { messageId: string },
    ];
    const sentId = sentArgs[2].messageId;
    expect(t.delivery.sendState("a")).toBe("ordinary");

    must(t.sends[0]).reject(
      new DaemonConnectionError("Transport closed (code 1006)", "DAEMON_CONNECTION_LOST"),
    );
    await delivery;
    flush();
    expect(t.delivery.sendState("a")).toBe("idle");
    expect(t.drafts.a).toMatchObject({
      text: "2 kurumafu",
      error: "Connection to ren server was lost.",
      failedSends: [],
      rejectedSend: { messageId: sentId, restoredIntoDraft: true },
    });

    const next = t.delivery.deliver(t.request({ draft: must(t.drafts.a) }));
    flush();
    expect(must(t.drafts.a).rejectedSend).toBeNull();
    must(t.sends[1]).reject(new Error("agent_request_outcome_unknown"));
    await next;
    flush();
    expect(t.delivery.sendState("a")).toBe("idle");
    expect(t.drafts.a).toMatchObject({
      text: "2 kurumafu",
      error: "agent_request_outcome_unknown",
      failedSends: [],
      rejectedSend: null,
    });

    expect(
      collectConfirmedMessageIds([
        {
          key: "u0",
          type: "user_message",
          text: "",
          clientMessageId: "m-rej-frame1",
          rejected: true,
        },
        { key: "u1", type: "user_message", text: "", clientMessageId: "m-ok", messageId: "m-ok" },
        { key: "a1", type: "assistant_message", text: "done" },
        { key: "u2", type: "user_message", text: "", clientMessageId: "m-rej", messageId: "m-rej" },
        {
          key: "a2",
          type: "assistant_message",
          text: "[System Error] Invalid request: missing field `text`",
        },
        { key: "u3", type: "user_message", text: "", clientMessageId: "m-err", messageId: "m-err" },
        { key: "e1", type: "error", text: "provider rejected" },
      ]),
    ).toEqual(["m-ok"]);
  });
});
