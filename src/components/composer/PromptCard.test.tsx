import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { PromptRequest } from "../../lib/composer/prompts";
import { PromptCard } from "./PromptCard";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const plan: PromptRequest = {
  id: "permission-plan",
  provider: "claude",
  name: "ExitPlanMode",
  kind: "plan",
  input: { plan: "![plot](/home/peer/plot.png)" },
  metadata: { planText: "![plot](/home/peer/plot.png)" },
  actions: [
    {
      id: "implement",
      label: "Implement",
      behavior: "allow",
      variant: "primary",
      intent: "implement",
    },
    { id: "reject", label: "Reject", behavior: "deny", variant: "danger", intent: "dismiss" },
  ],
};

describe("PromptCard on a remote thread", () => {
  it("reads a plan's images through the owning host instead of this host's server", () => {
    const readFile = vi.fn(
      () => new Promise<never>(() => {}),
    ) as unknown as RenDaemonClient["readFile"];
    dispose = render(
      () => (
        <PromptCard
          threadId="srv_gpu:remote-1"
          hostId="srv_gpu"
          readFile={readFile}
          cwd="/home/peer"
          threads={[]}
          requests={[plan]}
          disabled={false}
          onRespond={async () => {}}
        />
      ),
      document.body,
    );
    const sources = [...document.body.querySelectorAll("img")].map(
      (img) => img.getAttribute("src") ?? "",
    );
    expect(sources.some((src) => src.includes("/local-image"))).toBe(false);
    expect(readFile).toHaveBeenCalledWith(
      "/home/peer",
      "plot.png",
      undefined,
      expect.any(Number),
      expect.any(Number),
    );
  });

  it("keeps an outgoing plan on its own host while the next thread on another host takes over", () => {
    const peerRead = vi.fn(
      () => new Promise<never>(() => {}),
    ) as unknown as RenDaemonClient["readFile"];
    const primaryRead = vi.fn(
      () => new Promise<never>(() => {}),
    ) as unknown as RenDaemonClient["readFile"];
    const [peer, setPeer] = createSignal(true);
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    dispose = render(
      () => (
        <PromptCard
          threadId={peer() ? "srv_gpu:remote-1" : "local-1"}
          hostId={peer() ? "srv_gpu" : null}
          readFile={peer() ? peerRead : primaryRead}
          cwd={peer() ? "/home/peer" : "/Users/me"}
          threads={[]}
          requests={peer() ? [plan] : []}
          disabled={false}
          onRespond={async () => {}}
        />
      ),
      document.body,
    );
    setPeer(false);
    const seen: string[] = [];
    for (const record of observer.takeRecords()) {
      const nodes = [record.target, ...record.addedNodes].filter(
        (n): n is Element => n instanceof Element,
      );
      for (const node of nodes) {
        for (const img of [node, ...node.querySelectorAll("img")]) {
          if (img.tagName === "IMG") seen.push(img.getAttribute("src") ?? "");
        }
      }
    }
    observer.disconnect();
    expect(primaryRead).not.toHaveBeenCalled();
    expect(seen.filter((src) => src.includes("/local-image"))).toEqual([]);
  });
});

describe("PromptCard responses", () => {
  it("shows a delayed spinner on the pressed action, blocks the others, and releases them on failure", async () => {
    vi.useFakeTimers();
    let fail!: (err: Error) => void;
    const onRespond = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)));
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={[plan]}
          disabled={false}
          onRespond={onRespond}
        />
      ),
      document.body,
    );
    const button = (label: string) =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent === label,
      )!;
    button("Implement").click();
    button("Implement").click();
    button("Reject").click();
    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(button("Implement").disabled).toBe(true);
    expect(button("Reject").disabled).toBe(true);
    expect(button("Implement").getAttribute("aria-busy")).toBe("true");
    expect(button("Implement").querySelector("[data-status]")).toBeNull();
    vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
    expect(button("Implement").querySelector("[data-status=pending]")).not.toBeNull();
    expect(button("Reject").getAttribute("aria-busy")).toBeNull();
    fail(new Error("offline"));
    await vi.runAllTimersAsync();
    expect(button("Implement").disabled).toBe(false);
    expect(button("Implement").getAttribute("aria-busy")).toBeNull();
    vi.useRealTimers();
  });
});
