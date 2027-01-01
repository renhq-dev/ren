import { HostRuntimeContext, defaultHostRuntime } from "../hostRuntime";
import { hydrateDraftFromWireText } from "./mentionWire";
import { DaemonRpcError } from "@ren/client/internal/daemon-client";
import { createComponent, createRoot } from "solid-js";
import { asHostId } from "../daemon/hostRef";
import { describe, expect, it, vi } from "vitest";
import {
  collectSentPrompts,
  createPromptHistory,
  createPromptRecall,
  type RecallKey,
} from "./promptRecall";
import { must } from "../../test/assert";

const SENT = ["Newest prompt", "Middle\nprompt\nspans lines", "Oldest prompt"];
const press = (key: string, mod: Partial<Omit<RecallKey, "key">> = {}): RecallKey => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...mod,
});

function composer(sent: readonly string[] = SENT) {
  const recall = createPromptRecall<{ text: string }>();
  const readAt = vi.fn((i: number) => (sent[i] === undefined ? undefined : { text: sent[i] }));
  let text = "";
  let caret = 0;
  let end = 0;
  const write = (next: string, at = next.length) => {
    text = next;
    caret = at;
    end = at;
    recall.noteEdit();
  };
  const key = (name: string, mod?: Partial<Omit<RecallKey, "key">>) => {
    const step = recall.handleKey(
      press(name, mod),
      { text, selectionStart: caret, selectionEnd: end },
      readAt,
    );
    if (step) {
      recall.beginApply();
      try {
        write(step.entry?.text ?? "");
      } finally {
        recall.endApply();
      }
    }
    return step;
  };
  return {
    recall,
    readAt,
    type: write,
    key,
    text: () => text,
    move: (at: number) => {
      caret = at;
      end = at;
    },
    select: (s: number, e: number) => {
      caret = s;
      end = e;
    },
  };
}

