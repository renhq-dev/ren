import { fakeRoutedClient } from "../../test/fakeDaemon";
import { TextAttachmentSchema } from "@ren/protocol/messages";
import { prepareForkAttachment } from "../../lib/threads/threadActions";
import { flush as flushSync, createSignal, For } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../lib/daemon/domain";
import { actionFailure, clearActionFailures } from "../../lib/actionFailure";
import { createOptimisticStore } from "../../lib/composer/optimistic";
import { bindContextMenus } from "../../lib/interaction/contextMenu";
import { resetMediaCachesForTest } from "../../lib/media/mediaCache";
import { clearRemoteImageCache } from "../../lib/media/remoteMedia";
import * as clipboard from "../../lib/platform/clipboard";
import {
  bindThreadLinks,
  RESOLVED_THREAD,
  setThreadLinkHandler,
} from "../../lib/threads/threadLinks";
import {
  FORK_ORIGIN_TYPE,
  insertForkOriginDividers,
  toTimelineItem,
  type TimelineItem,
} from "../../lib/timeline/timeline";
import { ContextMenuHost } from "../shell/ContextMenu";
import { stubMatchMedia } from "../../test/domStubs";
import { areTimelineRowsWarm } from "../../lib/shell/timelinePreload";
import { visualDocs } from "../../lib/visuals/visualStore";
import { TimelineRow } from "./TimelineRow";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  resetMediaCachesForTest();
  clearRemoteImageCache();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("counts lazy rows and visuals rendered without preloading as warm on return", async () => {
  stubMatchMedia();
  const path = "/v/organic.html";
  const items: TimelineItem[] = [
    { type: "user_message", key: "s", text: "", messageId: "swarm:a:terminal" },
    { type: "assistant_message", key: "v", text: `[Chart](file://${path} "visual")` },
  ];
  await visualDocs.fetchDoc(path, undefined, { hostId: "peer", readFile: null });
  dispose = render(
    () => <For each={items}>{(item) => <TimelineRow item={item} hostId="peer" connected />}</For>,
    host,
  );
  await vi.waitFor(() => expect(areTimelineRowsWarm(items, "peer:thread")).toBe(true));
});

