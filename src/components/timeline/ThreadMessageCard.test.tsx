import type { RenAgent } from "@ren/client";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { PrimaryHostContext } from "../../lib/daemon/hostRef";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { bindThreadLinks, setThreadLinkHandler } from "../../lib/threads/threadLinks";
import { arrivalMotion } from "../../lib/timeline/arrivals";
import { toTimelineItem } from "../../lib/timeline/timeline";
import { makeToolCall } from "../../test/builders";
import { TimelineRow } from "./TimelineRow";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("thread message from an archived sender", () => {
  it("shows the sender's title when the saved row has none", async () => {
    const item = toTimelineItem(
      makeToolCall("m0", {
        name: "agent_message",
        status: "completed",
        agentMessage: { event: "message", sender: { id: "s1" }, text: "Done training." },
      }),
      "9",
    );
    const fetchAgent = vi.fn(async () => ({
      agent: { id: "s1", title: "Archived captain", provider: "claude", model: "opus" },
    }));
    const client = { fetchAgent } as unknown as RenDaemonClient;

    dispose = render(() => <TimelineRow item={item} client={client} threads={[]} />, document.body);

    const link = () =>
      document.querySelector<HTMLElement>('button[data-thread-id="s1"]:not([data-thread-card])')!;
    expect(link().textContent).toContain("Another thread");
    await vi.waitFor(() => expect(link().textContent).toContain("Archived captain"));
    expect(document.body.textContent).not.toContain("Another thread");
    expect(fetchAgent).toHaveBeenCalledTimes(1);
  });

  it("keeps the title saved with the message over an older one from the lookup", async () => {
    const item = toTimelineItem(
      makeToolCall("m0", {
        name: "agent_message",
        status: "completed",
        agentMessage: { event: "message", sender: { id: "s1", title: "Renamed" }, text: "Done." },
      }),
      "9",
    );
    const found = Promise.resolve({
      agent: { id: "s1", title: "First", provider: "claude", model: "opus" },
    });
    const client = { fetchAgent: () => found } as unknown as RenDaemonClient;

    dispose = render(() => <TimelineRow item={item} client={client} threads={[]} />, document.body);
    await found;
    await new Promise((resolve) => setTimeout(resolve, 0));

    const link = document.querySelector<HTMLElement>(
      'button[data-thread-id="s1"]:not([data-thread-card])',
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
        agentMessage: { event: "message", sender: { id: "s1" }, text: "Done training." },
      }),
      "10",
    );
    const sender = {
      id: "srv_gpu:s1",
      title: "GPU trainer",
      provider: "claude",
      model: "opus",
      cwd: "/home/peer",
    } as unknown as RenAgent;
    const fetchAgent = vi.fn(async () => null);
    const client = { fetchAgent } as unknown as RenDaemonClient;

    dispose = render(
      () => <TimelineRow item={item} hostId="srv_gpu" client={client} threads={[sender]} />,
      document.body,
    );

    expect(document.body.textContent).toContain("GPU trainer");
    expect(fetchAgent).not.toHaveBeenCalled();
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
    const fetchAgent = vi.fn(async () => null);
    const client = { fetchAgent } as unknown as RenDaemonClient;
    const follow = vi.fn();
    const unhandle = setThreadLinkHandler({ follow, describe: vi.fn(), resolve: (ref) => ref });
    const unbind = bindThreadLinks(document);
    const unmount = render(
      () => (
        <PrimaryHostContext.Provider value={() => "srv_self"}>
          <div data-host-id="srv_gpu">
            <TimelineRow
              item={senderFrom(serverId)}
              hostId="srv_gpu"
              client={client}
              threads={[]}
            />
          </div>
        </PrimaryHostContext.Provider>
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
    return { fetchAgent, follow, link };
  };

  it("keeps a sender from this host on this host, even when it is not listed", () => {
    const { fetchAgent, follow, link } = mountFollowing("srv_self");
    expect(link.dataset.threadId).toBe("s1");
    expect(fetchAgent).toHaveBeenCalledWith({ agentId: "s1" });
    expect(follow).toHaveBeenCalledTimes(1);
    const firstCall = must(follow.mock.calls[0], "first follow call");
    expect(firstCall[0]).toBe("s1");
    expect(firstCall[2]).toBeUndefined();
  });

  it("keys a sender from a third host on that host rather than the thread's", () => {
    const { fetchAgent, follow, link } = mountFollowing("srv_ci");
    expect(link.dataset.threadId).toBe("srv_ci:s1");
    expect(fetchAgent).toHaveBeenCalledWith({ agentId: "srv_ci:s1" });
    expect(follow.mock.calls[0]?.[0]).toBe("srv_ci:s1");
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

    const codeRegion = document.querySelector<HTMLElement>('[role="region"][aria-label="ts code"]');
    expect(codeRegion).not.toBeNull();
    expect(codeRegion?.querySelector('button[aria-label="Copy ts code"]')).not.toBeNull();
    expect(codeRegion?.querySelector("pre")?.getAttribute("translate")).toBe("no");
    expect(document.querySelector("[class*='proseCompact']")).not.toBeNull();
  });

  it("falls back to host-aware file links (preserving # and ? in filenames) instead of dropping local video links on a remote host", () => {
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
            "[Final](file:///example/clip%3F.mp4)",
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

    expect(document.querySelector("video")).toBeNull();
    const links = [...document.querySelectorAll<HTMLButtonElement>("button.ren-file-link")];
    expect(links.map((el) => [el.textContent, el.dataset.filePath])).toEqual([
      ["Recording", "/example/clip.mp4"],
      ["Take", "/example/clip#1.mp4"],
      ["Final", "/example/clip?.mp4"],
    ]);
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
    expect(card.hasAttribute("data-arrive")).toBe(false);
  });
});
