import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createFileDrop, guardFileDrops } from "./fileDrop";

type Transfer = Pick<DataTransfer, "types" | "items" | "files" | "dropEffect">;

const png = (name: string) => new File(["x"], name, { type: "image/png" });

function osFiles(...files: File[]): Transfer {
  return {
    types: ["Files"],
    items: files.map((f) => ({
      kind: "file",
      getAsFile: () => f,
    })) as unknown as DataTransferItemList,
    files: files as unknown as FileList,
    dropEffect: "none",
  };
}

function promisedFiles(...files: File[]): Transfer {
  return {
    types: [],
    items: files.map((f) => ({
      kind: "file",
      getAsFile: () => f,
    })) as unknown as DataTransferItemList,
    files: [] as unknown as FileList,
    dropEffect: "none",
  };
}

function plainText(): Transfer {
  return {
    types: ["text/plain"],
    items: [{ kind: "string", getAsFile: () => null }] as unknown as DataTransferItemList,
    files: [] as unknown as FileList,
    dropEffect: "none",
  };
}

function drag(type: string, dataTransfer: Transfer, target?: object) {
  const event = Object.assign(new Event(type, { cancelable: true }), { dataTransfer });
  if (target) Object.defineProperty(event, "target", { value: target });
  return event;
}

const element = () => ({ isConnected: true });

function bubble(event: Event, ...targets: EventTarget[]) {
  for (const target of targets) target.dispatchEvent(event);
  flush();
  return event;
}

function setup(blocked = { current: false }) {
  const zone = new EventTarget();
  const win = new EventTarget();
  const onFiles = vi.fn<(files: File[]) => void>();
  const out = createRoot((dispose) => {
    const [session, setSession] = createSignal("thread-a");
    const drop = createFileDrop({ blocked: () => blocked.current, onFiles, resetKey: session });
    const unbind = drop.bind(zone, win);
    const unguard = guardFileDrops(win);
    return {
      zone,
      win,
      onFiles,
      drop,
      blocked,
      switchSession: (next: string) => {
        setSession(next);
        flush();
      },
      teardown: () => {
        unbind();
        unguard();
        dispose();
        flush();
      },
    };
  });
  flush();
  return out;
}