describe("TimelineRow user images", () => {
  it("preserves mounted UserImage DOM elements across item reference replacement including duplicate paths", () => {
    const initial: TimelineItem = {
      key: "user:c1",
      type: "user_message",
      text: "Check these",
      clientMessageId: "c1",
      images: [
        { id: "opt-1", path: "/local-image?path=%2Ftmp%2Fa.png", fileName: "a.png" },
        { id: "opt-2", path: "/local-image?path=%2Ftmp%2Fa.png", fileName: "a-dup.png" },
        { id: "opt-3", path: "/local-image?path=%2Ftmp%2Fb.png", fileName: "b.png" },
      ],
    };
    const [item, setItem] = createSignal<TimelineItem>(initial);

    dispose = render(() => <TimelineRow item={item()} />, host);

    const beforeImgs = [...host.querySelectorAll<HTMLImageElement>("img")];
    expect(beforeImgs).toHaveLength(3);
    for (const img of beforeImgs) {
      img.dispatchEvent(new Event("load"));
    }
    flushSync();
    expect(beforeImgs.map((img) => img.dataset.imageState)).toEqual(["loaded", "loaded", "loaded"]);
    flushSync();
    expect(beforeImgs.map((img) => img.alt)).toEqual(["a.png", "a-dup.png", "b.png"]);

    setItem({
      ...initial,
      messageId: "srv-1",
      images: [
        { id: "srv-img-1", path: "/local-image?path=%2Ftmp%2Fa.png", fileName: "a.png" },
        { id: "srv-img-2", path: "/local-image?path=%2Ftmp%2Fa.png", fileName: "a-dup.png" },
        { id: "srv-img-3", path: "/local-image?path=%2Ftmp%2Fb.png", fileName: "b.png" },
      ],
    });
    flushSync();

    const afterImgs = [...host.querySelectorAll<HTMLImageElement>("img")];
    expect(afterImgs).toHaveLength(3);
    expect(afterImgs[0]).toBe(beforeImgs[0]);
    expect(afterImgs[1]).toBe(beforeImgs[1]);
    expect(afterImgs[2]).toBe(beforeImgs[2]);
    expect(afterImgs.map((img) => img.dataset.imageState)).toEqual(["loaded", "loaded", "loaded"]);
  });

  it("preserves remote hostId image state without re-reading the file on item replacement", async () => {
    const createObjectURL = vi.fn(() => "blob:remote-user-shot");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));

    const readFile = vi.fn(async () => ({
      kind: "image" as const,
      bytes: new Uint8Array([137, 80, 78, 71]),
      mime: "image/png",
      size: 4,
    }));
    const client = fakeRoutedClient({ readFile });
    const initial: TimelineItem = {
      key: "user:r1",
      type: "user_message",
      text: "",
      images: [{ id: "img-1", path: "/remote/shot.png", fileName: "shot.png" }],
    };
    const [item, setItem] = createSignal<TimelineItem>(initial);

    dispose = render(
      () => <TimelineRow item={item()} hostId="peer-1" client={client} connected />,
      host,
    );

    await vi.waitFor(() => {
      const img = host.querySelector<HTMLImageElement>("img");
      expect(img?.getAttribute("src")).toBe("blob:remote-user-shot");
    });
    const beforeImg = host.querySelector<HTMLImageElement>("img")!;
    beforeImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(readFile).toHaveBeenCalledTimes(1);

    setItem({
      ...initial,
      messageId: "srv-r1",
      images: [{ id: "img-1", path: "/remote/shot.png", fileName: "shot.png" }],
    });
    flushSync();

    const afterImg = host.querySelector<HTMLImageElement>("img")!;
    expect(afterImg).toBe(beforeImg);
    expect(afterImg.dataset.imageState).toBe("loaded");
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(host.innerHTML).not.toContain("/local-image");
  });

  it("announces message context-menu copy success politely and reports clipboard failure", async () => {
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    clearActionFailures();
    const copySpy = vi.spyOn(clipboard, "copyText");
    const stopMenus = bindContextMenus(window, document);
    try {
      const item: TimelineItem = {
        key: "user:copy-1",
        type: "user_message",
        text: "Copy this message",
      };
      dispose = render(
        () => (
          <div data-context-scope="">
            <TimelineRow item={item} />
            <ContextMenuHost />
          </div>
        ),
        host,
      );
      const bubble = host.querySelector<HTMLElement>("[data-selectable='true']")!;
      copySpy.mockResolvedValueOnce(true);
      bubble.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
      flushSync();
      const copyItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
        el.textContent?.includes("Copy message"),
      )!;
      copyItem.click();
      await vi.waitFor(() => {
        expect(document.querySelector("[data-live-announce]")?.textContent?.trim()).toBe(
          "Copied message",
        );
      });

      copySpy.mockResolvedValueOnce(false);
      bubble.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
      flushSync();
      const retryItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (el) => el.textContent?.includes("Copy message"),
      )!;
      retryItem.click();
      await vi.waitFor(() => {
        expect(actionFailure()).toBe("Couldn't copy");
      });
    } finally {
      clearActionFailures();
      stopMenus();
      copySpy.mockRestore();
    }
  });
});

it("links peer-local assistant video and keeps external video and code mounted as the tail streams", () => {
  const [tail, setTail] = createSignal("first");
  const item = (): TimelineItem => ({
    key: "assistant",
    type: "assistant_message",
    text: [
      "[Local](file:///tmp/movie.mp4)",
      "https://example.org/movie.mp4",
      "```txt",
      tail(),
    ].join("\n"),
  });
  dispose = render(() => <TimelineRow item={item()} hostId="peer" streaming />, host);
  const video = host.querySelector("video");
  const code = host.querySelector("pre");
  expect(host.querySelectorAll("video")).toHaveLength(1);
  expect(video?.src).toBe("https://example.org/movie.mp4");
  expect(host.querySelector('button[data-file-path="/tmp/movie.mp4"]')).not.toBeNull();
  expect(code?.textContent).toContain("first");
  setTail("first\nsecond\n```\nDone");
  flushSync();
  expect(host.querySelector("video")).toBe(video);
  expect(host.querySelector("pre")).toBe(code);
  expect(code?.textContent).toContain("second");
  expect(host.textContent).toContain("Done");
});

it("keeps primary draft links distinct from peer-authored links in a remote timeline", () => {
  const store = createOptimisticStore();
  const item = {
    key: "user:m",
    type: "user_message" as const,
    text: "[@Home](thread://abc) [@Peer](thread://gpu:abc)",
  };
  const threadId = "gpu:owner";
  store.startSend({ id: "m", threadId, item, startWorking: true });
  flushSync();
  const [row, setRow] = createSignal(store.messagesFor(threadId)[0]!.item);
  const threads = [{ id: "abc" }, { id: "gpu:abc" }] as Thread[];
  dispose = render(() => <TimelineRow item={row()} hostId="gpu" threads={threads} />, host);
  const ids = () =>
    [...host.querySelectorAll<HTMLElement>("[data-thread-id]")].map(
      (link) => link.dataset.threadId,
    );
  expect(ids()).toEqual(["abc", "gpu:abc"]);
  setRow(item);
  flushSync();
  expect(ids()).toEqual(["gpu:abc", "gpu:abc"]);
});

