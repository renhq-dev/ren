import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import type { Thread } from "../../lib/daemon/domain";
import { marked } from "marked";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { asHostId } from "../../lib/daemon/hostRef";
import type { RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import {
  bindThreadLinks,
  RESOLVED_THREAD,
  setThreadLinkHandler,
} from "../../lib/threads/threadLinks";
import { arrivalMotion } from "../../lib/timeline/arrivals";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { makeToolCall } from "../../test/builders";
import { bindContextMenus } from "../../lib/interaction/contextMenu";
import { createContentClickHandler } from "../../lib/shell/contentClicks";
import { ContextMenuHost } from "../shell/ContextMenu";
import { TimelineRow } from "./TimelineRow";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("thread message from an archived sender", () => {
  it("shows the sender's title when the saved row has none", async () => {
    const item = toTimelineItem(
      makeToolCall("m0", {
        name: "agent_message",
        status: "completed",
        agentMessage: { event: "message", sender: { id: "archived" }, text: "Done training." },
      }),
      "9",
    );
    const fetchThread = vi.fn(async () => ({
      id: "archived",
      title: "Archived captain",
      provider: "claude",
      model: "opus",
    }));
    const client = fakeRoutedClient({ fetchThread });

    dispose = render(() => <TimelineRow item={item} client={client} threads={[]} />, document.body);

    const link = () =>
      document.querySelector<HTMLElement>(
        'button[data-thread-id="archived"]:not([data-thread-card])',
      )!;
    expect(link().textContent).toContain("Another thread");
    await vi.waitFor(() => expect(link().textContent).toContain("Archived captain"));
    expect(document.body.textContent).not.toContain("Another thread");
    expect(fetchThread).toHaveBeenCalledTimes(1);
    dispose();
    const replacement = fakeRoutedClient({ fetchThread: vi.fn(async () => null) });
    dispose = render(
      () => <TimelineRow item={item} client={replacement} threads={[]} />,
      document.body,
    );
    expect(link().textContent).toContain("Archived captain");
    expect(document.querySelector("[data-lettermark]")).toBeNull();
    expect(replacement.fetchThread).not.toHaveBeenCalled();
  });

  it("keeps the lettermark for an unknown sender", async () => {
    const item = toTimelineItem(
      makeToolCall("unknown", {
        name: "agent_message",
        status: "completed",
        agentMessage: {
          event: "message",
          sender: { id: "unknown", title: "Worker" },
          text: "Done.",
        },
      }),
      "12",
    );
    const client = fakeRoutedClient({ fetchThread: vi.fn(async () => null) });
    dispose = render(() => <TimelineRow item={item} client={client} threads={[]} />, document.body);
    await Promise.resolve();
    expect(document.querySelector("[data-lettermark]")?.getAttribute("data-lettermark")).toBe("W");
  });

  it("keeps the title saved with the message over an older one from the lookup", async () => {
    const item = toTimelineItem(
      makeToolCall("m0", {
        name: "agent_message",
        status: "completed",
        agentMessage: {
          event: "message",
          sender: { id: "renamed", title: "Renamed" },
          text: "Done.",
        },
      }),
      "9",
    );
    const found = Promise.resolve({
      id: "renamed",
      title: "First",
      provider: "claude",
      model: "opus",
    });
    const client = fakeRoutedClient({ fetchThread: () => found });

    dispose = render(() => <TimelineRow item={item} client={client} threads={[]} />, document.body);
    await found;
    await new Promise((resolve) => setTimeout(resolve, 0));

    const link = document.querySelector<HTMLElement>(
      'button[data-thread-id="renamed"]:not([data-thread-card])',
    )!;
    expect(link.textContent).toContain("Renamed");
  });
});

describe("thread message on a remote thread", () => {
  it("resolves a bare sender ID on the row's own host instead of asking this host", () => {
    const item = toTimelineItem(
      makeToolCall("m1", {
        name: "agent_message",
        status: "completed",
        agentMessage: { event: "message", sender: { id: "s1" }, text: "[Results](results.txt)" },
      }),
      "10",
    );
    const sender = {
      id: "srv_gpu:s1",
      title: "GPU trainer",
      provider: "claude",
      model: "opus",
      cwd: "/home/peer",
    } as unknown as Thread;
    const fetchThread = vi.fn(async () => null);
    const client = fakeRoutedClient({ fetchThread });

    dispose = render(
      () => (
        <TimelineRow
          item={item}
          hostId="srv_gpu"
          cwd="/receiver"
          client={client}
          threads={[sender]}
        />
      ),
      document.body,
    );

    expect(document.body.textContent).toContain("GPU trainer");
    document.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    flushSync();
    expect(document.querySelector("button[data-file-path]")?.getAttribute("data-file-path")).toBe(
      "/home/peer/results.txt",
    );
    expect(fetchThread).not.toHaveBeenCalled();
  });

  const senderFrom = (serverId: string) =>
    toTimelineItem(
      makeToolCall("m2", {
        name: "agent_message",
        status: "completed",
        agentMessage: {
          event: "message",
          sender: { id: "s1", serverId, title: "captain" },
          text: "Ship it.",
        },
      }),
      "11",
    );

  const mountFollowing = (serverId: string) => {
    const fetchThread = vi.fn(async () => null);
    const client = fakeRoutedClient({ fetchThread });
    const follow = vi.fn();
    const unhandle = setThreadLinkHandler({ follow, describe: vi.fn(), resolve: (ref) => ref });
    const unbind = bindThreadLinks(document);
    const unmount = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            hostLabel: (id) => (id === "srv_gpu" ? "GPU Box" : (id ?? "Studio")),
            primaryHostId: () => asHostId("srv_self"),
          }}
        >
          <div data-host-id="srv_gpu">
            <TimelineRow
              item={senderFrom(serverId)}
              hostId="srv_gpu"
              client={client}
              threads={[]}
            />
          </div>
        </HostRuntimeContext>
      ),
      document.body,
    );
    dispose = () => {
      unmount();
      unbind();
      unhandle();
    };
    const link = document.querySelector<HTMLElement>(
      "button[data-thread-id]:not([data-thread-card])",
    )!;
    link.click();
    return { fetchThread, follow, link };
  };

  it("keeps a sender from this host on this host, even when it is not listed", () => {
    const { fetchThread, follow, link } = mountFollowing("srv_self");
    expect(document.querySelector("[data-host-tag]")?.textContent).toBe("Studio");
    expect(link.dataset.threadId).toBe("s1");
    expect(fetchThread).toHaveBeenCalledWith("s1");
    expect(follow).toHaveBeenCalledTimes(1);
    const firstCall = must(follow.mock.calls[0], "first follow call");
    expect(firstCall[0]).toBe("s1");
    expect(firstCall[2]).toBe(RESOLVED_THREAD);
  });

  it("keeps a primary sender HostTag calm and neutral inside a remote thread during reconnects", () => {
    const [primaryTone, setPrimaryTone] = createSignal<"connecting" | "online">("connecting");
    const client = fakeRoutedClient({ fetchThread: vi.fn(async () => null) });
    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: (id) => (id === "srv_gpu" ? "GPU Box" : (id ?? "Studio")),
            hostStatus: (id) =>
              id === null
                ? primaryTone() === "connecting"
                  ? { tone: "connecting", label: "Connecting…" }
                  : { tone: "online", label: "Online" }
                : { tone: "online", label: "Online" },
            primaryHostId: () => asHostId("srv_self"),
          }}
        >
          <div data-host-id="srv_gpu">
            <TimelineRow
              item={senderFrom("srv_self")}
              hostId="srv_gpu"
              client={client}
              threads={[]}
            />
          </div>
        </HostRuntimeContext>
      ),
      document.body,
    );
    flushSync();

    const tag = document.querySelector<HTMLElement>("[data-host-tag]")!;
    expect(tag.textContent).toBe("Studio");
    expect(tag.dataset.tone).toBeUndefined();

    setPrimaryTone("online");
    flushSync();
    expect(tag.dataset.tone).toBeUndefined();
  });

  it("omits the host for another sender on the same remote", () => {
    mountFollowing("srv_gpu");
    expect(document.querySelector("[data-host-tag]")).toBeNull();
  });

  it("keys a sender from a third host on that host rather than the thread's", () => {
    const { fetchThread, follow, link } = mountFollowing("srv_ci");
    expect(document.querySelector("[data-host-tag]")?.textContent).toBe("srv_ci");
    expect(link.dataset.threadId).toBe("srv_ci:s1");
    expect(fetchThread).toHaveBeenCalledWith("srv_ci:s1");
    expect(follow.mock.calls[0]?.[0]).toBe("srv_ci:s1");
  });
});

