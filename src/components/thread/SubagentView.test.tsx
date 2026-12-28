import { fakeRoutedClient } from "../../test/fakeDaemon";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessSubagentInfo, RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import SubagentView from "./SubagentView";
import styles from "./SubagentView.module.css";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const SUBAGENT: HarnessSubagentInfo = {
  id: "sub-1",
  provider: "codex",
  model: null,
  title: "Audit bottom space",
  subtitle: "Codex",
  status: "completed",
  createdAt: "2026-12-18T10:00:00.000Z",
  cwd: "/tmp/repo",
};

const page = (rows: Array<{ seq: number; item: Record<string, unknown> }>, hasOlder = false) => ({
  epoch: "e1",
  window: { maxSeq: rows.at(-1)?.seq ?? 0 },
  startCursor: rows[0] ? { epoch: "e1", seq: rows[0].seq } : null,
  rows: rows.map((r) => ({ ...r, timestamp: "2026-12-18T10:00:02.000Z" })),
  hasOlder,
});

function mountView(opts: {
  client: RoutedRenDaemonClient;
  parentThreadId?: string;
  subagent?: HarnessSubagentInfo;
  cwd?: string;
  onTimeline?: (
    handler: (ref: { parentAgentId: string; subagentId: string }) => void,
  ) => () => void;
}) {
  dispose = render(
    () => (
      <SubagentView
        client={opts.client}
        subscription="ready"
        parentThreadId={opts.parentThreadId ?? "parent-1"}
        subagent={opts.subagent ?? SUBAGENT}
        cwd={opts.cwd ?? "/tmp/repo"}
        threads={[]}
        onTimeline={opts.onTimeline ?? (() => () => {})}
        onRecover={() => {}}
      />
    ),
    host,
  );
}

function setupReveal() {
  const frames = stubFrames();
  const fetch = vi.fn(() => new Promise((resolve) => (resolveFetch = resolve)));
  let resolveFetch: ((value: unknown) => void) | undefined;
  const client = fakeRoutedClient({ fetchProviderSubagentTimeline: fetch });
  mountView({ client });
  const attachScroll = (el: HTMLElement) => {
    let scrollHeight = 2000;
    let scrollTop = 0;
    Object.defineProperties(el, {
      scrollHeight: { configurable: true, get: () => scrollHeight },
      clientHeight: { configurable: true, get: () => 500 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, Math.max(0, scrollHeight - 500)));
        },
      },
    });
    return {
      setScrollHeight: (next: number) => (scrollHeight = next),
      getScrollTop: () => scrollTop,
    };
  };
  return { frames, getResolve: () => resolveFetch, attachScroll };
}