describe("createFileDrop", () => {
  it("highlights while files are dragged anywhere over the zone, across nested elements", () => {
    const { zone, win, drop, teardown } = setup();
    const data = osFiles(png("a.png"));
    const [canvas, bubbleText] = [element(), element()];
    const enter = bubble(drag("dragenter", data, canvas), zone, win);
    expect(enter.defaultPrevented).toBe(true);
    expect(drop.active()).toBe(true);
    bubble(drag("dragenter", data, bubbleText), zone, win);
    bubble(drag("dragleave", data, canvas), zone, win);
    expect(drop.active()).toBe(true);
    bubble(drag("dragleave", data, bubbleText), zone, win);
    expect(drop.active()).toBe(false);
    teardown();
  });

  it("forgets an element that was removed while dragged over, since its dragleave never reaches the zone", () => {
    const { zone, win, drop, teardown } = setup();
    const data = osFiles(png("a.png"));
    const [message, streamedWord] = [element(), element()];
    bubble(drag("dragenter", data, message), zone, win);
    bubble(drag("dragenter", data, streamedWord), zone, win);
    bubble(drag("dragleave", data, message), zone, win);
    streamedWord.isConnected = false;
    bubble(drag("dragenter", data, message), zone, win);
    expect(drop.active()).toBe(true);
    bubble(drag("dragleave", data, message), zone, win);
    expect(drop.active()).toBe(false);
    teardown();
  });

  it("accepts a drag over the zone as a copy", () => {
    const { zone, win, teardown } = setup();
    const data = osFiles(png("a.png"));
    bubble(drag("dragenter", data), zone, win);
    const over = bubble(drag("dragover", data), zone, win);
    expect(over.defaultPrevented).toBe(true);
    expect(data.dropEffect).toBe("copy");
    teardown();
  });

  it("attaches a drop once even though it bubbles from the composer through the zone to the window", () => {
    const { zone, win, onFiles, drop, teardown } = setup();
    const a = png("a.png");
    const data = osFiles(a);
    bubble(drag("dragenter", data), zone, win);
    const dropped = bubble(drag("drop", data), zone, win);
    expect(dropped.defaultPrevented).toBe(true);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith([a]);
    expect(drop.active()).toBe(false);
    teardown();
  });

  it("reads promised files from their items when the file list is empty", () => {
    const { zone, win, onFiles, drop, teardown } = setup();
    const shot = png("Screenshot.png");
    const data = promisedFiles(shot);
    bubble(drag("dragenter", data), zone, win);
    expect(drop.active()).toBe(true);
    bubble(drag("drop", data), zone, win);
    expect(onFiles).toHaveBeenCalledWith([shot]);
    teardown();
  });

  it("skips the highlight and the attach while the composer is locked or a modal is open, without letting the drop navigate", () => {
    const { zone, win, onFiles, drop, teardown } = setup({ current: true });
    const data = osFiles(png("a.png"));
    bubble(drag("dragenter", data), zone, win);
    const over = bubble(drag("dragover", data), zone, win);
    expect(drop.active()).toBe(false);
    expect(over.defaultPrevented).toBe(true);
    expect(data.dropEffect).toBe("none");
    const dropped = bubble(drag("drop", data), zone, win);
    expect(dropped.defaultPrevented).toBe(true);
    expect(onFiles).not.toHaveBeenCalled();
    teardown();
  });

  it("follows a lock that changes mid-drag on the next dragover", () => {
    const { zone, win, drop, blocked, teardown } = setup();
    const data = osFiles(png("a.png"));
    bubble(drag("dragenter", data), zone, win);
    expect(drop.active()).toBe(true);
    blocked.current = true;
    bubble(drag("dragover", data), zone, win);
    expect(drop.active()).toBe(false);
    blocked.current = false;
    bubble(drag("dragover", data), zone, win);
    expect(drop.active()).toBe(true);
    teardown();
  });

  it.each(["drop", "dragend", "blur"])("clears a stuck highlight on a window %s", (type) => {
    const { zone, win, drop, teardown } = setup();
    const data = osFiles(png("a.png"));
    bubble(drag("dragenter", data, element()), zone, win);
    bubble(drag("dragenter", data, element()), zone, win);
    expect(drop.active()).toBe(true);
    win.dispatchEvent(drag(type, data));
    flush();
    expect(drop.active()).toBe(false);
    teardown();
  });

  it("clears the highlight when resetKey changes, as on a thread switch", () => {
    const { zone, win, drop, switchSession, teardown } = setup();
    bubble(drag("dragenter", osFiles(png("a.png"))), zone, win);
    expect(drop.active()).toBe(true);
    switchSession("thread-b");
    expect(drop.active()).toBe(false);
    teardown();
  });

  it("leaves non-file drags alone", () => {
    const { zone, win, onFiles, drop, teardown } = setup();
    const data = plainText();
    const enter = bubble(drag("dragenter", data), zone, win);
    const over = bubble(drag("dragover", data), zone, win);
    const dropped = bubble(drag("drop", data), zone, win);
    expect(drop.active()).toBe(false);
    expect([enter, over, dropped].map((e) => e.defaultPrevented)).toEqual([false, false, false]);
    expect(onFiles).not.toHaveBeenCalled();
    teardown();
  });

  it("stops listening once unbound", () => {
    const { zone, win, onFiles, drop, teardown } = setup();
    teardown();
    const data = osFiles(png("a.png"));
    bubble(drag("dragenter", data), zone, win);
    bubble(drag("drop", data), zone, win);
    expect(drop.active()).toBe(false);
    expect(onFiles).not.toHaveBeenCalled();
  });
});

describe("guardFileDrops", () => {
  it("keeps a file drop outside the zone from navigating the web view", () => {
    const win = new EventTarget();
    const unguard = guardFileDrops(win);
    const data = osFiles(png("a.png"));
    const over = bubble(drag("dragover", data), win);
    expect(over.defaultPrevented).toBe(true);
    expect(data.dropEffect).toBe("none");
    expect(bubble(drag("drop", data), win).defaultPrevented).toBe(true);
    expect(bubble(drag("drop", promisedFiles(png("b.png"))), win).defaultPrevented).toBe(true);
    unguard();
    expect(bubble(drag("drop", osFiles(png("c.png"))), win).defaultPrevented).toBe(false);
  });

  it("lets text and link drags keep their default", () => {
    const win = new EventTarget();
    const unguard = guardFileDrops(win);
    expect(bubble(drag("dragover", plainText()), win).defaultPrevented).toBe(false);
    expect(bubble(drag("drop", plainText()), win).defaultPrevented).toBe(false);
    unguard();
  });
});