describe("thread message body origin", () => {
  const mount = (owner: string, serverId: string, primary: string | null = "self") => {
    const [primaryId, setPrimaryId] = createSignal(primary ? asHostId(primary) : null);
    const [online, setOnline] = createSignal(serverId !== "offline");
    const readFile = vi
      .fn<RoutedRenDaemonClient["readFile"]>()
      .mockRejectedValue(new Error("missing"));
    const readerForHost = (id: string | null) =>
      online() && (id ?? "self") === serverId ? readFile : null;
    const receiver = { fetchThread: vi.fn(async () => null), readFile: vi.fn() };
    const item = toTimelineItem(
      makeToolCall("origin", {
        name: "agent_message",
        status: "completed",
        agentMessage: {
          event: "message",
          sender: { id: "sender", serverId },
          text: [
            "[Notes](file:///tmp/work/notes.txt) and ![Inline](/tmp/work/small.png)",
            "![Shot](/tmp/work/shot.png)",
            "[Clip](file:///tmp/work/clip.mp4)",
          ].join("\n\n"),
        },
      }),
      "origin",
    );
    const openFilePreview = vi.fn();
    const onContentClick = createContentClickHandler({
      stageHostId: () => owner,
      openFilePreview,
      openMediaViewer: vi.fn(),
    });
    const unbind = bindContextMenus(window, document);
    const unmount = render(
      () => (
        <HostRuntimeContext
          value={{ ...defaultHostRuntime, fileReader: readerForHost, primaryHostId: primaryId }}
        >
          <div data-host-id={owner} data-context-scope="" onClick={onContentClick}>
            <TimelineRow
              item={item}
              hostId={owner}
              client={fakeRoutedClient(receiver)}
              connected={false}
            />
            <ContextMenuHost />
          </div>
        </HostRuntimeContext>
      ),
      document.body,
    );
    dispose = () => {
      unbind();
      unmount();
    };
    const toggle = document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    toggle.click();
    flushSync();
    const body = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    return { body, receiver, readFile, openFilePreview, setPrimaryId, setOnline };
  };

  it.each([
    ["gpu", "self", ""],
    ["", "gpu", "gpu"],
    ["gpu", "ci", "ci"],
    ["", "offline", "offline"],
  ])(
    "uses the sender for media and file actions on %s from %s",
    async (owner, sender, expected) => {
      vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
      const { body, receiver, readFile, openFilePreview, setOnline } = mount(owner, sender);
      expect(body.dataset.hostId).toBe(expected);
      const senderLink = document.querySelector<HTMLElement>("[data-thread-key]")!;
      expect(senderLink.dataset.hostId).toBe(expected);
      expect(senderLink.dataset.threadId).toBe(expected ? `${expected}:sender` : "sender");
      const file = body.querySelector<HTMLButtonElement>('[data-file-path="/tmp/work/notes.txt"]')!;
      file.click();
      flushSync();
      expect(openFilePreview.mock.calls[0]?.[0].origin).toEqual(
        expected ? { kind: "remote", hostId: expected } : { kind: "local" },
      );
      file.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(document.querySelector('[role="menuitem"]')).not.toBeNull());
      const menu = document.querySelector('[role="menu"]')!;
      expect(menu.textContent?.includes("Reveal in Finder")).toBe(!expected);
      expect(Boolean(body.querySelector("video"))).toBe(!expected);
      expect(Boolean(body.querySelector('[data-file-path="/tmp/work/clip.mp4"]'))).toBe(
        Boolean(expected),
      );
      expect(Boolean(body.querySelector('[src*="/local-image"]'))).toBe(!expected);
      const files = () => readFile.mock.calls.map(([, name]) => name).sort();
      const images = ["/tmp/work/shot.png", "/tmp/work/small.png"];
      expect(files()).toEqual(expected && sender !== "offline" ? images : []);
      setOnline(true);
      flushSync();
      await vi.waitFor(() => expect(files()).toEqual(expected ? images : []));
      expect(receiver.readFile).not.toHaveBeenCalled();
    },
  );

  it("opens a peer video on the sender's host from another remote timeline", () => {
    const { body, openFilePreview } = mount("gpu", "ci");
    body.querySelector<HTMLButtonElement>('[data-file-path="/tmp/work/clip.mp4"]')!.click();
    flushSync();
    expect(openFilePreview.mock.calls[0]?.[0]).toMatchObject({
      path: "/tmp/work/clip.mp4",
      origin: { kind: "remote", hostId: "ci" },
    });
  });

  it("waits for primary identity without inheriting the surrounding timeline", () => {
    const { body, receiver, readFile, setPrimaryId } = mount("", "gpu", null);
    expect(body.textContent).toContain("notes.txt");
    expect(body.querySelector("[data-file-path], img, video")).toBeNull();
    expect(document.querySelector("[data-thread-id]")).toBeNull();
    expect(receiver.fetchThread).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
    setPrimaryId(asHostId("self"));
    flushSync();
    expect(body.dataset.hostId).toBe("gpu");
    expect(body.querySelector("[data-file-path]")).not.toBeNull();
    expect(body.querySelector('[src*="/local-image"]')).toBeNull();
  });
});