describe("promptRecall contract", () => {
  it("walks older/newer, clears past newest, and respects multiline caret boundaries", () => {
    const c = composer();
    expect(c.key("ArrowDown")).toBeNull();
    expect(c.key("ArrowUp")).toEqual({ index: 0, entry: { text: "Newest prompt" } });
    expect(c.key("ArrowDown")).toEqual({ index: null, entry: null });
    expect(c.key("ArrowUp")).toEqual({ index: 0, entry: { text: "Newest prompt" } });
    c.move(0);
    expect(c.key("ArrowUp")?.entry?.text).toBe(SENT[1]);
    c.move(must(SENT[1]).indexOf("prompt"));
    expect(c.key("ArrowUp")).toBeNull();
    expect(c.key("ArrowDown")).toBeNull();
    c.move(3);
    expect(c.key("ArrowUp")?.entry?.text).toBe("Oldest prompt");
    c.move(0);
    expect(c.key("ArrowUp")).toBeNull();
  });

  it("disengages on edits, ignores modifiers/IME/selection, and resets cleanly", () => {
    const c = composer();
    for (const mod of [
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { shiftKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      expect(c.key("ArrowUp", mod)).toBeNull();
    }
    c.key("ArrowUp");
    c.select(0, 6);
    expect(c.key("ArrowDown")).toBeNull();
    c.type("Newest prompt!");
    c.type("Newest prompt");
    c.move(0);
    expect(c.key("ArrowUp")).toBeNull();
    c.type("");
    expect(c.key("ArrowUp")?.index).toBe(0);
    c.recall.reset();
    expect(c.key("ArrowUp")).toBeNull();
  });

  it("collects user messages newest first, drops PR watch wakes, and dedupes consecutive repeats", () => {
    expect(
      collectSentPrompts([
        { type: "user_message", text: "see @Plan (a-1)" },
        { type: "user_message", text: "PR watch pw_a:", messageId: "pr-watch:pw_a:1" },
        { type: "assistant_message", text: "reply" },
        { type: "user_message", text: "retry" },
        { type: "user_message", text: "   " },
        { type: "user_message", text: "retry" },
        { type: "user_message", text: "see @Plan (b-2)" },
      ]).map((item) => item.text),
    ).toEqual(["see @Plan (b-2)", "retry", "see @Plan (a-1)"]);
  });
});

describe("prompt history", () => {
  const local = () => ({
    epoch: "ep",
    version: "ep:10",
    items: [{ key: "ten", type: "user_message" as const, text: "recent", seqStart: 10 }],
    beforeSeq: 10,
    connection: "1:0",
    client: { fetchAgentPrompts: vi.fn() },
  });
  const historyFor = (source: Parameters<typeof createPromptHistory>[0]) =>
    createRoot((dispose) => {
      const read = createPromptHistory(source);
      dispose();
      return read;
    });

  it("projects confirmed and paged remote prompts into the draft frame, keeping optimistic IDs", async () => {
    const source = local();
    const id = "deadbeef-cafe-4000-8000-000000000002";
    const wire = "[@Home](thread://srv_mac:" + id + ") [@Peer](thread://b)";
    const draft = "[@Home](thread://" + id + ") [@Peer](thread://srv_mini:b)";
    source.items[0]!.text = wire;
    source.client.fetchAgentPrompts.mockResolvedValueOnce({
      epoch: "ep",
      prompts: [{ seqStart: 9, text: `older ${wire}` }],
      hasOlder: false,
      nextBeforeSeq: null,
    });
    const pending = { key: "sending", type: "user_message" as const, text: `next ${draft}` };
    let read!: ReturnType<typeof createPromptHistory>;
    createRoot((dispose) => {
      const mount = createComponent(HostRuntimeContext, {
        value: { ...defaultHostRuntime, primaryHostId: () => asHostId("srv_mac") },
        get children() {
          read = createPromptHistory(() => ({ ...source, items: [...source.items, pending] }));
          return null;
        },
      }) as unknown as () => unknown;
      mount();
      dispose();
    });
    expect(await read("srv_mini:thread", 2)?.pending).toBe(true);
    const prompts = read("srv_mini:thread", 2)!.prompts;
    expect(prompts[0]).toEqual({ text: "next " + draft });
    for (const prompt of prompts.slice(1)) {
      const restored = hydrateDraftFromWireText(
        prompt.text,
        [{ id: "srv_mini:" + id }, { id: "srv_mini:b" }],
        prompt.origin,
      );
      expect(restored.bindings.map((binding) => binding.threadId)).toEqual([id, "srv_mini:b"]);
    }
    expect(prompts.map((p) => p.text)).toEqual(["next " + draft, wire, "older " + wire]);
    pending.text = wire;
    expect(read("srv_mini:thread", 1)?.prompts[1]?.origin?.sourceHostId).toBe("srv_mini");
  });

  it("prefetches once and walks filtered pages across the local seam without shifting indices", async () => {
    const source = local();
    source.items.push({ key: "sending", type: "user_message", text: "optimistic", seqStart: 11 });
    const fetch = source.client.fetchAgentPrompts;
    fetch
      .mockResolvedValueOnce({
        epoch: "ep",
        prompts: [
          { seqStart: 9, text: "recent" },
          { seqStart: 8, text: " " },
          { seqStart: 7, text: "wake", messageId: "pr-watch:pw_a:1" },
        ],
        hasOlder: true,
        nextBeforeSeq: 7,
      })
      .mockResolvedValueOnce({
        epoch: "ep",
        prompts: [
          { seqStart: 6, text: "old" },
          { seqStart: 4, text: "recent" },
        ],
        hasOlder: false,
        nextBeforeSeq: null,
      });
    const read = historyFor(() => source);
    expect(fetch).not.toHaveBeenCalled();
    expect(read("srv:one", 0)?.prompts.map((item) => item.text)).toEqual(["optimistic", "recent"]);
    expect(fetch).toHaveBeenCalledWith({ agentId: "srv:one", beforeSeq: 10 });
    const boundary = read("srv:one", 2);
    expect(read("srv:one", 2)?.pending).toBe(boundary?.pending);
    expect(await boundary?.pending).toBe(true);
    expect(await read("srv:one", 2)?.pending).toBe(true);
    expect(fetch).toHaveBeenLastCalledWith({ agentId: "srv:one", beforeSeq: 7 });
    expect(read("srv:one", 2)?.prompts.map((item) => item.text)).toEqual([
      "optimistic",
      "recent",
      "old",
      "recent",
    ]);
    source.beforeSeq = 6;
    source.items.unshift({ key: "six", type: "user_message", text: "old", seqStart: 6 });
    expect(read("srv:one", 3)?.prompts.map((item) => item.text)).toEqual([
      "optimistic",
      "recent",
      "old",
      "recent",
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("discards stale responses, mismatched epochs and cached pages after a rewind", async () => {
    const source = local();
    const read = historyFor(() => source);
    source.client.fetchAgentPrompts.mockResolvedValue({
      epoch: "ep",
      prompts: [{ seqStart: 8, text: "old" }],
      hasOlder: false,
      nextBeforeSeq: null,
    });
    const stale = read("one", 1);
    source.version = "ep:11";
    expect(await stale?.pending).toBe(false);
    expect(await read("one", 1)?.pending).toBe(true);
    expect(read("one", 1)?.prompts.map((item) => item.text)).toEqual(["recent", "old"]);
    source.version = "replacement:9";
    source.epoch = "replacement";
    const reset = read("one", 1);
    expect(reset?.prompts.map((item) => item.text)).toEqual(["recent"]);
    expect(await reset?.pending).toBe(false);
  });

  it("resumes the latest empty-history request after a client change even if the old page is pending", async () => {
    const source = local();
    source.items = [];
    const read = historyFor(() => source);
    const recall = createPromptRecall();
    const input = { text: "", selectionStart: 0, selectionEnd: 0 };
    const old = Promise.withResolvers<unknown>();
    source.client.fetchAgentPrompts.mockReturnValue(old.promise);
    const first = read("srv:one", 0)!.pending!;
    const resume = vi.fn();
    recall.waitForPage(first, input, resume);
    const page = {
      epoch: "ep",
      prompts: [{ seqStart: 8, text: "fresh" }],
      hasOlder: false,
      nextBeforeSeq: null,
    };
    source.client = { fetchAgentPrompts: vi.fn().mockResolvedValue(page) };
    const second = read("srv:one", 0)!.pending!;
    expect(second).not.toBe(first);
    recall.waitForPage(second, { ...input }, resume);
    await second;
    expect(resume).toHaveBeenCalledOnce();
    old.resolve({ ...page, prompts: [{ seqStart: 8, text: "stale" }] });
    expect(await first).toBe(false);
    expect(read("srv:one", 0)?.prompts.map((item) => item.text)).toEqual(["fresh"]);
    expect(resume).toHaveBeenCalledOnce();
  });

  it("uses local prompts offline and stops retrying an unsupported peer until reconnect", async () => {
    const source = local();
    let online = false;
    const read = historyFor(() => ({ ...source, client: online ? source.client : null }));
    const fetch = source.client.fetchAgentPrompts
      .mockRejectedValueOnce(
        new DaemonRpcError({ requestId: "r", error: "Unknown request", code: "unknown_schema" }),
      )
      .mockResolvedValueOnce({
        epoch: "ep",
        prompts: [{ seqStart: 1, text: "older" }],
        hasOlder: false,
        nextBeforeSeq: null,
      });
    expect(read("one", 0)?.prompts.map((item) => item.text)).toEqual(["recent"]);
    expect(fetch).not.toHaveBeenCalled();
    online = true;
    expect(await read("one", 1)?.pending).toBe(false);
    expect(read("two", 1)?.pending).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    source.connection = "1:1";
    expect(await read("one", 1)?.pending).toBe(true);
    expect(read("one", 1)?.prompts.at(-1)?.text).toBe("older");
  });

  it("keeps healthy threads available after a thread error or timeout", async () => {
    const source = local();
    const read = historyFor(() => source);
    source.client.fetchAgentPrompts
      .mockRejectedValueOnce(new Error("Unknown agent"))
      .mockRejectedValueOnce(new Error("Timeout"))
      .mockResolvedValueOnce({
        epoch: "ep",
        prompts: [{ seqStart: 2, text: "older" }],
        hasOlder: false,
        nextBeforeSeq: null,
      });
    expect(await read("deleted", 1)?.pending).toBe(false);
    expect(await read("healthy", 1)?.pending).toBe(false);
    expect(await read("healthy", 1)?.pending).toBe(true);
    expect(read("healthy", 1)?.prompts.map((item) => item.text)).toEqual(["recent", "older"]);
  });
});
