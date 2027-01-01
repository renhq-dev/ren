import { HostRuntimeContext, defaultHostRuntime } from "../hostRuntime";
import {
  createComponent,
  createEffect,
  createRenderEffect,
  createRoot,
  createSignal,
  flush,
} from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asHostId, type HostId } from "../daemon/hostRef";
import { createComposerDelivery } from "./composerDelivery";
import {
  appendDraftText,
  createComposerDrafts,
  EMPTY_DRAFT,
  joinDrafts,
  parseSavedDrafts,
  reconcileConfirmedSend,
  restoreFailedSend,
  restoreRejectedSend,
  serializeDrafts,
  trimWithMentions,
  type NewThreadDraftSource,
  type ThreadDraft,
} from "./composerDrafts";
import { serializeMentionsForWire, type DraftMentionBinding } from "./mentions";
import { attachFiles, attachImages, settleUpload } from "./fileAttachments";
import type * as FileAttachmentsModule from "./fileAttachments";
import type { ImageAttachment } from "./images";
import type { QueueAttachment } from "./queue";
import { must } from "../../test/assert";

vi.mock("./fileAttachments", async (importOriginal) => ({
  ...(await importOriginal<typeof FileAttachmentsModule>()),
  attachFiles: vi.fn(async () => {}),
  attachImages: vi.fn(),
}));

const alpha = { start: 4, end: 10, label: "Alpha", threadId: "a1" };
const beta = { start: 10, end: 15, label: "Beta", threadId: "b1" };
const file = (id: string, fileName: string, mimeType: string) =>
  ({
    type: "uploaded_file",
    id,
    fileName,
    mimeType,
    size: 1,
    path: `/u/${id}`,
  }) as unknown as QueueAttachment;
const report = file("f1", "report.pdf", "application/pdf");
const notes = file("f2", "notes.txt", "text/plain");
const image = (id: string) => ({ id, uploaded: { id } }) as unknown as ImageAttachment;
const png = () => new File(["x"], "shot.png", { type: "image/png" });
const tick = () => new Promise<void>((r) => setTimeout(r));

let dispose = () => {};
afterEach(() => {
  dispose();
  dispose = () => {};
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(attachImages).mockReset();
});

function setup(threads: string[] = [], initialPrimary?: HostId | null) {
  const reads: { previewed: () => void; done: PromiseWithResolvers<void> }[] = [];
  vi.mocked(attachImages).mockImplementation((_c, _f, _t, onPreviewed) => {
    const done = Promise.withResolvers<void>();
    reads.push({ previewed: onPreviewed ?? (() => {}), done });
    return done.promise;
  });
  const sends: PromiseWithResolvers<{ messageId: string }>[] = [];
  const client = {
    sendAgentMessage: vi.fn(() => {
      const d = Promise.withResolvers<{ messageId: string }>();
      sends.push(d);
      return d.promise;
    }),
    switchAgentProvider: vi.fn(),
    respondToPermission: vi.fn(),
    cancelAgent: vi.fn<(id: string) => Promise<void>>(),
  };
  const out = createRoot((d) => {
    dispose = d;
    const [threadId, setThreadId] = createSignal<string | null>("a");
    const [draft, setDraft] = createSignal<NewThreadDraftSource | null>(null);
    const [primary, setPrimary] = createSignal<HostId | null>(initialPrimary ?? null);
    const build = () => {
      const drafts = createComposerDrafts({
        threadId,
        draft,
        threads: () => threads.map((id) => ({ id })) as never,
        client: () => client as never,
        creating: () => false,
      });
      const delivery = createComposerDelivery({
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
        updateDraft: drafts.update,
        setError: drafts.setError,
        clearCarriedOptions: vi.fn(),
        clearPendingHarnessSwitch: vi.fn(),
        onHarnessSwitched: vi.fn(),
        onEngage: vi.fn(),
        onAccepted: vi.fn(),
        onRejected: vi.fn(),
      });
      return { drafts, delivery };
    };
    let created!: ReturnType<typeof build>;
    if (initialPrimary !== undefined) {
      const mount = createComponent(HostRuntimeContext, {
        value: { ...defaultHostRuntime, primaryHostId: primary },
        get children() {
          created = build();
          return null;
        },
      }) as unknown as () => unknown;
      createRenderEffect(mount, () => {});
    } else {
      created = build();
    }
    const { drafts, delivery } = created;
    const send = (id: string) =>
      delivery.deliver({
        client: client,
        threadId: id,
        mode: "send",
        draft: drafts.snapshot(id),
        reading: drafts.readingFor(id),
        plan: null,
        pendingHarnessSwitch: () => null,
        prompts: [],
        running: false,
      });
    const wrap =
      <T>(setter: (v: T) => void) =>
      (v: T) => {
        setter(v);
        flush();
      };
    return {
      client,
      drafts,
      send,
      sends,
      reads,
      setThreadId: wrap(setThreadId),
      setPrimary: wrap(setPrimary),
      setDraft: (
        next:
          | NewThreadDraftSource
          | null
          | ((prev: NewThreadDraftSource | null) => NewThreadDraftSource | null),
      ) => {
        setDraft(next);
        flush();
      },
    };
  });
  flush();
  return out;
}