it("handles nested thread link presses and modified Enter only while bound", () => {
  vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mac OS X" });
  const follow = vi.fn();
  const release = setThreadLinkHandler({ follow, describe: vi.fn(), resolve: (ref) => ref });
  const link = document.createElement("button");
  const label = document.createElement("span");
  link.dataset.threadId = "abc";
  link.append(label);
  host.append(link);
  const unbind = bindThreadLinks(host);
  const press = (type: string, button = 0, metaKey = false) =>
    new MouseEvent(type, { button, metaKey, bubbles: true, cancelable: true, detail: 1 });
  const enter = (init: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: true,
      bubbles: true,
      cancelable: true,
      ...init,
    });
  try {
    expect(label.dispatchEvent(press("click"))).toBe(false);
    label.dispatchEvent(press("click", 0, true));
    label.dispatchEvent(press("auxclick", 1));
    label.dispatchEvent(press("auxclick", 2));
    expect(host.dispatchEvent(press("click"))).toBe(true);
    const handled = press("click");
    handled.preventDefault();
    label.dispatchEvent(handled);
    expect(label.dispatchEvent(press("mousedown", 1))).toBe(false);
    expect(label.dispatchEvent(press("mousedown"))).toBe(true);
    expect(label.dispatchEvent(enter({ repeat: true }))).toBe(true);
    expect(label.dispatchEvent(enter({ isComposing: true }))).toBe(true);
    expect(label.dispatchEvent(enter())).toBe(false);
    unbind();
    expect(label.dispatchEvent(press("click"))).toBe(true);
    expect(label.dispatchEvent(enter())).toBe(true);
    expect(follow.mock.calls).toEqual([
      ["abc", "peek"],
      ["abc", "open"],
      ["abc", "open"],
      ["abc", "open", undefined, true],
    ]);
  } finally {
    unbind();
    release();
  }
});

it("preserves explicit primary, peer and absent origins on authored links", () => {
  const follow = vi.fn();
  const release = setThreadLinkHandler({ follow, describe: vi.fn(), resolve: (ref) => ref });
  const unbind = bindThreadLinks(host);
  try {
    const item = {
      key: "authored",
      type: "assistant_message" as const,
      text: "[@Peer](thread://abc)",
    };
    dispose = render(() => <TimelineRow item={item} />, host);
    const link = host.querySelector<HTMLButtonElement>("[data-thread-id]")!;
    link.click();
    host.dataset.hostId = "";
    link.click();
    host.dataset.hostId = "gpu";
    link.click();
    flushSync();
    expect(follow.mock.calls.map((call) => call[2])).toEqual([undefined, "", "gpu"]);
  } finally {
    release();
    unbind();
  }
});

