import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { createAttachmentArrival } from "./attachmentArrival";
import { settleUpload, startUploads } from "./fileAttachments";
import type { QueueAttachment } from "./queue";

let dispose = () => {};

afterEach(() => {
  dispose();
  dispose = () => {};
});

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("createAttachmentArrival", () => {
  it("suppresses animation across thread and draft switches even when queried synchronously", async () => {
    const [session, setSession] = createSignal<string | null>("thread-a");
    const [items, setItems] = createSignal<string[]>(["img-a1"]);
    const observed: Array<{ session: string | null; item: string; enter: boolean }> = [];

    createRoot((d) => {
      dispose = d;
      const arrival = createAttachmentArrival(session);
      const seen = new Set<string>();
      createEffect(
        () => ({ current: session(), nextItems: items() }),
        ({ current, nextItems }) => {
          for (const item of nextItems) {
            const key = `${current}:${item}`;
            if (seen.has(key)) continue;
            seen.add(key);
            observed.push({ session: current, item, enter: arrival.shouldAnimate() });
          }
        },
      );
    });
    flush();

    expect(observed).toEqual([{ session: "thread-a", item: "img-a1", enter: false }]);
    await flushMicrotasks();

    setItems(["img-a1", "img-a2"]);
    flush();
    expect(observed.at(-1)).toEqual({ session: "thread-a", item: "img-a2", enter: true });

    setSession("thread-b");
    setItems(["img-b1"]);
    flush();
    expect(observed.at(-1)).toEqual({ session: "thread-b", item: "img-b1", enter: false });

    await flushMicrotasks();
    setItems(["img-b1", "img-b2"]);
    flush();
    expect(observed.at(-1)).toEqual({ session: "thread-b", item: "img-b2", enter: true });

    setSession("draft:1");
    setItems(["sys-1"]);
    flush();
    expect(observed.at(-1)).toEqual({ session: "draft:1", item: "sys-1", enter: false });

    await flushMicrotasks();
    setItems(["sys-1", "file-1"]);
    flush();
    expect(observed.at(-1)).toEqual({ session: "draft:1", item: "file-1", enter: true });
  });

  it("suppresses animation when queried before createRenderEffect sees a session switch", async () => {
    const [session, setSession] = createSignal<string | null>("thread-a");
    let arrival!: ReturnType<typeof createAttachmentArrival>;

    createRoot((d) => {
      dispose = d;
      arrival = createAttachmentArrival(session);
    });

    await flushMicrotasks();
    expect(arrival.shouldAnimate()).toBe(true);

    setSession("thread-b");
    flush();
    expect(arrival.shouldAnimate()).toBe(false);

    await flushMicrotasks();
    expect(arrival.shouldAnimate()).toBe(true);
  });

  it("keeps rapid switches within one turn suppressed and handles disposal before microtask flush", async () => {
    const [session, setSession] = createSignal<string | null>("thread-a");
    let arrival!: ReturnType<typeof createAttachmentArrival>;

    createRoot((d) => {
      dispose = d;
      arrival = createAttachmentArrival(session);
    });

    await flushMicrotasks();
    expect(arrival.shouldAnimate()).toBe(true);

    setSession("thread-b");
    flush();
    expect(arrival.shouldAnimate()).toBe(false);
    setSession("thread-c");
    flush();
    expect(arrival.shouldAnimate()).toBe(false);

    dispose();
    dispose = () => {};
    await flushMicrotasks();
    expect(arrival.shouldAnimate()).toBe(false);
  });

  it("keeps a finished upload still where its pending chip was, and animates an attachment that was never uploading", async () => {
    let arrival!: ReturnType<typeof createAttachmentArrival>;
    createRoot((d) => {
      dispose = d;
      arrival = createAttachmentArrival(() => "thread-a");
    });
    await flushMicrotasks();

    const upload = { id: "upload-1", fileName: "notes.txt", mimeType: "text/plain", size: 23 };
    const attachment: QueueAttachment = {
      type: "uploaded_file",
      path: "/tmp/notes.txt",
      ...upload,
    };
    const draft = startUploads({ images: [], attachments: [], uploads: [], error: null }, [upload]);
    const [settled] = settleUpload(draft, upload.id, { attachment }).attachments;
    expect(arrival.shouldAnimate(settled)).toBe(false);
    expect(arrival.shouldAnimate({ ...attachment })).toBe(true);
  });
});