describe("composerDrafts contract", () => {
  it("keeps attachment consumers idle during text edits", () => {
    const { drafts } = setup();
    const readFiles = vi.fn(() => [drafts.images(), drafts.attachments()]);
    const stop = createRoot((dispose) => {
      createRenderEffect(readFiles, () => {});
      return dispose;
    });
    flush();
    readFiles.mockClear();
    for (const text of ["a", "ab", "abc"]) {
      drafts.commitText(text, []);
      flush();
    }
    expect(drafts.text()).toBe("abc");
    expect(readFiles).not.toHaveBeenCalled();
    drafts.update("a", (cur) => ({ ...cur, attachments: [report] }));
    flush();
    expect(readFiles).toHaveBeenCalledOnce();
    stop();
  });

  it("joins drafts shifting mentions, restores failed sends ahead of newer drafts, and treats uploads as newer content", () => {
    expect(
      joinDrafts(
        { text: "  ask @Alpha ", mentions: [{ ...alpha, start: 6, end: 12 }] },
        { text: "then @Beta", mentions: [{ ...beta, start: 5, end: 10 }] },
      ),
    ).toEqual({
      text: "ask @Alpha\nthen @Beta",
      mentions: [alpha, { ...beta, start: 16, end: 21 }],
    });
    expect(
      restoreFailedSend({
        ...EMPTY_DRAFT,
        text: "then @Beta",
        mentions: [{ ...beta, start: 5, end: 10 }],
        images: [image("new")],
        attachments: [notes],
        failedSends: [
          {
            text: "ask @Alpha",
            mentions: [alpha],
            images: [image("old")],
            attachments: [report],
          },
        ],
      }),
    ).toMatchObject({
      text: "ask @Alpha\nthen @Beta",
      mentions: [alpha, { ...beta, start: 16, end: 21 }],
      images: [image("old"), image("new")],
      attachments: [report, notes],
      failedSends: [],
    });
    const sent = { text: "sent", mentions: [], images: [], attachments: [report] };
    expect(
      restoreRejectedSend(
        {
          ...EMPTY_DRAFT,
          attachments: [{ type: "upload", id: "u", fileName: "f", mimeType: "", size: 1 }],
        },
        sent,
        "boom",
      ),
    ).toMatchObject({ text: "", error: "boom", failedSends: [sent] });
  });

  it("keeps restored files ahead of trailing uploads and ignores cancelled completions on send", async () => {
    const t = setup();
    const pending = (id: string) => ({
      type: "upload" as const,
      id,
      fileName: id,
      mimeType: "text/plain",
      size: 1,
    });
    const first = pending("first");
    const last = pending("last");
    const cancelled = pending("cancelled");
    t.drafts.update("a", (draft) => ({ ...draft, attachments: [first, report, last, cancelled] }));
    t.drafts.restoreMessage("a", { text: "edit", attachments: [report, notes] });
    flush();
    expect(t.drafts.attachments()).toEqual([first, report, notes, last, cancelled]);
    await t.send("a");
    expect(t.sends).toHaveLength(0);
    t.drafts.dropAttachment(cancelled);
    const a = file("a", "a.txt", "text/plain");
    const b = file("b", "b.txt", "text/plain");
    for (const [id, attachment] of [
      ["last", b],
      ["cancelled", report],
      ["first", a],
    ] as const) {
      t.drafts.update("a", (draft) => ({ ...draft, ...settleUpload(draft, id, { attachment }) }));
    }
    flush();
    const send = t.send("a");
    expect(t.client.sendAgentMessage).toHaveBeenCalledWith(
      "a",
      "edit",
      expect.objectContaining({ attachments: [a, report, notes, b] }),
    );
    must(t.sends[0]).resolve({ messageId: "sent" });
    await send;
  });

  it("reconciles confirmed messageIds without losing user edits or unrelated errors", () => {
    const sent = {
      text: "2 kurumafu large",
      mentions: [],
      images: [image("img-1")],
      attachments: [report],
      messageId: "m-1",
    };

    const restored = restoreRejectedSend(EMPTY_DRAFT, sent, "Transport closed (code 1006)");
    expect(restored.rejectedSend).toEqual({ messageId: "m-1", restoredIntoDraft: true });
    expect(reconcileConfirmedSend(restored, new Set(["other"]))).toBe(restored);
    expect(reconcileConfirmedSend(restored, new Set(["m-1"]))).toMatchObject({
      text: "",
      mentions: [],
      images: [],
      attachments: [],
      error: null,
      failedSends: [],
      rejectedSend: null,
    });

    const besideNewer = restoreRejectedSend(
      { ...EMPTY_DRAFT, text: "next prompt" },
      sent,
      "Transport closed (code 1006)",
    );
    expect(reconcileConfirmedSend(besideNewer, new Set(["m-1"]))).toMatchObject({
      text: "next prompt",
      error: null,
      failedSends: [],
      rejectedSend: null,
    });

    const t = setup();
    t.drafts.update("a", (cur) => restoreRejectedSend(cur, sent, "Transport closed (code 1006)"));
    t.drafts.commitText("2 kurumafu large plus egg", []);
    flush();
    expect(t.drafts.reconcileConfirmed("a", new Set(["m-1"]))).toBe(false);
    flush();
    expect(t.drafts.snapshot("a")).toMatchObject({
      text: "2 kurumafu large plus egg",
      error: null,
    });

    t.drafts.update("a", () =>
      restoreRejectedSend(EMPTY_DRAFT, sent, "Transport closed (code 1006)"),
    );
    flush();
    t.drafts.dropAttachment(report);
    flush();
    expect(t.drafts.reconcileConfirmed("a", new Set(["m-1"]))).toBe(true);
    flush();
    expect(t.drafts.snapshot("a")).toMatchObject({
      text: "2 kurumafu large",
      attachments: [],
      error: null,
      rejectedSend: null,
    });

    t.drafts.update("a", () =>
      restoreRejectedSend({ ...EMPTY_DRAFT, text: "typed" }, sent, "Transport closed (code 1006)"),
    );
    flush();
    t.drafts.setError("a", "thread is not running");
    flush();
    expect(t.drafts.reconcileConfirmed("a", new Set(["m-1"]))).toBe(true);
    flush();
    expect(t.drafts.snapshot("a")).toMatchObject({
      text: "typed",
      error: "thread is not running",
      failedSends: [],
    });

    vi.mocked(attachFiles).mockImplementationOnce(async (_c, _f, target) => {
      target.update((draft) => ({ ...draft, error: "File is too large" }));
    });
    t.drafts.update("a", () =>
      restoreRejectedSend(EMPTY_DRAFT, sent, "Transport closed (code 1006)"),
    );
    flush();
    t.drafts.addFiles([new File(["x"], "huge.pdf", { type: "application/pdf" })]);
    flush();
    expect(t.drafts.reconcileConfirmed("a", new Set(["m-1"]))).toBe(false);
    flush();
    expect(t.drafts.snapshot("a")).toMatchObject({
      text: "2 kurumafu large",
      error: "File is too large",
      rejectedSend: null,
    });
  });

  it("isolates drafts, image reads, failed sends, and stop errors across thread switches", async () => {
    const t = setup();
    t.drafts.commitText("ask @Alpha", [alpha]);
    t.drafts.update("a", (cur) => ({ ...cur, attachments: [report] }));
    flush();
    const sending = t.send("a");
    t.drafts.addFiles([png()]);
    flush();
    await t.send("a");
    expect(t.sends).toHaveLength(1);

    t.setThreadId("b");
    t.drafts.commitText("b draft", []);
    flush();
    const bSnap = t.drafts.snapshot("b");
    expect(t.drafts.reading()).toBe(false);

    t.setThreadId("a");
    t.drafts.commitText("then @Beta", [{ ...beta, start: 5, end: 10 }]);
    flush();
    must(t.reads[0]).done.resolve();
    must(t.sends[0]).reject(new Error("offline"));
    await sending;
    await tick();
    expect(t.drafts.snapshot("b")).toBe(bSnap);
    expect(t.drafts.restoreFailed()).toBe(true);
    flush();
    expect(t.drafts.text()).toBe("ask @Alpha\nthen @Beta");

    const cancel = Promise.withResolvers<void>();
    t.client.cancelAgent.mockReturnValueOnce(cancel.promise);
    const stopping = t.drafts.stopThread("a");
    flush();
    await t.drafts.stopThread("a");
    expect(t.client.cancelAgent).toHaveBeenCalledTimes(1);
    expect(t.drafts.isStopping("a")).toBe(true);
    t.setThreadId("b");
    cancel.reject(new Error("agent is not running"));
    await stopping;
    flush();
    expect(t.drafts.isStopping("a")).toBe(false);
    expect(t.drafts.error()).toBeNull();
    t.setThreadId("a");
    expect(t.drafts.error()).toBe("thread is not running");
  });

  it("normalizes saved self mentions when the primary identity arrives after reload", async () => {
    const id = "11111111-1111-4000-8000-000000000001";
    const raw = serializeDrafts(
      {
        a: {
          text: "@Home @Peer",
          mentions: [
            { start: 0, end: 5, label: "Home", threadId: id },
            { start: 6, end: 11, label: "Peer", threadId: "gpu:" + id },
          ],
        },
      },
      "srv_mac",
    );
    vi.stubGlobal("localStorage", { getItem: () => raw, removeItem: () => {} });
    const t = setup(["gpu:" + id], null);
    expect(t.drafts.snapshot("a").mentions[0]?.threadId).toBe("srv_mac:" + id);
    t.setPrimary(asHostId("srv_mac"));
    expect(t.drafts.snapshot("a").mentions.map((m) => m.threadId)).toEqual([id, "gpu:" + id]);
    const sent = t.send("a");
    expect(t.client.sendAgentMessage).toHaveBeenCalledWith(
      "a",
      "[@Home](thread://" + id + ") [@Peer](thread://gpu:" + id + ")",
      expect.anything(),
    );
    must(t.sends[0]).resolve({ messageId: "resent" });
    await sent;
  });

  it("restores a remote queue or rewind result to the primary frame before resending", async () => {
    const id = "srv_mini:thread";
    const home = "11111111-1111-4000-8000-000000000001";
    const peer = "22222222-2222-4000-8000-000000000002";
    const wire = `[@Home](thread://srv_mac:${home}) [@Mini](thread://${peer})`;
    const t = setup(["srv_mini:" + home], asHostId("srv_mac"));
    t.drafts.restoreMessage(id, { text: wire });
    flush();
    const restored = t.drafts.snapshot(id);
    expect(restored.text).toBe("@Home @Mini");
    expect(restored.mentions.map((mention) => mention.threadId)).toEqual([
      home,
      `srv_mini:${peer}`,
    ]);
    expect(serializeMentionsForWire(restored.text, restored.mentions)).toBe(
      `[@Home](thread://${home}) [@Mini](thread://srv_mini:${peer})`,
    );
    const sent = t.send(id);
    expect(t.client.sendAgentMessage).toHaveBeenCalledWith(id, wire, expect.anything());
    must(t.sends[0]).resolve({ messageId: "resent" });
    await sent;
  });

  it("routes new-thread draft files with their originating session id and merges queued messages", () => {
    const t = setup();
    t.drafts.update("a", (cur) => ({ ...cur, text: "Draft  " }));
    expect(t.drafts.restoreMessage("a", { text: "  Follow-up ", attachments: [] })).toEqual({
      selectFrom: 7,
    });
    flush();
    expect(t.drafts.text()).toBe("Draft\n\nFollow-up");

    const onUpdateFiles = vi.fn();
    t.setDraft({
      ...EMPTY_DRAFT,
      sessionId: 7,
      text: "",
      onTextChange: vi.fn(),
      onError: vi.fn(),
      onUpdateFiles,
      isUploadPending: () => false,
    });
    t.drafts.addFiles([png()]);
    flush();
    const [, , target] = must(vi.mocked(attachImages).mock.calls[0]);
    target.update((cur) => cur);
    expect(t.drafts.reading()).toBe(true);
    t.setDraft((draft) => ({ ...draft!, sessionId: 8 }));
    expect(t.drafts.reading()).toBe(false);
    t.drafts.addFiles([png()]);
    flush();
    must(t.reads[0]).previewed();
    flush();
    expect(t.drafts.reading()).toBe(true);
    must(t.reads[1]).previewed();
    flush();
    expect(t.drafts.reading()).toBe(false);
    expect(onUpdateFiles).toHaveBeenCalledWith(expect.any(Function), 7);
  });

  it("reads, edits and clears errors on whichever draft is active, leaving the other one alone", async () => {
    const t = setup();
    t.drafts.commitText("thread text", []);
    t.drafts.update("a", (cur) => ({ ...cur, error: "thread error" }));
    flush();
    const threadDraft = t.drafts.snapshot("a");

    const [draftText, setDraftText] = createSignal("new @Alpha");
    const [draftMentions, setDraftMentions] = createSignal<(typeof alpha)[]>([]);
    const onTextChange = vi.fn((nextText: string, nextMentions: (typeof alpha)[] = []) => {
      setDraftText(nextText);
      setDraftMentions(nextMentions);
    });
    const onError = vi.fn();
    t.setDraft({
      ...EMPTY_DRAFT,
      attachments: [notes],
      error: "draft error",
      sessionId: 7,
      get text() {
        return draftText();
      },
      get mentions() {
        return draftMentions();
      },
      onTextChange,
      onError,
      onUpdateFiles: vi.fn(),
      isUploadPending: () => false,
    });
    await tick();
    expect([
      t.drafts.text(),
      t.drafts.attachments(),
      t.drafts.error(),
      t.drafts.hasFailedSend(),
    ]).toEqual(["new @Alpha", [notes], "draft error", false]);
    t.drafts.commitText("ask @Alpha", [alpha]);
    flush();
    expect([t.drafts.text(), t.drafts.mentions()]).toEqual(["ask @Alpha", [alpha]]);
    expect(onTextChange).toHaveBeenCalledWith("ask @Alpha", [alpha]);
    t.drafts.setComposerError("boom");
    flush();
    expect(t.drafts.dismissError()).toBe(true);
    expect(onError.mock.calls).toEqual([[null], ["boom"], [null]]);
    t.drafts.addFiles([png()]);
    flush();
    expect(t.drafts.reading()).toBe(true);

    t.setDraft(null);
    expect([t.drafts.reading(), t.drafts.snapshot("a"), t.drafts.text()]).toEqual([
      false,
      threadDraft,
      "thread text",
    ]);
    t.drafts.dismissError();
    flush();
    expect([t.drafts.error(), t.drafts.text()]).toEqual([null, "thread text"]);
    t.setThreadId(null);
    t.drafts.commitText("nowhere", []);
    t.drafts.addFiles([png()]);
    flush();
    expect([t.drafts.text(), t.drafts.reading(), t.reads.length]).toEqual(["", false, 1]);
  });

  it("does not subscribe draft hydration to unrelated thread updates and batches commitText and stopThread writes", async () => {
    let draftTextReads = 0;
    const cancel = Promise.withResolvers<void>();
    const client = {
      sendAgentMessage: vi.fn(),
      switchAgentProvider: vi.fn(),
      respondToPermission: vi.fn(),
      cancelAgent: vi.fn(() => cancel.promise),
    };
    let stop = () => {};
    const result = createRoot((d) => {
      stop = d;
      const threadId = (): string | null => "a";
      const [threads, setThreads] = createSignal<readonly never[]>([]);
      const [draftText, setDraftText] = createSignal("initial");
      const [draftError, setDraftError] = createSignal<string | null>("stale error");
      const [draft, setDraft] = createSignal<NewThreadDraftSource | null>({
        ...EMPTY_DRAFT,
        get text() {
          draftTextReads++;
          return draftText();
        },
        get error() {
          return draftError();
        },
        sessionId: 1,
        onTextChange: setDraftText,
        onError: setDraftError,
        onUpdateFiles: vi.fn(),
        isUploadPending: () => false,
      });
      const drafts = createComposerDrafts({
        threadId,
        draft,
        threads,
        client: () => client as never,
        creating: () => false,
      });

      const draftSnapshots: Array<[string, string, string | null]> = [];
      createRenderEffect(
        () => [drafts.text(), draftText(), draftError()] as [string, string, string | null],
        (snap) => {
          draftSnapshots.push(snap);
        },
      );
      const stopSnapshots: Array<[boolean, string | null]> = [];
      createRenderEffect(
        () => [drafts.isStopping("a"), drafts.snapshot("a").error] as [boolean, string | null],
        (snap) => {
          stopSnapshots.push(snap);
        },
      );

      return { drafts, setThreads, setDraft, draftSnapshots, stopSnapshots };
    });

    try {
      await tick();
      const readsAfterHydrate = draftTextReads;
      expect(readsAfterHydrate).toBeGreaterThan(0);
      result.setThreads([] as never);
      result.setThreads([] as never);
      await tick();
      expect(draftTextReads).toBe(readsAfterHydrate);

      result.draftSnapshots.length = 0;
      result.drafts.commitText("updated", []);
      flush();
      expect(result.draftSnapshots).toEqual([["updated", "updated", null]]);

      result.setDraft(null);
      result.drafts.setError("a", "previous error");
      flush();
      result.stopSnapshots.length = 0;

      const stopping = result.drafts.stopThread("a");
      flush();
      expect(result.stopSnapshots).toEqual([[true, null]]);

      result.stopSnapshots.length = 0;
      cancel.reject(new Error("stop failed"));
      await stopping;
      flush();
      expect(result.stopSnapshots).toEqual([[false, "stop failed"]]);
    } finally {
      stop();
    }
  });
});