describe("thread message markdown and code blocks", () => {
  it("routes fenced code blocks through CodeBlock with header and CopyButton inside compact Markdown", () => {
    const item = toTimelineItem(
      makeToolCall("m3", {
        name: "agent_message",
        status: "completed",
        agentMessage: {
          event: "message",
          sender: { id: "s1", title: "worker" },
          text: "Run this check:\n\n```ts\nexport const ok = true;\n```\n",
        },
      }),
      "12",
    );

    dispose = render(() => <TimelineRow item={item} threads={[]} />, document.body);

    const toggle = document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    toggle.click();
    flushSync();

    const codeRegion = document.querySelector<HTMLElement>('[role="region"][aria-label="ts code"]');
    expect(codeRegion).not.toBeNull();
    expect(codeRegion?.querySelector('button[aria-label="Copy ts code"]')).not.toBeNull();
    expect(codeRegion?.querySelector("pre")?.getAttribute("translate")).toBe("no");
    expect(document.querySelector("[class*='proseCompact']")).not.toBeNull();
  });

  it("renders peer video paths and captions literally without lexing a Markdown link", () => {
    const lexer = vi.spyOn(marked, "lexer");
    const item = toTimelineItem(
      makeToolCall("m4", {
        name: "agent_message",
        status: "completed",
        agentMessage: {
          event: "message",
          sender: { id: "s1", title: "worker" },
          text: [
            "[Recording](file:///example/clip.mp4)",
            "[Take](file:///example/clip%231.mp4)",
            "[**Final** <em>cut</em>](file:///example/clip%3F.mp4)",
            "[](file:///example/take%20%281%29%2523.mp4)",
            "[Invalid](file:///example/bad%00name.mp4)",
            "[Share](file:////server/share.mp4)",
            "[External](https://example.org/movie.mp4)",
          ].join("\n\n"),
        },
      }),
      "13",
    );

    dispose = render(
      () => <TimelineRow item={item} hostId="srv_gpu" threads={[]} />,
      document.body,
    );

    const toggle = document.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    toggle.click();
    flushSync();

    expect(lexer).not.toHaveBeenCalled();
    expect([...document.querySelectorAll("video")].map((video) => video.src)).toEqual([
      "https://example.org/movie.mp4",
    ]);
    const links = [...document.querySelectorAll<HTMLButtonElement>("button.ren-file-link")];
    expect(links.map((el) => [el.textContent, el.dataset.filePath])).toEqual([
      ["Recording", "/example/clip.mp4"],
      ["Take", "/example/clip#1.mp4"],
      ["**Final** <em>cut</em>", "/example/clip?.mp4"],
      ["take (1)%23.mp4", "/example/take (1)%23.mp4"],
    ]);
    for (const link of links) {
      expect(link.getAttribute("aria-description")).toBe(link.dataset.filePath);
      expect(link.getAttribute("translate")).toBe("no");
    }
  });
});