describe("SubagentView", () => {
  it("renders a settled trailing assistant message until successive snapshots grow while running", async () => {
    vi.useFakeTimers();
    const handlers = new Set<(ref: { parentAgentId: string; subagentId: string }) => void>();
    let calls = 0;
    const client = fakeRoutedClient({
      fetchProviderSubagentTimeline: vi.fn().mockImplementation(async () => {
        calls += 1;
        return {
          ...page([
            {
              seq: 1,
              item: {
                type: "assistant_message",
                text: calls === 1 ? "Here is **grow" : "Here is **growing",
                messageId: "a1",
              },
            },
          ]),
          reset: calls > 1,
        };
      }),
    });
    mountView({
      client,
      subagent: { ...SUBAGENT, status: "running" },
      onTimeline: (handler) => {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    });
    await vi.waitFor(() =>
      expect(document.querySelector('[role="region"]')?.textContent).toContain("Here is **grow"),
    );
    expect(document.querySelector('[role="region"] strong')).toBeNull();
    for (const handler of handlers) handler({ parentAgentId: "parent-1", subagentId: SUBAGENT.id });
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() =>
      expect(document.querySelector('[role="region"] strong')?.textContent).toBe("growing"),
    );
  });

  it("shows that a running subagent is working before its first reply, and stops once it ends", async () => {
    const client = fakeRoutedClient({
      fetchProviderSubagentTimeline: vi.fn().mockResolvedValue(
        page([
          { seq: 1, item: { type: "user_message", text: "Audit the repo", messageId: "u1" } },
          { seq: 2, item: { type: "assistant_message", text: "Checking now.", messageId: "a1" } },
        ]),
      ),
    });
    const [status, setStatus] = createSignal("running");
    mountView({
      client,
      get subagent() {
        return { ...SUBAGENT, status: status() };
      },
    });
    const region = await vi.waitUntil(() => document.querySelector<HTMLElement>('[role="region"]'));
    await vi.waitFor(() => expect(region.querySelector("[data-working-status]")).toBeTruthy());
    expect(region.querySelectorAll('button[aria-label="Copy message"]')).toHaveLength(1);
    setStatus("completed");
    await vi.waitFor(() => expect(region.querySelector("[data-working-status]")).toBeNull());
    expect(region.querySelectorAll('button[aria-label="Copy message"]')).toHaveLength(2);
    expect(region.textContent).toContain("Audit the repo");
  });

  it("keeps the column hidden until first snap, settles while stuck, and respects user scroll/touch/scrollbar drags", async () => {
    const r = setupReveal();
    const region = await vi.waitFor(() => document.querySelector<HTMLElement>('[role="region"]')!);
    const column = region.firstElementChild as HTMLElement;
    const scroller = r.attachScroll(region);
    expect(column.classList.contains(styles.columnHidden ?? "")).toBe(true);

    await vi.waitFor(() => expect(r.getResolve()).toBeDefined());
    r.getResolve()!(
      page([
        { seq: 1, item: { type: "assistant_message", text: "Settled reply.", messageId: "a1" } },
      ]),
    );
    await vi.waitFor(() => expect(region.textContent).toContain("Settled reply."));
    r.frames.flush();
    expect(scroller.getScrollTop()).toBe(1500);
    expect(column.classList.contains(styles.columnReady ?? "")).toBe(true);

    scroller.setScrollHeight(2200);
    r.frames.flush();
    expect(scroller.getScrollTop()).toBe(1700);

    region.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    region.scrollTop = 400;
    region.dispatchEvent(new Event("scroll"));
    scroller.setScrollHeight(2400);
    r.frames.flush();
    expect(scroller.getScrollTop()).toBe(400);
    expect(region.classList.contains(styles.bodyAnchored ?? "")).toBe(true);

    region.dispatchEvent(
      Object.assign(new Event("touchstart"), {
        touches: [{ identifier: 1, clientY: 300 }],
        changedTouches: [{ identifier: 1, clientY: 300 }],
      }),
    );
    scroller.setScrollHeight(2600);
    r.frames.flush();
    expect(scroller.getScrollTop()).toBe(400);

    dispose?.();
    dispose = null;
    expect(r.frames.pending()).toBe(0);
  });

  it("swaps Load earlier for Retry on failure and recovers on retry", async () => {
    const rows = Array.from({ length: 24 }, (_, i) => ({
      seq: 100 + i,
      item:
        i % 2 === 0
          ? { type: "user_message", text: `Ask ${i}`, messageId: `u${i}` }
          : { type: "assistant_message", text: `Reply ${i}`, messageId: `a${i}` },
    }));
    const tail = page(rows, true);
    let resolveRetry!: () => void;
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(tail)
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(
        () =>
          new Promise(
            (resolve) => (resolveRetry = () => resolve({ ...tail, rows: [], hasOlder: false })),
          ),
      );
    mountView({
      client: fakeRoutedClient({ fetchProviderSubagentTimeline: fetchPage }),
    });

    const loadEarlier = await vi.waitFor(() => {
      const btn = [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Load earlier messages"),
      );
      expect(btn).toBeTruthy();
      return btn!;
    });
    loadEarlier.click();
    const banner = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[role="region"] [role="alert"]');
      expect(el).toBeTruthy();
      return el!;
    });
    [...banner.querySelectorAll("button")].find((b) => b.textContent === "Retry")!.click();
    await vi.waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(3));
    expect(document.querySelector('[role="region"] [role="alert"]')).toBeNull();
    resolveRetry();
  });

  it("paces TurnStatusRow working status and active StepsGroup headers in SubagentView and flushes when the subagent completes", async () => {
    vi.useFakeTimers();
    const handlers = new Set<(ref: { parentAgentId: string; subagentId: string }) => void>();
    const snapshots = [
      page([
        { seq: 1, item: { type: "user_message", text: "Audit", messageId: "u1" } },
        {
          seq: 2,
          item: {
            type: "tool_call",
            callId: "c1",
            name: "Read",
            status: "completed",
            detail: { type: "read", filePath: "/tmp/repo/a.ts" },
          },
        },
        {
          seq: 3,
          item: {
            type: "tool_call",
            callId: "c2",
            name: "shell",
            status: "running",
            detail: { type: "shell", command: "pnpm test" },
          },
        },
      ]),
      page([
        { seq: 1, item: { type: "user_message", text: "Audit", messageId: "u1" } },
        {
          seq: 2,
          item: {
            type: "tool_call",
            callId: "c1",
            name: "Read",
            status: "completed",
            detail: { type: "read", filePath: "/tmp/repo/a.ts" },
          },
        },
        {
          seq: 3,
          item: {
            type: "tool_call",
            callId: "c2",
            name: "shell",
            status: "completed",
            detail: { type: "shell", command: "pnpm test", exitCode: 0 },
          },
        },
        { seq: 4, item: { type: "reasoning", text: "**Comparing headers**" } },
      ]),
      page([
        { seq: 1, item: { type: "user_message", text: "Audit", messageId: "u1" } },
        {
          seq: 2,
          item: {
            type: "tool_call",
            callId: "c1",
            name: "Read",
            status: "completed",
            detail: { type: "read", filePath: "/tmp/repo/a.ts" },
          },
        },
        {
          seq: 3,
          item: {
            type: "tool_call",
            callId: "c2",
            name: "shell",
            status: "completed",
            detail: { type: "shell", command: "pnpm test", exitCode: 0 },
          },
        },
        {
          seq: 4,
          item: {
            type: "tool_call",
            callId: "c3",
            name: "Read",
            status: "completed",
            detail: { type: "read", filePath: "/tmp/repo/b.ts" },
          },
        },
      ]),
    ];
    let step = 0;
    const client = fakeRoutedClient({
      fetchProviderSubagentTimeline: vi.fn().mockImplementation(async () => ({
        ...snapshots[step],
        reset: step > 0,
      })),
    });
    const [status, setStatus] = createSignal("running");
    mountView({
      client,
      get subagent() {
        return { ...SUBAGENT, status: status() };
      },
      onTimeline: (handler) => {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    });
    const emit = async (nextStep: number) => {
      step = nextStep;
      for (const handler of handlers)
        handler({ parentAgentId: "parent-1", subagentId: SUBAGENT.id });
      await vi.advanceTimersByTimeAsync(400);
    };

    await vi.advanceTimersByTimeAsync(0);
    const region = document.querySelector<HTMLElement>('[role="region"]')!;
    const groupBtn = () => region.querySelector<HTMLElement>("[data-steps-group] button")!;
    const statusRow = () => region.querySelector<HTMLElement>("[data-working-status]")!;
    expect(statusRow().textContent).toContain("Working…");
    expect(groupBtn().textContent).toContain("Read a.ts");
    expect(groupBtn().textContent).toContain(", 1 running");

    await emit(1);
    expect(statusRow().textContent).toContain("Working…");
    expect(groupBtn().textContent).toContain(", 1 running");

    await vi.advanceTimersByTimeAsync(499);
    expect(statusRow().textContent).toContain("Working…");
    expect(groupBtn().textContent).toContain(", 1 running");

    await vi.advanceTimersByTimeAsync(1);
    expect(statusRow().textContent).toContain("Comparing headers…");
    expect(groupBtn().textContent).toContain("Ran tests, read a.ts");
    expect(groupBtn().textContent).not.toContain("running");

    await emit(2);
    expect(statusRow().textContent).toContain("Comparing headers…");
    expect(groupBtn().textContent).toContain("Ran tests, read a.ts");

    setStatus("completed");
    expect(region.querySelector("[data-working-status]")).toBeNull();
    expect(groupBtn().textContent).toContain("Ran tests, read 2 files");

    dispose?.();
    dispose = null;
    expect(vi.getTimerCount()).toBe(0);
  });
});