describe("composer draft persistence", () => {
  it("parses valid per-agent drafts and ignores empty or corrupt entries", () => {
    expect(parseSavedDrafts(null)).toEqual({});
    expect(parseSavedDrafts("not json")).toEqual({});
    expect(
      parseSavedDrafts(
        JSON.stringify({
          a1: "hello world",
          a2: "",
          a3: 123,
          "": "ignored",
        }),
      ),
    ).toEqual({ a1: "hello world" });
  });

  it("serializes only non-empty drafts", () => {
    const json = serializeDrafts({
      a1: { text: "keep me" },
      a2: { text: "" },
      a3: { text: "line 1\nline 2" },
    });
    expect(JSON.parse(json)).toEqual({
      a1: "keep me",
      a3: "line 1\nline 2",
    });
  });

  it("retries a failed write on switch and retains recently edited drafts at the storage cap", () => {
    vi.useFakeTimers();
    let saved = JSON.stringify(
      Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`d${i}`, "old"])),
    );
    const setItem = vi
      .fn((_key: string, value: string) => {
        saved = value;
      })
      .mockImplementationOnce(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    vi.stubGlobal("localStorage", { getItem: () => saved, setItem });
    const t = setup();
    t.setThreadId("d0");
    t.drafts.commitText("latest", []);
    flush();
    vi.advanceTimersByTime(250);
    expect(t.drafts.text()).toBe("latest");
    expect(parseSavedDrafts(saved).d0).toBe("old");
    t.setThreadId("new");
    expect(parseSavedDrafts(saved).d0).toBe("latest");
    t.drafts.commitText("fresh", []);
    t.setThreadId("d0");
    expect(parseSavedDrafts(saved)).toMatchObject({ d0: "latest", new: "fresh" });
    expect(Object.keys(parseSavedDrafts(saved))).toHaveLength(50);
  });

  it("debounces typing into a single write across 50 populated drafts and flushes synchronously on pagehide, visibility hidden, thread switch, clear, send, and dispose", async () => {
    vi.useFakeTimers();
    const store = new Map<string, string>();
    const setItem = vi.fn((key: string, value: string) => {
      store.set(key, value);
    });
    const removeItem = vi.fn((key: string) => {
      store.delete(key);
    });
    const getItem = vi.fn((key: string) => store.get(key) ?? null);
    vi.stubGlobal("localStorage", { getItem, setItem, removeItem });

    const windowListeners = new Map<string, Set<() => void>>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        windowListeners.get(type)?.delete(fn);
      },
    });

    const docListeners = new Map<string, Set<() => void>>();
    let visibilityState: DocumentVisibilityState = "visible";
    vi.stubGlobal("document", {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (type: string, fn: () => void) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        docListeners.get(type)?.delete(fn);
      },
    });

    const seed: Record<string, string> = {};
    for (let i = 0; i < 50; i++) seed[`d${i}`] = `draft-${i}`;
    store.set("ren.drafts.v1", JSON.stringify(seed));

    const t = setup();
    t.setThreadId("d49");
    setItem.mockClear();

    let typed = "";
    for (let i = 0; i < 50; i++) {
      typed += "a";
      t.drafts.commitText(typed, []);
    }
    expect(setItem).toHaveBeenCalledTimes(0);

    vi.advanceTimersByTime(249);
    expect(setItem).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).d49).toBe(typed);

    t.drafts.commitText("pagehide text", []);
    expect(setItem).toHaveBeenCalledTimes(1);
    for (const fn of windowListeners.get("pagehide") ?? []) fn();
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).d49).toBe("pagehide text");
    vi.advanceTimersByTime(300);
    expect(setItem).toHaveBeenCalledTimes(2);

    t.drafts.commitText("hidden text", []);
    visibilityState = "visible";
    for (const fn of docListeners.get("visibilitychange") ?? []) fn();
    expect(setItem).toHaveBeenCalledTimes(2);
    visibilityState = "hidden";
    for (const fn of docListeners.get("visibilitychange") ?? []) fn();
    expect(setItem).toHaveBeenCalledTimes(3);
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).d49).toBe("hidden text");

    visibilityState = "visible";
    t.drafts.commitText("switch text", []);
    expect(setItem).toHaveBeenCalledTimes(3);
    t.setThreadId("d48");
    expect(setItem).toHaveBeenCalledTimes(4);
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).d49).toBe("switch text");

    t.drafts.commitText("", []);
    expect(setItem).toHaveBeenCalledTimes(5);
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).d48).toBeUndefined();

    t.drafts.commitText("send me", []);
    expect(setItem).toHaveBeenCalledTimes(5);
    vi.advanceTimersByTime(250);
    expect(setItem).toHaveBeenCalledTimes(6);
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).d48).toBe("send me");
    const sending = t.send("d48");
    expect(setItem).toHaveBeenCalledTimes(7);
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).d48).toBeUndefined();
    must(t.sends[0]).resolve({ messageId: "m-1" });
    await sending;

    t.drafts.commitText("dispose text", []);
    expect(setItem).toHaveBeenCalledTimes(7);
    dispose();
    dispose = () => {};
    expect(setItem).toHaveBeenCalledTimes(8);
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).d48).toBe("dispose text");
    expect(windowListeners.get("pagehide")?.size ?? 0).toBe(0);
    expect(docListeners.get("visibilitychange")?.size ?? 0).toBe(0);
  });

  it("flushes restored failed sends immediately while hidden and never resurrects synchronously reconciled drafts", async () => {
    vi.useFakeTimers();
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    let visibilityState: DocumentVisibilityState = "visible";
    vi.stubGlobal("document", {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    });

    const t = setup();
    t.drafts.commitText("important prompt", []);
    flush();
    const sending = t.send("a");
    flush();
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).a).toBeUndefined();

    visibilityState = "hidden";
    must(t.sends[0]).reject(new Error("offline"));
    await sending;
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).a).toBe("important prompt");

    dispose();
    dispose = () => {};
    visibilityState = "visible";
    store.clear();

    const confirmed = new Set(["m-confirmed"]);
    const { drafts: reconciledDrafts, stop } = createRoot((d) => {
      const threadId = (): string | null => "a";
      const drafts = createComposerDrafts({
        threadId,
        draft: () => null,
        threads: () => [],
        client: () => null,
        creating: () => false,
      });
      createEffect(
        () => {
          const cur = drafts.snapshot("a");
          return cur.rejectedSend && confirmed.has(cur.rejectedSend.messageId);
        },
        (matches) => {
          if (matches) drafts.reconcileConfirmed("a", confirmed);
        },
      );
      return { drafts, stop: d };
    });
    try {
      reconciledDrafts.update("a", (cur) =>
        restoreRejectedSend(
          cur,
          {
            text: "already delivered",
            mentions: [],
            images: [],
            attachments: [],
            messageId: "m-confirmed",
          },
          "Transport closed",
        ),
      );
      flush();
      expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).a).toBeUndefined();
      vi.advanceTimersByTime(500);
      expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).a).toBeUndefined();
    } finally {
      stop();
    }
    expect(parseSavedDrafts(store.get("ren.drafts.v1") ?? null).a).toBeUndefined();
  });

  it("rejects prototype-polluting keys and preserves UTF-16 surrogate pairs when truncating saved drafts", () => {
    const isWellFormedUtf16 = (text: string) => {
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = text.charCodeAt(i + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            i++;
            continue;
          }
          return false;
        }
        if (code >= 0xdc00 && code <= 0xdfff) return false;
      }
      return true;
    };

    const raw = JSON.stringify({
      constructor: "bad",
      toString: "worse",
      hasOwnProperty: "nope",
      ok: `${"a".repeat(32_767)}😀overflow`,
    }).replace('{"constructor":', '{"__proto__":"pollute","constructor":');
    const parsed = parseSavedDrafts(raw);
    expect(Object.keys(parsed)).toEqual(["ok"]);
    expect(parsed.ok?.length).toBe(32_767);
    expect(isWellFormedUtf16(parsed.ok ?? "")).toBe(true);
    expect(typeof parsed.toString).toBe("function");

    const serialized = serializeDrafts({
      __proto__: { text: "nope" },
      constructor: { text: "nope" },
      ok: { text: `${"b".repeat(32_767)}🚀tail` },
    });
    const roundtripped = parseSavedDrafts(serialized);
    expect(Object.keys(roundtripped)).toEqual(["ok"]);
    expect(roundtripped.ok?.length).toBe(32_767);
    expect(isWellFormedUtf16(roundtripped.ok ?? "")).toBe(true);
  });

  it("drops corrupt mention ranges across draft operations and preserves earlier failedSend across double rejections", () => {
    const text = "@Alpha @Beta";
    const badBindings: DraftMentionBinding[] = [
      { start: 7, end: 12, label: "Beta", threadId: "b1" },
      { start: 0.5, end: 6.5, label: "Alpha", threadId: "float" },
      { start: 0, end: 6, label: "Alpha", threadId: "a1" },
      { start: 0, end: 6, label: "Alpha", threadId: "a2-dup" },
      { start: 0, end: 1, label: "", threadId: "empty" },
      { start: -1, end: 3, label: "No", threadId: "neg" },
    ];
    const expectedClean: DraftMentionBinding[] = [
      { start: 0, end: 6, label: "Alpha", threadId: "a1" },
      { start: 7, end: 12, label: "Beta", threadId: "b1" },
    ];
    expect(trimWithMentions(text, badBindings)).toEqual({ text, mentions: expectedClean });
    expect(joinDrafts({ text, mentions: badBindings }, { text: "   ", mentions: [] })).toEqual({
      text,
      mentions: expectedClean,
    });
    expect(
      restoreRejectedSend(
        EMPTY_DRAFT,
        { text, mentions: badBindings, images: [], attachments: [] },
        "err",
      ).mentions,
    ).toEqual(expectedClean);

    const failedA = {
      text: "first prompt @Alpha",
      mentions: [{ start: 13, end: 19, label: "Alpha", threadId: "a1" }],
      images: [image("img-a")],
      attachments: [report],
      messageId: "m-a",
    };
    const afterFirstFail = restoreRejectedSend(
      { ...EMPTY_DRAFT, text: "second prompt" },
      failedA,
      "offline 1",
    );
    expect(afterFirstFail.failedSends).toEqual([failedA]);

    const clearedForSendB: ThreadDraft = {
      ...afterFirstFail,
      text: "",
      mentions: [],
      images: [],
      attachments: [],
      error: null,
      rejectedSend: null,
    };
    const failedB = {
      text: "second prompt",
      mentions: [],
      images: [image("img-b")],
      attachments: [notes],
      messageId: "m-b",
    };
    const afterSecondFailEmpty = restoreRejectedSend(clearedForSendB, failedB, "offline 2");
    expect([afterSecondFailEmpty.text, afterSecondFailEmpty.failedSends]).toEqual([
      "second prompt",
      [failedA],
    ]);
    const recoveredEmpty = restoreFailedSend(afterSecondFailEmpty);
    expect(recoveredEmpty.text).toBe("first prompt @Alpha\nsecond prompt");
    expect(recoveredEmpty.mentions).toEqual([
      { start: 13, end: 19, label: "Alpha", threadId: "a1" },
    ]);
    expect(
      recoveredEmpty.text.slice(recoveredEmpty.mentions[0]!.start, recoveredEmpty.mentions[0]!.end),
    ).toBe("@Alpha");
    expect(reconcileConfirmedSend(afterSecondFailEmpty, new Set(["m-b"]))).toMatchObject({
      text: "",
      failedSends: [failedA],
    });

    const afterSecondFailWithNewDraft = restoreRejectedSend(
      { ...clearedForSendB, text: "third prompt" },
      failedB,
      "offline 2",
    );
    expect(afterSecondFailWithNewDraft.text).toBe("third prompt");
    expect(afterSecondFailWithNewDraft.failedSends).toEqual([failedA, failedB]);
    expect(
      reconcileConfirmedSend(
        { ...afterSecondFailWithNewDraft, text: "third prompt edited", rejectedSend: null },
        new Set(["m-b"]),
      ).failedSends,
    ).toEqual([failedA]);
    const recoveredAll = restoreFailedSend(afterSecondFailWithNewDraft);
    expect(recoveredAll.text).toBe("first prompt @Alpha\nsecond prompt\nthird prompt");
    expect(recoveredAll.mentions).toEqual([{ start: 13, end: 19, label: "Alpha", threadId: "a1" }]);
    expect(
      recoveredAll.text.slice(recoveredAll.mentions[0]!.start, recoveredAll.mentions[0]!.end),
    ).toBe("@Alpha");

    const confirmOnlyA = reconcileConfirmedSend(afterSecondFailWithNewDraft, new Set(["m-a"]));
    expect([confirmOnlyA.text, confirmOnlyA.failedSends]).toEqual(["third prompt", [failedB]]);
    expect(restoreFailedSend(confirmOnlyA)).toMatchObject({
      text: "second prompt\nthird prompt",
      images: [image("img-b")],
      attachments: [notes],
    });

    const confirmOnlyB = reconcileConfirmedSend(afterSecondFailWithNewDraft, new Set(["m-b"]));
    expect([confirmOnlyB.text, confirmOnlyB.failedSends, confirmOnlyB.error]).toEqual([
      "third prompt",
      [failedA],
      null,
    ]);
    expect(restoreFailedSend(confirmOnlyB)).toMatchObject({
      text: "first prompt @Alpha\nthird prompt",
      images: [image("img-a")],
      attachments: [report],
    });

    expect(
      reconcileConfirmedSend(afterSecondFailWithNewDraft, new Set(["m-a", "m-b"])),
    ).toMatchObject({
      text: "third prompt",
      failedSends: [],
      error: null,
      rejectedSend: null,
    });
  });

  it("appends plain draft text preserving indentation, mentions, and attachments without truncating existing unsent text", () => {
    expect(appendDraftText(EMPTY_DRAFT, "   \r\n\t ")).toBeNull();

    const first = appendDraftText(
      { ...EMPTY_DRAFT, text: "   ", images: [image("i1")], attachments: [report] },
      "  Use Balanced\r\noption  ",
    );
    expect(first).toMatchObject({
      text: "Use Balanced\noption",
      mentions: [],
      images: [image("i1")],
      attachments: [report],
      error: null,
      rejectedSend: null,
    });

    const indentedMention = { ...alpha, start: 8, end: 14 };
    const withExisting = appendDraftText(
      {
        ...EMPTY_DRAFT,
        text: "    ask @Alpha  ",
        mentions: [indentedMention],
        images: [image("i1")],
        attachments: [report],
        error: "stale",
      },
      "Use Balanced (32px row).",
    );
    expect(withExisting).toMatchObject({
      text: "    ask @Alpha  \n\nUse Balanced (32px row).",
      mentions: [indentedMention],
      images: [image("i1")],
      attachments: [report],
      error: null,
      rejectedSend: null,
    });

    const overCapText = `${"x".repeat(32_766)} @Alpha`;
    const overCapMention = { start: 32_767, end: 32_773, label: "Alpha", threadId: "a1" };
    expect(
      appendDraftText(
        { ...EMPTY_DRAFT, text: overCapText, mentions: [overCapMention] },
        "Use Relaxed.",
      ),
    ).toBeNull();

    expect(
      appendDraftText({ ...EMPTY_DRAFT, text: "a".repeat(32_765), mentions: [] }, "😀overflow"),
    ).toBeNull();

    const exactEmojiFit = appendDraftText(
      { ...EMPTY_DRAFT, text: "a".repeat(32_764), mentions: [] },
      "😀overflow",
    );
    expect(exactEmojiFit?.text).toBe(`${"a".repeat(32_764)}\n\n😀`);
    expect(exactEmojiFit?.text.length).toBe(32_768);
  });
});