describe("ForkChapterRule and forked Turn 1", () => {
  const makeThread = (id: string, extra: Partial<Thread> = {}): Thread =>
    ({
      id,
      title: "Stream cache latency",
      status: "idle",
      provider: "claude",
      cwd: "/tmp/ren",
      pendingPermissions: [],
      labels: {},
      ...extra,
    }) as unknown as Thread;

  it("renders a static ForkChapterRule above Turn 1 without a Chat history chip and links only live same-host threads", () => {
    const follow = vi.fn();
    const unhandle = setThreadLinkHandler({ follow, describe: vi.fn(), resolve: (ref) => ref });
    const unbind = bindThreadLinks(host);
    try {
      const turn1 = toTimelineItem(
        {
          type: "user_message",
          text: "Try the ring-buffer approach instead",
          clientMessageId: "fork-t1",
          attachments: [
            {
              type: "text",
              mimeType: "text/plain",
              contextKind: "chat_history",
              title: "Chat history",
              text: "Prior history",
              forkSource: {
                agentId: "src-live",
                title: "Stream cache latency",
                turnNumber: 3,
                totalTurns: 5,
              },
            },
          ],
        },
        "e1:1",
      );
      const rows = insertForkOriginDividers([turn1]);
      const threads = [makeThread("src-live"), makeThread("srv_gpu:src-remote")];

      dispose = render(
        () => (
          <div data-host-id="">
            <For each={rows}>
              {(row) => <TimelineRow item={row} hostId={null} threads={threads} />}
            </For>
          </div>
        ),
        host,
      );

      const chapter = host.querySelector<HTMLElement>("[data-fork-chapter]")!;
      expect(chapter).not.toBeNull();
      expect(chapter.hasAttribute("aria-expanded")).toBe(false);
      expect(chapter.textContent).toBe("Forked from @Stream cache latency, turn 3");
      const link = chapter.querySelector<HTMLButtonElement>('button[data-thread-id="src-live"]')!;
      expect(link).not.toBeNull();
      expect(link.textContent).toBe("@Stream cache latency");
      expect(link.dataset.hostId).toBe("");
      link.click();
      flushSync();
      expect(follow).toHaveBeenCalledWith("src-live", "peek", RESOLVED_THREAD, true);

      const bubble = host.querySelector<HTMLElement>("[data-user-message]")!;
      expect(bubble.textContent).toContain("Try the ring-buffer approach instead");
      expect(bubble.textContent).not.toContain("Chat history");
      expect(bubble.textContent).not.toContain("Transcript");

      dispose();
      host.replaceChildren();
      follow.mockClear();

      const portable = prepareForkAttachment(
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          text: "Prior history",
          title: "Chat history",
          forkSource: { agentId: "src-live" },
        },
        "Stream cache latency",
        "srv_mac",
      );
      const turn = toTimelineItem(
        {
          type: "user_message",
          text: "Continue",
          attachments: [TextAttachmentSchema.parse(portable)],
        },
        "e1:2",
      );
      const crossHostItem = insertForkOriginDividers([turn])[0]!;
      expect(crossHostItem).toMatchObject({ forkOrigin: { sourceAgentId: "srv_mac:src-live" } });
      threads.push(makeThread("srv_gpu:src-live"));
      dispose = render(
        () => (
          <div data-host-id="srv_gpu">
            <TimelineRow item={crossHostItem} hostId="srv_gpu" threads={threads} />
          </div>
        ),
        host,
      );
      expect(host.querySelector("[data-fork-chapter]")?.textContent).toBe(
        "Forked from Stream cache latency",
      );
      expect(host.querySelector("button[data-thread-id]")).toBeNull();

      dispose();
      host.replaceChildren();

      const sameRemoteItem: TimelineItem = {
        key: "fork:same-remote",
        type: FORK_ORIGIN_TYPE,
        forkOrigin: {
          sourceAgentId: "src-remote",
          sourceTitle: "Remote cache thread",
          turnNumber: null,
          totalTurns: null,
        },
      };
      dispose = render(
        () => (
          <div data-host-id="srv_gpu">
            <TimelineRow item={sameRemoteItem} hostId="srv_gpu" threads={threads} />
          </div>
        ),
        host,
      );
      const remoteLink = host.querySelector<HTMLButtonElement>(
        'button[data-thread-id="srv_gpu:src-remote"]',
      )!;
      expect(remoteLink.textContent).toBe("@Remote cache thread");
      expect(remoteLink.dataset.hostId).toBe("srv_gpu");
      remoteLink.click();
      flushSync();
      expect(follow).toHaveBeenCalledWith("srv_gpu:src-remote", "peek", RESOLVED_THREAD, true);

      dispose();
      host.replaceChildren();

      const archivedAndLegacy: TimelineItem[] = [
        {
          key: "fork:archived",
          type: FORK_ORIGIN_TYPE,
          forkOrigin: {
            sourceAgentId: "src-archived",
            sourceTitle: "Archived thread",
            turnNumber: 2,
            totalTurns: 4,
          },
        },
        {
          key: "fork:legacy",
          type: FORK_ORIGIN_TYPE,
          forkOrigin: {
            sourceAgentId: null,
            sourceTitle: null,
            turnNumber: null,
            totalTurns: null,
          },
        },
      ];
      dispose = render(
        () => (
          <div data-host-id="">
            <For each={archivedAndLegacy}>
              {(item) => (
                <TimelineRow
                  item={item}
                  hostId={null}
                  threads={[makeThread("src-archived", { archivedAt: "2026-12-25T00:00:00.000Z" })]}
                />
              )}
            </For>
          </div>
        ),
        host,
      );
      const chapters = [...host.querySelectorAll<HTMLElement>("[data-fork-chapter]")];
      expect(chapters.map((el) => el.textContent)).toEqual([
        "Forked from Archived thread, turn 2",
        "Forked from earlier thread",
      ]);
      expect(host.querySelector("button[data-thread-id]")).toBeNull();
    } finally {
      unbind();
      unhandle();
    }
  });
});
