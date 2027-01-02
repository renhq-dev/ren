import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { createContentClickHandler } from "../../lib/shell/contentClicks";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { toTimelineItem } from "../../lib/timeline/timeline";
import * as subagents from "../../lib/threads/harnessSubagents";
import * as accounts from "../../lib/harnesses/harnessAccounts";
import * as mentions from "../../lib/composer/mentionWire";
import { makeThread, makeToolCall, makeToolItem } from "../../test/builders";
import { groupTimelineBlocks, type TimelineBlock } from "../../lib/timeline/turns";
import { RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import { PHONE_MEDIA_QUERY } from "../../lib/platform/media";
import { TimelineBlocks } from "./TimelineBlocks";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const baseProps = {
  cwd: null,
  working: false,
  streamingKey: null,
  footerHeldKey: null,
  footerReservedKey: null,
  statusLabel: null,
  promptStatus: null,
  turnStartMs: null,
  hydrating: false,
  isSearchActive: () => false,
  holdToggle: (apply: () => void) => apply(),
  client: null,
  skills: null,
  connState: "connected" as const,
  rewindModes: [],
  rewindBlocked: null,
};

describe("TimelineBlocks", () => {
  it("shows home-relative paths only for clipped TurnDiffStrip previews and leaves unavailable rows unexplained", async () => {
    const blocks = groupTimelineBlocks([
      ...["/Users/dev/shared/a.ts", "relative.ts"].map((filePath) =>
        makeToolItem(filePath, {
          name: "Edit",
          detail: { type: "edit", filePath, oldString: "old", newString: "new" },
        }),
      ),
      toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
    ]);
    dispose = render(
      () => <TimelineBlocks {...baseProps} blocks={blocks} renderedId="t" clientThreadId="t" />,
      document.body,
    );
    const diffSummary = await vi.waitFor(() => {
      const btn = document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]").item(1);
      expect(btn).not.toBeNull();
      return btn;
    });
    diffSummary.click();
    flushSync();
    const [preview, unavailable] =
      document.querySelectorAll<HTMLButtonElement>("button[data-file-kind]");
    expect(preview!.dataset.filePath).toBe("/Users/dev/shared/a.ts");
    expect(preview!.dataset.tooltip).toBe("~/shared/a.ts");
    expect(preview!.dataset.tooltipOverflow).toBe("true");
    expect(unavailable!.disabled).toBe(true);
    expect(unavailable!.dataset.tooltip).toBeUndefined();
  });

  it("renders TurnDiffStrip trailing drill-in chevron only on phone viewports", async () => {
    const blocks = groupTimelineBlocks([
      makeToolItem("e", {
        name: "Edit",
        detail: { type: "edit", filePath: "/repo/src/a.ts", oldString: "old", newString: "new" },
      }),
      toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
    ]);
    let phone = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (media: string) => ({
      get matches() {
        return media === PHONE_MEDIA_QUERY && phone;
      },
      media,
      addEventListener(_type: string, fn: () => void) {
        listeners.add(fn);
      },
      removeEventListener(_type: string, fn: () => void) {
        listeners.delete(fn);
      },
    }));
    const setPhone = (next: boolean) => {
      phone = next;
      for (const fn of listeners) fn();
    };
    dispose = render(
      () => (
        <TimelineBlocks
          {...baseProps}
          blocks={blocks}
          cwd="/repo"
          renderedId="t"
          clientThreadId="t"
          onReview={() => {}}
        />
      ),
      document.body,
    );
    const summary = await vi.waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        "[data-host-id] button[data-disclosure]",
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    summary.click();
    flushSync();
    const row = document.querySelector<HTMLButtonElement>('button[data-file-kind="code"]')!;
    const trailingChevron = () => row.querySelector(":scope > :last-child > svg");
    expect(trailingChevron()).toBeNull();

    setPhone(true);
    flushSync();
    expect(trailingChevron()).not.toBeNull();

    setPhone(false);
    flushSync();
    expect(trailingChevron()).toBeNull();
  });

  it.each([true, false])(
    "routes TurnDiffStrip Review and file rows to recorded turn review even offline (review %s)",
    async (withReview) => {
      const review = vi.fn();
      const preview = vi.fn();
      const [connected, setConnected] = createSignal(true);
      const [held, setHeld] = createSignal(true);
      const blocks = groupTimelineBlocks([
        makeToolItem("e", {
          name: "Edit",
          detail: { type: "edit", filePath: "/repo/src/a.ts", oldString: "old", newString: "new" },
        }),
        makeToolItem("t", { name: "Bash", detail: { type: "shell", command: "pnpm test" } }),
        toTimelineItem({ type: "assistant_message", text: "Done" }, "reply"),
      ]);
      const click = createContentClickHandler({
        stageHostId: () => null,
        openFilePreview: preview,
        openMediaViewer: vi.fn(),
      });
      dispose = render(
        () => (
          <div onClick={click}>
            <TimelineBlocks
              {...baseProps}
              blocks={blocks}
              cwd="/repo"
              renderedId="gpu:t"
              clientThreadId="gpu:t"
              footerHeldKey={held() ? "reply" : null}
              connected={connected()}
              onReview={withReview ? review : undefined}
            />
          </div>
        ),
        document.body,
      );
      const group = document.querySelector("[data-steps-group]")!;
      expect(group.textContent).toContain("+1");
      setHeld(false);
      flushSync();
      expect(group.textContent).not.toContain("+1");
      expect(group.textContent).toContain("tests");
      const summary = await vi.waitFor(() => {
        const el = document.querySelector<HTMLButtonElement>(
          '[data-host-id="gpu"] [aria-expanded]',
        );
        expect(el).not.toBeNull();
        return el!;
      });
      expect(summary.textContent).toContain("+1");
      const repeat = new KeyboardEvent("keydown", {
        key: "Enter",
        repeat: true,
        bubbles: true,
        cancelable: true,
      });
      summary.dispatchEvent(repeat);
      expect(repeat.defaultPrevented).toBe(true);
      const headerAction = summary.nextElementSibling as HTMLButtonElement | null;
      expect(Boolean(headerAction)).toBe(withReview);
      headerAction?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      summary.click();
      flushSync();
      expect(summary.getAttribute("aria-expanded")).toBe("true");
      const row = document.querySelector<HTMLButtonElement>('button[data-file-kind="code"]')!;
      expect(row.getAttribute("translate")).toBeNull();
      expect(Array.from(row.querySelectorAll('[translate="no"]'), (el) => el.textContent)).toEqual([
        "a.ts",
        "src",
      ]);
      expect(
        Array.from(row.querySelectorAll('[translate="no"] > [data-text]'), (el) =>
          el.getAttribute("data-text"),
        ),
      ).toEqual(["a", ".ts", "src", ""]);
      expect(row.querySelector(':scope > svg[aria-hidden="true"]')).not.toBeNull();
      expect(row.dataset.tooltipOverflow).toBe("true");
      row.click();
      flushSync();
      const expectedDiff = expect.objectContaining({ key: "reply", added: 1, removed: 1 });
      expect(review.mock.calls).toEqual(
        withReview
          ? [
              [expectedDiff, null, headerAction, false, { hostId: "gpu", cwd: "/repo" }],
              [expectedDiff, "src/a.ts", row, true, { hostId: "gpu", cwd: "/repo" }],
            ]
          : [],
      );
      expect(preview.mock.calls.map(([target]) => target)).toMatchObject(
        withReview ? [] : [{ path: "/repo/src/a.ts", origin: { kind: "remote", hostId: "gpu" } }],
      );
      setConnected(false);
      flushSync();
      row.focus();
      expect(document.activeElement).toBe(row);
      headerAction?.click();
      row.click();
      expect(row.dataset.tooltipOverflow).toBe(withReview ? "true" : undefined);
      expect(row.dataset.tooltip).toBe(
        withReview ? "src/a.ts" : row.getAttribute("aria-description"),
      );
      expect(review).toHaveBeenCalledTimes(withReview ? 4 : 0);
      expect(preview).toHaveBeenCalledTimes(withReview ? 0 : 1);
      summary.click();
      flushSync();
      expect(summary.getAttribute("aria-expanded")).toBe("false");
    },
  );

  it("explains the source location on message forks and replaces the detail during an outage", () => {
    const thread = makeThread("gpu:t");
    const [online, setOnline] = createSignal(true);
    const [worktree, setWorktree] = createSignal(false);
    const [host, setHost] = createSignal<string | null>(null);
    const blocks = groupTimelineBlocks([
      toTimelineItem(
        { type: "user_message", messageId: "u", clientMessageId: "u", text: "Message" },
        "user",
        undefined,
        { epoch: "e1", seqStart: 1, seqEnd: 1 },
      ),
    ]);
    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            forkLocation: () => ({ worktree: worktree(), host: host() }),
          }}
        >
          <TimelineBlocks
            {...baseProps}
            threads={[thread]}
            blocks={blocks}
            renderedId={thread.id}
            clientThreadId={thread.id}
            connState={online() ? "connected" : "error"}
            onFork={() => Promise.resolve()}
          />
        </HostRuntimeContext>
      ),
      document.body,
    );
    const fork = document.querySelector<HTMLButtonElement>("[data-tooltip-detail]")!;
    const title = fork.dataset.tooltip;
    expect(fork.dataset.tooltipDetail).toMatch(/directory/);
    setWorktree(true);
    flushSync();
    expect(fork.dataset.tooltipDetail).toMatch(/worktree/);
    setHost("Studio");
    flushSync();
    expect(fork.dataset.tooltipDetail).toContain("Studio");
    setOnline(false);
    flushSync();
    expect(fork.dataset.tooltip).toBe(title);
    expect(fork.dataset.tooltipDetail).not.toContain("Studio");
    expect(fork.dataset.tooltipTone).toBe("warn");
    expect(fork.getAttribute("aria-disabled")).toBe("true");
  });

  it("freezes the visible turn clock and shimmer through an outage", () => {
    vi.useFakeTimers();
    try {
      const [connected, setConnected] = createSignal(true);
      const start = Date.now() - 7000;
      dispose = render(
        () => (
          <TimelineBlocks
            {...baseProps}
            connected={connected()}
            blocks={[]}
            renderedId="local"
            clientThreadId="local"
            working
            showWorking
            turnStartMs={start}
          />
        ),
        document.body,
      );
      const row = document.querySelector("[data-working-status]")!;
      expect(row.querySelector("[data-shimmer]")).toBeTruthy();
      setConnected(false);
      flushSync();
      vi.advanceTimersByTime(RECONNECT_NOTICE_DELAY_MS);
      flushSync();
      expect(row.querySelector("[data-shimmer]")).toBeNull();
      const frozen = row.textContent;
      vi.advanceTimersByTime(3000);
      flushSync();
      expect(row.textContent).toBe(frozen);
      setConnected(true);
      flushSync();
      expect(row.textContent).not.toBe(frozen);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips harness identity for ordinary messages and keeps mentions stable during streaming", () => {
    const resolve = vi.spyOn(accounts, "resolveHarnessIdentity");
    const parse = vi.spyOn(mentions, "parseUserMessageMentions");
    const thread = makeThread("current", { provider: "codex" });
    const other = makeThread("abcdef01-2345-4000-8000-000000000001");
    const [threads, setThreads] = createSignal([thread, other]);
    const history = Array.from({ length: 20 }, (_, i): TimelineBlock => ({
      kind: "item",
      key: String(i),
      isTurnStart: true,
      isTurnEnd: false,
      item: {
        key: String(i),
        type: "user_message",
        text: `/review [@Other](thread://${other.id.slice(0, 13)})`,
      },
    }));
    const [tail, setTail] = createSignal("first");
    const blocks = (): TimelineBlock[] => [
      ...history,
      {
        kind: "item",
        key: "tail",
        isTurnStart: false,
        isTurnEnd: true,
        item: { key: "tail", type: "assistant_message", text: tail() },
      },
    ];
    dispose = render(
      () => (
        <TimelineBlocks
          {...baseProps}
          blocks={blocks()}
          threads={threads()}
          renderedId={thread.id}
          working
          streamingKey="tail"
          clientThreadId={thread.id}
          hydrating
        />
      ),
      document.body,
    );
    expect(parse).toHaveBeenCalledTimes(history.length);
    expect(resolve).not.toHaveBeenCalled();
    parse.mockClear();
    setTail("first chunk");
    flushSync();
    expect(document.body.textContent).toContain("first chunk");
    expect(resolve).not.toHaveBeenCalled();
    setThreads([
      { ...other, title: "renamed" },
      { ...thread, status: "running" },
    ]);
    expect(resolve).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
    const mention = () =>
      document.querySelector("[data-thread-id]")?.getAttribute("data-thread-id");
    expect(mention()).toBe(other.id);
    setThreads([thread]);
    flushSync();
    expect(mention()).toBe(other.id.slice(0, 13));
    setThreads([{ ...thread, provider: "claude" }, other]);
    flushSync();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("completes open markdown only while streamingKey matches the row", () => {
    const reply = toTimelineItem(
      { type: "assistant_message", text: "Here is **bold text", messageId: "m1" },
      "e1:2",
    );
    const blocks: TimelineBlock[] = [
      { kind: "item", key: reply.key, item: reply, isTurnEnd: true, isTurnStart: true },
    ];
    const [streamingKey, setStreamingKey] = createSignal<string | null>(reply.key);
    dispose = render(
      () => (
        <TimelineBlocks
          {...baseProps}
          blocks={blocks}
          renderedId="t1"
          clientThreadId="t1"
          working
          streamingKey={streamingKey()}
        />
      ),
      document.body,
    );
    expect(document.body.querySelector("strong")?.textContent).toBe("bold text");
    setStreamingKey(null);
    flushSync();
    expect([
      document.body.querySelector("strong"),
      document.body.textContent?.includes("**bold text"),
    ]).toEqual([null, true]);
  });

  it.each(["local", "peer:remote"])(
    "resolves streaming and settled file links against the displayed cwd on %s",
    (id) => {
      const reply = toTimelineItem(
        {
          type: "assistant_message",
          text: "[manifest](package.json) [guide](./My%20Guide.md#L10)\n\n[lines](src/./foo.ts#L1-L5) [parent](../sibling.ts)",
          messageId: "m1",
        },
        "e1:2",
      );
      const [cwd, setCwd] = createSignal<string | null>(null);
      const [streaming, setStreaming] = createSignal(true);
      dispose = render(
        () => (
          <TimelineBlocks
            {...baseProps}
            blocks={[
              { kind: "item", key: reply.key, item: reply, isTurnEnd: true, isTurnStart: true },
            ]}
            renderedId={id}
            clientThreadId={id}
            cwd={cwd()}
            working={streaming()}
            streamingKey={reply.key}
          />
        ),
        document.body,
      );
      const files = () =>
        [...document.querySelectorAll<HTMLElement>("button[data-file-path]")].map(({ dataset }) => [
          dataset.filePath,
          dataset.fileLine,
          dataset.fileLineEnd,
        ]);
      expect(files()).toEqual([]);
      for (const live of [true, false]) {
        setStreaming(live);
        for (const dir of ["/work/a", "/work/b"]) {
          setCwd(dir);
          flushSync();
          expect(files()).toEqual([
            [`${dir}/package.json`, undefined, undefined],
            [`${dir}/My Guide.md`, "10", undefined],
            [`${dir}/src/foo.ts`, "1", "5"],
            ["/work/sibling.ts", undefined, undefined],
          ]);
        }
      }
    },
  );

  it("withholds remote file reads until clientThreadId matches renderedId", () => {
    const reply = toTimelineItem(
      { type: "assistant_message", text: "![plot](/home/peer/plot.png)", messageId: "m1" },
      "e1:2",
    );
    const readFile = vi.fn(() => new Promise<never>(() => {}));
    const [clientThreadId, setClientThreadId] = createSignal<string | null>("local-1");
    dispose = render(
      () => (
        <TimelineBlocks
          {...baseProps}
          blocks={[
            { kind: "item", key: reply.key, item: reply, isTurnEnd: true, isTurnStart: true },
          ]}
          renderedId="srv_gpu:remote-1"
          clientThreadId={clientThreadId()}
          client={fakeRoutedClient({ readFile })}
        />
      ),
      document.body,
    );
    expect(readFile).not.toHaveBeenCalled();
    setClientThreadId("srv_gpu:remote-1");
    flushSync();
    expect(readFile).toHaveBeenCalledWith(
      "/",
      "/home/peer/plot.png",
      undefined,
      expect.any(Number),
      expect.any(Number),
    );
  });

  it("marks turn breaks before subsequent user messages and keeps StepsGroup DOM node and open state across updates/switches/remounts", () => {
    const turn = (withReply: boolean) =>
      groupTimelineBlocks([
        toTimelineItem(
          { type: "user_message", text: "go", messageId: "u1" },
          "1",
          "2026-01-01T00:00:00Z",
        ),
        toTimelineItem(makeToolCall("c1"), "2"),
        toTimelineItem(
          makeToolCall("c2", { name: "shell", status: withReply ? "completed" : "running" }),
          "3",
        ),
        ...(withReply
          ? [
              toTimelineItem(
                { type: "assistant_message", text: "done", messageId: "a1" },
                "4",
                "2026-01-01T00:00:05Z",
              ),
              toTimelineItem(
                { type: "user_message", text: "next", messageId: "u2" },
                "5",
                "2026-01-01T00:01:00Z",
              ),
            ]
          : []),
      ]);
    const [blocks, setBlocks] = createSignal<readonly TimelineBlock[]>(turn(false));
    const [working, setWorking] = createSignal(true);
    const [renderedId, setRenderedId] = createSignal<string | null>("fold-a");
    const mountOnce = () =>
      render(
        () => (
          <TimelineBlocks
            {...baseProps}
            blocks={blocks()}
            renderedId={renderedId()}
            clientThreadId={renderedId()}
            working={working()}
            statusLabel="Running…"
          />
        ),
        document.body,
      );
    dispose = mountOnce();

    const group = document.body.querySelector<HTMLElement>("[data-steps-group]")!;
    const header = () =>
      document.body.querySelector<HTMLElement>("[data-steps-group] button[aria-expanded]")!;
    expect(header().getAttribute("aria-expanded")).toBe("false");
    header().click();
    flushSync();
    const row0 = document.body.querySelector("[class*='stepRow']")!;
    setBlocks(turn(true));
    setWorking(false);
    flushSync();
    expect([
      document.body.querySelector("[data-steps-group]") === group,
      header().getAttribute("aria-expanded"),
      document.body.querySelector("[class*='stepRow']") === row0,
    ]).toEqual([true, "true", true]);
    expect(
      [...document.body.querySelectorAll("[class*='userBlock']")].map((el) =>
        el.className.includes("turnStart"),
      ),
    ).toEqual([false, true]);

    setRenderedId("fold-b");
    flushSync();
    expect(header().getAttribute("aria-expanded")).toBe("false");
    setRenderedId("fold-a");
    flushSync();
    expect(header().getAttribute("aria-expanded")).toBe("true");
    dispose();
    dispose = mountOnce();
    expect(header().getAttribute("aria-expanded")).toBe("true");
  });

  it("reserves TurnFooter action slots on optimistic user messages so confirmation swaps buttons in place", () => {
    const [item, setItem] = createSignal(
      toTimelineItem(
        { type: "user_message", text: "Hello", messageId: "m1", clientMessageId: "m1" },
        "user:m1",
        "2026-12-24T00:00:00.000Z",
      ),
    );
    dispose = render(
      () => (
        <TimelineBlocks
          {...baseProps}
          blocks={[
            { kind: "item", key: "user:m1", item: item(), isTurnEnd: false, isTurnStart: false },
          ]}
          renderedId="t1"
          clientThreadId="t1"
          rewindModes={["conversation"]}
          onRewind={() => {}}
          onFork={() => Promise.resolve()}
        />
      ),
      document.body,
    );
    const footer = () =>
      document.body.querySelector<HTMLElement>("[data-user-message] > :last-child")!;
    const directReserves = () =>
      [...footer().children].filter((el) => el.getAttribute("aria-hidden") === "true");
    const optimisticSlots = [...footer().children];
    expect(optimisticSlots).toHaveLength(4);
    expect(directReserves()).toHaveLength(2);
    expect(footer().querySelector('button[aria-label="Fork from here"]')).toBeNull();
    expect(footer().querySelector('button[aria-label="Rewind to here"]')).toBeNull();

    setItem(
      toTimelineItem(
        { type: "user_message", text: "Hello", messageId: "m1", clientMessageId: "m1" },
        "e1:1",
        "2026-12-24T00:00:00.000Z",
        { epoch: "e1", seqStart: 1, seqEnd: 1 },
      ),
    );
    flushSync();
    expect([...footer().children]).toHaveLength(4);
    expect(directReserves()).toHaveLength(0);
    expect(footer().querySelector('button[aria-label="Fork from here"]')).not.toBeNull();
    expect(footer().querySelector('button[aria-label="Rewind to here"]')).not.toBeNull();
  });

  it("names invoked subagent models from HarnessScopeContext instead of the outer stage catalog and passes parentThreadId on open", () => {
    const open = vi.fn();
    const match = vi.spyOn(subagents, "matchInvokedSubagent");
    const step = toTimelineItem(
      makeToolCall("call-1", {
        name: "invoke_subagent",
        status: "running",
        detail: { type: "sub_agent", childSessionId: "sub-1" },
      }),
      "e1:1",
    );
    const blocks = groupTimelineBlocks([toTimelineItem(makeToolCall("read-1"), "e1:0"), step]);
    const [model, setModel] = createSignal<string | null>(null);
    dispose = render(
      () => (
        <PluginFeaturesContext
          value={{
            ...defaultPluginFeatures,
            invokedSubagents: {
              forThread: () => [
                {
                  id: "sub-1",
                  title: "Remote search",
                  subtitle: null,
                  status: "running",
                  cwd: null,
                  harnessId: "claude",
                  model: model(),
                  createdAt: "2026-12-25T00:00:00Z",
                },
              ],
              open,
              catalog: () => [
                {
                  harnessId: "claude",
                  label: "Claude Code",
                  models: [{ id: "m-custom", label: "Local model", reasoningOptions: [] }],
                  permissions: [],
                },
              ],
            },
          }}
        >
          <HarnessScopeContext
            value={{
              catalog: () => [
                {
                  harnessId: "claude",
                  label: "Claude Code",
                  models: [{ id: "m-custom", label: "Remote model", reasoningOptions: [] }],
                  permissions: [],
                },
              ],
            }}
          >
            <TimelineBlocks
              {...baseProps}
              blocks={blocks}
              renderedId="srv_gpu:remote-1"
              clientThreadId="srv_gpu:remote-1"
            />
          </HarnessScopeContext>
        </PluginFeaturesContext>
      ),
      document.body,
    );

    document.querySelector<HTMLButtonElement>("[data-steps-group] button[aria-expanded]")!.click();
    flushSync();
    const triggers = document.querySelectorAll<HTMLButtonElement>("button[data-step-key]");
    expect(triggers).toHaveLength(2);
    for (const trigger of triggers) {
      trigger.click();
      flushSync();
    }
    expect(document.body.textContent).not.toContain("Remote model");
    match.mockClear();
    setModel("m-custom");
    flushSync();
    expect(match.mock.calls.map(([item]) => item.key)).toEqual([step.key]);
    expect(document.body.textContent).toContain("Remote model");
    expect(document.body.textContent).not.toContain("Local model");
    const openBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Open subagent",
    )!;
    expect(openBtn).toBeDefined();
    openBtn.click();
    flushSync();
    expect(open).toHaveBeenCalledWith("sub-1", openBtn, true, "srv_gpu:remote-1");
  });

  it("notifies only affected rows in O(1) when streamingKey, footerHeldKey, or footerReservedKey changes", () => {
    const blocks = groupTimelineBlocks(
      Array.from({ length: 20 }, (_, i) =>
        toTimelineItem({ type: "assistant_message", text: `Reply ${i}` }, `msg-${i}`),
      ),
    );
    const [streamingKey, setStreamingKey] = createSignal<string | null>("msg-0");
    const [footerHeldKey, setFooterHeldKey] = createSignal<string | null>("msg-0");
    const [footerReservedKey, setFooterReservedKey] = createSignal<string | null>("msg-0");
    let streamingReads = 0;
    let heldReads = 0;
    let reservedReads = 0;
    dispose = render(
      () => (
        <TimelineBlocks
          {...baseProps}
          blocks={blocks}
          renderedId="t"
          clientThreadId="t"
          working
          streamingKey={(() => {
            streamingReads++;
            return streamingKey();
          })()}
          footerHeldKey={(() => {
            heldReads++;
            return footerHeldKey();
          })()}
          footerReservedKey={(() => {
            reservedReads++;
            return footerReservedKey();
          })()}
        />
      ),
      document.body,
    );
    flushSync();

    streamingReads = 0;
    setStreamingKey("msg-12");
    flushSync();
    expect(streamingReads).toBe(1);

    heldReads = 0;
    setFooterHeldKey("msg-15");
    flushSync();
    expect(heldReads).toBe(1);

    reservedReads = 0;
    setFooterReservedKey("msg-18");
    flushSync();
    expect(reservedReads).toBe(1);
  });
});