describe("thread message arrival motion", () => {
  it("forwards lift arrival motion from TimelineRow to the card and clears it on animation end", () => {
    const item = toTimelineItem(
      makeToolCall("m5", {
        name: "agent_message",
        status: "completed",
        agentMessage: { event: "finished", sender: { id: "s1", title: "worker" }, text: "Done." },
      }),
      "14",
    );
    dispose = render(
      () => <TimelineRow item={item} arrival={arrivalMotion(item)} threads={[]} />,
      document.body,
    );
    const card = document.querySelector<HTMLElement>("[class*='threadMessageCard']")!;
    expect(card.getAttribute("data-arrive")).toBe("lift");
    card.dispatchEvent(new Event("animationend"));
    flushSync();
    expect(card.hasAttribute("data-arrive")).toBe(false);
  });

  it("places timestamps in the right-aligned below-card footer, pairs them with Copy, omits empty footers, and wires active search state", () => {
    const ts = new Date().toISOString();
    const emptyItem = {
      ...toTimelineItem(
        makeToolCall("m6", {
          name: "agent_message",
          status: "completed",
          agentMessage: { event: "finished", sender: { id: "s1", title: "Token audit" }, text: "" },
        }),
        "15",
      ),
      timestamp: ts,
    };
    const bodyItem = {
      ...toTimelineItem(
        makeToolCall("m7", {
          name: "agent_message",
          status: "completed",
          agentMessage: {
            event: "message",
            sender: { id: "s1", title: "Token audit" },
            text: "All checks passed.",
          },
        }),
        "16",
      ),
      timestamp: ts,
    };
    const timelessEmptyItem = toTimelineItem(
      makeToolCall("m8", {
        name: "agent_message",
        status: "completed",
        agentMessage: { event: "finished", sender: { id: "s1", title: "Token audit" }, text: "" },
      }),
      "17",
    );
    dispose = render(
      () => (
        <>
          <TimelineRow item={emptyItem} searchActive threads={[]} />
          <TimelineRow item={bodyItem} threads={[]} />
          <TimelineRow item={timelessEmptyItem} threads={[]} />
        </>
      ),
      document.body,
    );

    const emptyBlock = document.querySelector<HTMLElement>(
      `[data-timeline-key="${emptyItem.key}"]`,
    )!;
    expect(emptyBlock.dataset.searchMatch).toBe("active");
    expect(emptyBlock.querySelector("[class*='threadMessageCard'] time")).toBeNull();
    const emptyFooter = emptyBlock.querySelector<HTMLElement>("[class*='footer']")!;
    expect(emptyFooter.className).toContain("right");
    expect(emptyFooter.querySelector("time")?.dateTime).toBe(ts);
    expect(emptyFooter.querySelector('button[aria-label="Copy message"]')).toBeNull();

    const bodyBlock = document.querySelector<HTMLElement>(`[data-timeline-key="${bodyItem.key}"]`)!;
    expect(bodyBlock.querySelectorAll("time")).toHaveLength(1);
    expect(bodyBlock.querySelector("[class*='threadMessageCard'] time")).toBeNull();
    const bodyFooter = bodyBlock.querySelector<HTMLElement>("[class*='footer']")!;
    expect(bodyFooter.className).toContain("right");
    expect(bodyFooter.querySelector("time")?.dateTime).toBe(ts);
    expect(bodyFooter.querySelector('button[aria-label="Copy message"]')).not.toBeNull();

    const timelessBlock = document.querySelector<HTMLElement>(
      `[data-timeline-key="${timelessEmptyItem.key}"]`,
    )!;
    expect(timelessBlock.querySelector("[class*='footer']")).toBeNull();
  });
});
