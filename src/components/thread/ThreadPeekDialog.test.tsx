import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import { createSignal, flush, untrack } from "solid-js";
import { render } from "@solidjs/web";
import type { Thread } from "../../lib/daemon/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { cacheTimeline } from "../../lib/timeline/timelineCache";
import { asHostId, contentHostId } from "../../lib/daemon/hostRef";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type {
  DaemonConnState,
  HarnessSubagentInfo,
  RoutedRenDaemonClient,
} from "../../lib/daemon/daemon";
import { t } from "../../lib/i18n/runtime";
import { modalLayers } from "../../lib/interaction/overlay";
import { RECONNECT_NOTICE_DELAY_MS } from "../../lib/pending";
import { PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import { createSkillCache } from "../../lib/composer/skills";
import {
  createThreadLookup,
  createThreadPeek,
  resolvePeekTarget,
} from "../../lib/threads/threadPeek";
import { ThreadPeekDialog, type ThreadPeekSummary } from "./ThreadPeekDialog";
import dialogStyles from "./ThreadPeekDialog.module.css";
import "./SubagentView";
import "./ThreadPeekView";
import { stubMatchMedia } from "../../test/domStubs";

const ID = "aaaaaaaa-1111-4111-8111-111111111111";
const archived = {
  id: ID,
  title: "Ship the release",
  provider: "claude",
  status: "idle",
  labels: {},
  pendingPermissions: [],
  archivedAt: "2026-12-18T09:00:00.000Z",
} as unknown as Thread;
const liveThread = (patch: Partial<Thread> = {}): Thread =>
  ({
    id: ID,
    title: "Live peek thread",
    provider: "codex",
    status: "idle",
    labels: {},
    pendingPermissions: [],
    archivedAt: null,
    ...patch,
  }) as unknown as Thread;
const fakeTimelineClient = (
  items: readonly Record<string, unknown>[] = [],
): RoutedRenDaemonClient => {
  const entries = items.map((item, i) => ({
    seqStart: i + 1,
    seqEnd: i + 1,
    timestamp: "2026-12-18T10:00:00.000Z",
    item,
  }));
  return fakeRoutedClient({
    threads: {
      ref: () => ({
        timeline: {
          subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }),
          refetch: () =>
            Promise.resolve({
              epoch: "e1",
              entries,
              window: { maxSeq: entries.length },
              startCursor: entries.length ? { epoch: "e1", seq: 1 } : null,
              hasOlder: false,
              agent: { status: "idle" },
            }),
        },
      }),
    },
  });
};

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
beforeEach(() => {
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (v: string) => v, supports: () => false });
  vi.stubGlobal("navigator", {
    platform: "MacIntel",
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)",
  });
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  if (vi.isFakeTimers()) {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
  vi.unstubAllGlobals();
});

const openButton = (root: ParentNode) =>
  [...root.querySelectorAll("button")].find(
    (b) =>
      b.getAttribute("aria-label") === "Open thread" || b.textContent?.trim() === "Open thread",
  ) ?? null;
const bashPrompt = (): Partial<Thread> => ({
  status: "running",
  pendingPermissions: [
    { id: "p1", kind: "tool", name: "Bash", title: "Run", description: "pnpm test" },
  ] as unknown as Thread["pendingPermissions"],
});

async function openPeek(
  found: Thread | null,
  opts: {
    client?: RoutedRenDaemonClient | null;
    isMobile?: boolean;
    id?: string;
    opener?: HTMLElement;
    hostLabel?: string | null;
    stageThreadId?: string;
    hostOffline?: string | null;
    offlineBusy?: () => boolean;
    connState?: () => DaemonConnState;
    canOpen?: boolean;
    onOpen?: (id: string) => void;
    onRespond?: (threadId: string, requestId: string) => Promise<void>;
    onRestore?: (thread: Thread) => Promise<void>;
    summary?: ThreadPeekSummary | ((t: Thread) => ThreadPeekSummary);
    harnessCatalog?: () => readonly HarnessCatalogEntry[];
    alternateAccounts?: AlternateAccount[];
    outerCatalog?: readonly HarnessCatalogEntry[];
  } = {},
) {
  const [readFound, setThread] = createSignal<Thread | null>(found);
  const request = vi.fn();
  const scope: Parameters<typeof ThreadPeekDialog>[0]["scope"] = {
    client: () => opts.client ?? null,
    epoch: () => 0,
    catalog: opts.harnessCatalog ?? (() => []),
    alternateAccounts: () => opts.alternateAccounts ?? [],
    hostLabel: () => opts.hostLabel ?? null,
    offlineNotice: () => opts.hostOffline ?? null,
    offlineBusy: opts.offlineBusy ?? (() => false),
  };
  let peek!: ReturnType<typeof createThreadPeek>;
  dispose = render(() => {
    peek = createThreadPeek();
    return (
      <HostRuntimeContext value={{ ...defaultHostRuntime, hostLabel: (id) => id ?? "MBP" }}>
        <HarnessScopeContext
          value={opts.outerCatalog ? { catalog: () => opts.outerCatalog! } : null}
        >
          <ThreadPeekDialog
            peek={peek}
            stageThreadId={opts.stageThreadId ?? null}
            lookup={{ get: () => readFound(), request, reset: () => {} }}
            scope={scope}
            host={
              opts.hostOffline
                ? {
                    isPrimary: false,
                    hostId: asHostId("gpu"),
                    label: "GPU Box",
                    enabled: true,
                    status: "offline",
                    nextRetryAt: null,
                  }
                : null
            }
            connState={opts.connState?.() ?? "connected"}
            threads={readFound() ? [readFound()!] : []}
            skillCache={createSkillCache()}
            isMobile={opts.isMobile ?? false}
            summarize={(t) =>
              typeof opts.summary === "function"
                ? opts.summary(t)
                : (opts.summary ?? { statusKind: "idle", context: null, modelLabel: null })
            }
            canOpen={() => opts.canOpen ?? false}
            onOpen={(id) => opts.onOpen?.(id)}
            onClick={() => {}}
            onTurnStatusChange={() => {}}
            onRespond={opts.onRespond ?? (() => Promise.resolve())}
            onRestore={opts.onRestore ?? (() => Promise.resolve())}
          />
        </HarnessScopeContext>
      </HostRuntimeContext>
    );
  }, host);
  peek.peek(opts.id ?? ID, false, opts.opener);
  flush();
  const body = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-peek-body]");
    expect(el).not.toBeNull();
    const current = untrack(readFound);
    if (
      (!current || current.archivedAt) &&
      !el?.textContent &&
      !el?.querySelector('[aria-busy="true"]')
    ) {
      throw new Error("waiting for peek body");
    }
    return el!;
  });
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  return {
    dialog,
    body,
    header: dialog.querySelector("h2")!.parentElement!,
    request,
    peek,
    setThread,
  };
}

describe("ThreadPeekDialog", () => {
  it.each([
    ["mini:stage", ID, null, "MBP"],
    ["stage", ID, null, null],
    ["mini:stage", `mini:${ID}`, "mini", "mini"],
    ["stage", `mini:${ID}`, "mini", "mini"],
  ] as const)(
    "shows the Peek host from %s to %s",
    async (stageThreadId, id, hostLabel, expected) => {
      const { header } = await openPeek(liveThread({ id }), { id, hostLabel, stageThreadId });
      expect(header.querySelector("[data-host-tag]")?.textContent ?? null).toBe(expected);
    },
  );

  it.each([false, true])(
    "announces one disconnect above a cached peer transcript (mobile %s)",
    async (isMobile) => {
      const id = "gpu:cached-" + String(isMobile);
      const [connState, setConn] = createSignal<DaemonConnState>("connected");
      cacheTimeline(
        id,
        {
          items: [{ key: "one", type: "assistant_message", text: "Cached message" }],
          olderCursor: null,
          hasOlder: false,
          expandedOlder: false,
          confirmedEpoch: "e",
          confirmedMaxSeq: 1,
        },
        true,
      );
      const hostOffline = "GPU Box is offline";
      const [offlineBusy, setBusy] = createSignal(false);
      const offlinePane = () => Boolean(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.());
      const { body, header, setThread } = await openPeek(liveThread({ id, ...bashPrompt() }), {
        id,
        isMobile,
        connState,
        hostOffline,
        offlineBusy,
        hostLabel: "GPU Box",
        stageThreadId: "local",
      });
      await vi.waitFor(() => expect(body.textContent).toContain("Cached message"));
      const hostTag = header.querySelector("[data-host-tag]")!;
      expect(hostTag.getAttribute("data-tone")).toBe("offline");
      expect(hostTag.querySelector("svg.lucide-server-off")).toBeTruthy();
      expect(body.querySelector("[data-floating-notice]")).toBeNull();
      expect(offlinePane()).toBe(false);
      expect(modalLayers().at(-1)?.offline?.notice?.()).toEqual({
        message: hostOffline,
        busy: false,
        connecting: false,
      });
      setBusy(true);
      flush();
      setThread(null);
      flush();
      expect(body.textContent).toContain("Cached message");
      setConn("error");
      flush();
      expect(body.querySelector("[data-floating-notice]")).toBeNull();
      expect(body.textContent).toContain("Cached message");
    },
  );

  it.each([false, true])(
    "guards prompts immediately and reports offline pane state on empty transcript (empty transcript %s)",
    async (empty) => {
      vi.useFakeTimers();
      const id = "primary-peek-" + String(empty);
      const [connState, setConn] = createSignal<DaemonConnState>("connected");
      const client = fakeTimelineClient(
        empty ? [] : [{ type: "user_message", text: "Saved message", messageId: "saved" }],
      );
      const offlinePane = () => Boolean(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.());
      const suppressQuiet = () =>
        Boolean(modalLayers().at(-1)?.offline?.suppressesQuietConnection?.());
      const { body } = await openPeek(liveThread({ id, ...bashPrompt() }), {
        id,
        connState,
        client,
      });
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersToNextFrame();
      const allow = [...body.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === t("composer.prompt.action.allow"),
      )!;
      expect(allow.disabled).toBe(false);
      expect(body.textContent?.includes("Saved message")).toBe(!empty);
      setConn("reconnecting");
      flush();
      expect(allow.disabled).toBe(true);
      await vi.advanceTimersByTimeAsync(RECONNECT_NOTICE_DELAY_MS - 1);
      expect(body.textContent).not.toContain(t("chrome.notice.reconnecting"));
      expect(offlinePane()).toBe(false);
      expect(suppressQuiet()).toBe(false);
      setConn("connected");
      flush();
      expect(allow.disabled).toBe(false);
      await vi.advanceTimersByTimeAsync(RECONNECT_NOTICE_DELAY_MS);
      expect(body.textContent).not.toContain(t("chrome.notice.reconnecting"));
      setConn("reconnecting");
      flush();
      await vi.advanceTimersByTimeAsync(RECONNECT_NOTICE_DELAY_MS);
      expect(body.querySelector("[data-floating-notice]")).toBeNull();
      expect(offlinePane()).toBe(empty);
      expect(suppressQuiet()).toBe(empty);
      expect(body.textContent?.includes(t("chrome.notice.reconnecting"))).toBe(empty);
      expect(body.textContent?.includes("Saved message")).toBe(!empty);
      setConn("connected");
      flush();
      expect(offlinePane()).toBe(false);
      expect(suppressQuiet()).toBe(false);
      expect(body.textContent).not.toContain(t("chrome.notice.reconnecting"));
    },
  );

  it("lets an empty embedded transcript own its offline explanation and reports it", async () => {
    const id = "gpu:empty";
    const hostOffline = "GPU Box is offline";
    const offlinePane = () => Boolean(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.());
    const { body } = await openPeek(liveThread({ id }), {
      id,
      hostOffline,
      hostLabel: "GPU Box",
    });
    await vi.waitFor(() => expect(body.textContent).toContain(hostOffline));
    expect(body.querySelector("[data-floating-notice]")).toBeNull();
    expect(body.textContent?.split(hostOffline)).toHaveLength(2);
    expect(offlinePane()).toBe(true);
  });

  it("stops loading a missing peer while the primary reconnects, then resumes the lookup", async () => {
    const [connState, setConnState] = createSignal<DaemonConnState>("reconnecting");
    const [client, setClient] = createSignal<RoutedRenDaemonClient | null>(null);
    const id = `gpu:${ID}`;
    const { body, request } = await openPeek(null, {
      id,
      connState,
      get client() {
        return client();
      },
    });
    expect(body.querySelector('[aria-busy="true"]')).toBeNull();
    expect(body.textContent).toMatch(/reconnect/i);
    setConnState("error");
    flush();
    expect(body.textContent).toMatch(/not connected/i);
    setConnState("connected");
    flush();
    expect(request).not.toHaveBeenCalled();
    setClient(fakeTimelineClient());
    flush();
    expect(request).toHaveBeenCalledWith(id);
  });

  it("handles archived, unknown local, and offline remote host peek states", async () => {
    const arch = await openPeek(archived, { canOpen: true });
    expect([
      arch.header.textContent,
      arch.body.textContent?.includes("Resume thread"),
      openButton(arch.dialog),
    ]).toEqual(["Ship the release", true, null]);
    dispose!();

    const unknown = await openPeek(null, { canOpen: true });
    expect([
      contentHostId(unknown.body),
      unknown.body.textContent?.includes("Unknown thread"),
      openButton(unknown.dialog),
    ]).toEqual([null, true, null]);
    dispose!();

    const offline = await openPeek(null, {
      id: `srv_gpu:${ID}`,
      hostLabel: "GPU Box",
      hostOffline: "GPU Box is offline",
      canOpen: true,
    });
    expect([
      offline.header.querySelector("[data-host-tag]")?.textContent,
      offline.body.textContent?.includes("GPU Box is offline"),
      offline.request.mock.calls.length,
      openButton(offline.dialog),
    ]).toEqual(["GPU Box", true, 0, null]);
  });

  it("waits for the peer route before looking up an unlisted thread", async () => {
    const [client, setClient] = createSignal<RoutedRenDaemonClient | null>(null);
    const id = `srv_gpu:${ID}`;
    const { body, request } = await openPeek(null, {
      id,
      get client() {
        return client();
      },
    });
    expect(request).not.toHaveBeenCalled();
    expect(body.querySelector('[aria-busy="true"]')).not.toBeNull();
    setClient(fakeTimelineClient());
    flush();
    expect(request).toHaveBeenCalledExactlyOnceWith(id);
    expect(body.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("opens from the header or Cmd/Ctrl+Enter when allowed, shortens on mobile, and hides when locked", async () => {
    const onOpen = vi.fn();
    const t = await openPeek(liveThread(), { canOpen: true, onOpen });
    const closeBtn = t.dialog.querySelector<HTMLButtonElement>('button[aria-label="Close peek"]')!;
    const desktopBtn = openButton(t.dialog)!;
    const scroller = t.body.querySelector<HTMLElement>("[data-timeline-scroll]")!;
    expect([
      scroller.tabIndex,
      scroller.getAttribute("role"),
      scroller.getAttribute("aria-label"),
    ]).toEqual([0, "region", "Messages in Live peek thread"]);
    expect(openButton(t.body)).toBeNull();
    expect(t.dialog.textContent).not.toContain("Open thread to reply");
    expect(desktopBtn.textContent?.trim()).toBe("Open thread");
    expect(desktopBtn.getAttribute("aria-label")).toBeNull();
    expect(desktopBtn.nextElementSibling).toBe(closeBtn);
    expect(t.body.querySelector("[data-safe-bottom]")).not.toBeNull();
    desktopBtn.click();
    t.dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
    );
    t.dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
    expect(onOpen).toHaveBeenCalledTimes(2);
    vi.stubGlobal("navigator", {
      platform: "Linux x86_64",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    });
    t.dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
    );
    expect(onOpen).toHaveBeenCalledTimes(2);
    t.dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
    expect(onOpen).toHaveBeenCalledTimes(3);
    expect(onOpen).toHaveBeenCalledWith(ID);
    t.peek.promote(() => {});
    flush();
    t.dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
    expect(onOpen).toHaveBeenCalledTimes(3);
    dispose!();

    onOpen.mockClear();
    const mobile = await openPeek(liveThread(), { isMobile: true, canOpen: true, onOpen });
    const mobileClose = mobile.dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="Close peek"]',
    )!;
    const mobileBtn = openButton(mobile.dialog)!;
    expect(openButton(mobile.body)).toBeNull();
    expect(mobileBtn.textContent?.trim()).toBe("Open");
    expect(mobileBtn.getAttribute("aria-label")).toBe("Open thread");
    expect(mobileBtn.nextElementSibling).toBe(mobileClose);
    expect(mobile.body.querySelector("[data-safe-bottom]")).not.toBeNull();
    mobileBtn.click();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(ID);
    dispose!();

    const locked = await openPeek(liveThread());
    expect(openButton(locked.dialog)).toBeNull();
    expect(locked.body.querySelector("[data-safe-bottom]")).not.toBeNull();
  });

  it("steps back from a nested peek and keeps the host tag beside the title", async () => {
    const { dialog, peek } = await openPeek(liveThread(), {
      hostLabel: "GPU Box",
      summary: { statusKind: "idle", context: "worker / main", modelLabel: "Opus" },
    });
    const back = () => dialog.querySelector<HTMLButtonElement>('button[aria-label^="Back to"]');
    expect(back()).toBeNull();
    peek.peek("bbbbbbbb-1111-4111-8111-111111111111");
    flush();
    expect(back()?.getAttribute("aria-label")).toBe("Back to Live peek thread");
    back()!.click();
    flush();
    expect([peek.threadId(), back()]).toEqual([ID, null]);
    expect(
      [...dialog.querySelector("h2")!.parentElement!.children].map((el) => el.textContent),
    ).toEqual(["Live peek thread", "GPU Box"]);
    expect(dialog.textContent).toContain("worker / main");
    dialog.querySelector<HTMLButtonElement>('button[aria-label="Close peek"]')!.click();
    flush();
    expect(peek.threadId()).toBeNull();
  });

  it("steps back across hosts on Escape and restores the original opener on dismissal", async () => {
    const opener = document.createElement("button");
    opener.style.position = "fixed";
    host.before(opener);
    try {
      vi.useFakeTimers();
      const remote = `srv_gpu:${ID}`;
      const { peek, body } = await openPeek(liveThread(), { opener });
      await vi.advanceTimersByTimeAsync(48);
      const escape = () =>
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      peek.peek(remote);
      flush();
      expect(contentHostId(body)).toBe("srv_gpu");
      expect(peek.presentedTargetId()).toBe(remote);
      escape();
      flush();
      expect([peek.threadId(), contentHostId(body)]).toEqual([ID, null]);
      peek.peekHarness(remote, "worker");
      flush();
      expect(peek.presentedTargetId()).toBe(remote);
      peek.close();
      flush();
      expect(peek.presentedTargetId()).toBe(remote);
      peek.peek(remote, true, opener);
      flush();
      escape();
      await vi.advanceTimersByTimeAsync(500);
      expect(document.activeElement).toBe(opener);
      expect(peek.presentedTargetId()).toBeNull();
    } finally {
      vi.useRealTimers();
      opener.remove();
    }
  });

  it("hands safe-area bottom ownership between transcript and exiting PromptCard", async () => {
    const client = fakeTimelineClient([{ type: "user_message", text: "Run", messageId: "u1" }]);
    const { body, setThread } = await openPeek(liveThread(bashPrompt()), {
      client,
      isMobile: true,
    });
    await vi.waitFor(() => expect(body.querySelector("[data-working-status]")).not.toBeNull());
    expect(body.querySelector("[data-safe-bottom]")).toBeNull();
    setThread(liveThread({ status: "idle", pendingPermissions: [] }));
    await Promise.resolve();
    expect(body.querySelector("[data-safe-bottom]")).toBeNull();
    await new Promise((r) => setTimeout(r, PRESENCE_EXIT_MS + 40));
    expect(body.querySelector("[data-safe-bottom]")).not.toBeNull();
  });

  it("keeps the header Open action visible and hands off safe-area bottom as a prompt enters, fails, and exits", async () => {
    const onOpen = vi.fn();
    const onRespond = vi.fn(() => Promise.reject(new Error("Host went away")));
    const { dialog, body, setThread } = await openPeek(liveThread(), {
      client: fakeTimelineClient(),
      isMobile: true,
      canOpen: true,
      onOpen,
      onRespond,
    });
    expect(openButton(dialog)).not.toBeNull();
    expect(body.querySelector("[data-safe-bottom]")).not.toBeNull();
    setThread(liveThread(bashPrompt()));
    flush();
    expect(openButton(dialog)).not.toBeNull();
    expect(body.querySelector("[data-safe-bottom]")).toBeNull();
    openButton(dialog)!.click();
    expect(onOpen).toHaveBeenCalledTimes(1);
    [...body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Allow")!.click();
    await vi.waitFor(() => expect(body.textContent).toContain("Host went away"));
    expect(openButton(dialog)).not.toBeNull();
    setThread(liveThread());
    await new Promise((r) => setTimeout(r, PRESENCE_EXIT_MS + 40));
    expect([Boolean(openButton(dialog)), body.querySelector("[data-safe-bottom]")]).toEqual([
      true,
      null,
    ]);
    [...body.querySelectorAll("button")]
      .find((b) => b.getAttribute("aria-label")?.startsWith("Dismiss"))!
      .click();
    flush();
    expect([
      Boolean(openButton(dialog)),
      Boolean(body.querySelector("[data-safe-bottom]")),
    ]).toEqual([true, true]);
  });

  it("ignores a late prompt error and preserves safe-area bottom after stepping back to another thread", async () => {
    const child = "bbbbbbbb-1111-4111-8111-111111111111";
    let fail!: (err: Error) => void;
    const onRespond = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    const { dialog, body, peek, setThread } = await openPeek(liveThread(), {
      client: fakeTimelineClient(),
      canOpen: true,
      onRespond,
    });
    setThread(liveThread({ ...bashPrompt(), id: child }));
    peek.peek(child);
    flush();
    await vi.waitFor(() => expect(body.textContent).toContain("Allow"));
    [...body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Allow")!.click();
    expect(onRespond).toHaveBeenCalledWith(child, "p1", expect.anything());
    setThread(liveThread());
    peek.back();
    flush();
    fail(new Error("Host went away"));
    await vi.waitFor(() => expect(openButton(dialog)).not.toBeNull());
    await new Promise((r) => setTimeout(r, PRESENCE_EXIT_MS + 40));
    expect([
      body.textContent?.includes("Host went away"),
      Boolean(openButton(dialog)),
      Boolean(body.querySelector("[data-safe-bottom]")),
    ]).toEqual([false, true, true]);
  });

  it("updates remote header, Default account tag, and model glyph reactively when catalog loads", async () => {
    const remoteAccounts: AlternateAccount[] = [
      {
        id: "claude-alt",
        parentHarnessId: "claude",
        label: "Alternate",
        enabled: true,
        configDir: "",
      },
    ];
    const [remoteCatalog, setRemoteCatalog] = createSignal<readonly HarnessCatalogEntry[]>([]);
    const { dialog, setThread: setRemoteThread } = await openPeek(
      liveThread({ id: `srv_remote:${ID}`, provider: "claude", model: "claude-opus-5-5" }),
      {
        id: `srv_remote:${ID}`,
        client: fakeTimelineClient([]),
        harnessCatalog: remoteCatalog,
        alternateAccounts: remoteAccounts,
        summary: (t) => ({
          statusKind: "idle",
          context: null,
          ...resolvePeekTarget({
            harnessId: t.provider,
            modelId: t.model,
            isPrimary: false,
            catalog: remoteCatalog(),
            alternateAccounts: remoteAccounts,
          }),
        }),
      },
    );
    expect([
      dialog.querySelector("[data-account-tag]")?.textContent,
      dialog.textContent?.includes("claude-opus-5-5"),
    ]).toEqual(["Default", true]);
    setRemoteCatalog([
      {
        harnessId: "claude",
        label: "Claude Code",
        models: [
          { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, reasoningOptions: [] },
        ],
        permissions: [],
      },
      {
        harnessId: "opencode",
        label: "OpenCode",
        models: [{ id: "acme/custom-1", label: "Zenith 1", isDefault: true, reasoningOptions: [] }],
        permissions: [],
      },
    ]);
    flush();
    expect(dialog.textContent).toContain("Opus 5.5");
    setRemoteThread(
      liveThread({ id: `srv_remote:${ID}`, provider: "opencode", model: "acme/custom-1" }),
    );
    flush();
    expect(
      dialog.querySelector("[data-state-glyph] [data-lettermark]")?.getAttribute("data-lettermark"),
    ).toBe("Z");
    expect(dialog.querySelector("[data-state-glyph]")?.textContent).toBe("");
  });

  it("names models in a remote peek from the peeked host's catalog, not the one around it", async () => {
    const naming = (label: string): HarnessCatalogEntry[] => [
      {
        harnessId: "claude",
        label: "Claude Code",
        models: [
          { id: "m1", label, reasoningOptions: [] },
          { id: "m2", label: `${label} next`, reasoningOptions: [] },
        ],
        permissions: [],
      },
    ];
    const client = fakeTimelineClient([
      { type: "user_message", text: "Go", messageId: "u1" },
      {
        type: "provider_switch",
        fromProvider: "claude",
        toProvider: "claude",
        fromModel: "m1",
        toModel: "m2",
        context: { includedItems: 1, truncated: false },
      },
      { type: "assistant_message", text: "Done", messageId: "a1" },
    ]);
    const { body } = await openPeek(liveThread({ id: `srv_gpu:${ID}`, provider: "claude" }), {
      id: `srv_gpu:${ID}`,
      client,
      harnessCatalog: () => naming("Remote model"),
      outerCatalog: naming("Local model"),
    });
    await vi.waitFor(() => expect(body.textContent).toContain("Remote model next"));
    expect(body.textContent).not.toContain("Local model");
  });

  it("keeps restore pending across a subagent detour and allows retry after failure", async () => {
    let fail!: (err: Error) => void;
    const onRestore = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    const { peek, dialog } = await openPeek(archived, { onRestore });
    const button = () => dialog.querySelector<HTMLButtonElement>("[data-peek-body] button")!;
    button().click();
    flush();
    peek.peekHarness(ID, "worker");
    flush();
    peek.back();
    flush();
    button().click();
    expect(onRestore).toHaveBeenCalledTimes(1);
    fail(new Error("Unavailable"));
    await vi.waitFor(() => expect(dialog.textContent).toContain("Unavailable"));
    button().click();
    expect(onRestore).toHaveBeenCalledTimes(2);
  });

  it("does not show a previous archived thread's restore error on the next one", async () => {
    const onRestore = vi.fn(async () => {
      throw new Error("First restore failed");
    });
    const { peek, body, setThread } = await openPeek(archived, { onRestore });
    body.querySelector("button")!.click();
    await vi.waitFor(() => expect(body.textContent).toContain("First restore failed"));
    const other = { ...archived, id: "second" };
    setThread(other);
    peek.peek(other.id);
    flush();
    expect(body.textContent).not.toContain("First restore failed");
    body.querySelector("button")!.click();
    expect(onRestore).toHaveBeenLastCalledWith(other);
  });

  it("holds the archived stage until restore settles even if the thread becomes live mid-flight", async () => {
    let finishRestore!: () => void;
    const onRestore = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishRestore = resolve;
        }),
    );
    const { dialog, body, setThread } = await openPeek(archived, {
      client: fakeTimelineClient([
        { type: "user_message", text: "Restored message", messageId: "u1" },
      ]),
      canOpen: true,
      onRestore,
    });
    const restoreBtn = [...body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Resume thread"),
    )!;
    restoreBtn.click();
    setThread(liveThread({ title: "Ship the release" }));
    await Promise.resolve();
    expect(body.textContent).toContain("Archived thread");
    expect(openButton(dialog)).toBeNull();

    finishRestore();
    await vi.waitFor(() => expect(openButton(dialog)).not.toBeNull());
    expect(openButton(body)).toBeNull();
    await vi.waitFor(() => expect(body.textContent).toContain("Restored message"));
  });

  it("lets Cmd/Ctrl+Enter on a focused inline thread link inside Peek bubble to thread links instead of opening the peeked thread", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    const onOpen = vi.fn();
    const { dialog, body, peek } = await openPeek(liveThread(), {
      client: fakeTimelineClient([
        {
          type: "assistant_message",
          text: "See [@other](thread://bbbbbbbb-2222-4222-8222-222222222222)",
        },
      ]),
      canOpen: true,
      onOpen,
    });
    const link = await vi.waitFor(() => {
      const el = body.querySelector<HTMLButtonElement>("[data-thread-id]");
      expect(el).not.toBeNull();
      return el!;
    });
    link.focus();
    const linkEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    link.dispatchEvent(linkEvent);
    expect(linkEvent.defaultPrevented).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();

    dialog.focus();
    const dialogEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    dialog.dispatchEvent(dialogEvent);
    expect(dialogEvent.defaultPrevented).toBe(true);
    expect(onOpen).toHaveBeenCalledWith(ID);
    peek.close();
    opener.remove();
  });

  it("switches cleanly from a harness subagent transcript to a parent thread without crashing", async () => {
    const parent = liveThread({ title: "Parent thread" });
    const harnessClient = fakeRoutedClient({
      ...fakeTimelineClient([{ type: "assistant_message", text: "Parent message" }]),
      fetchHarnessSubagentTimeline: () =>
        Promise.resolve({
          epoch: "e1",
          reset: false,
          staleCursor: false,
          window: { maxSeq: 1 },
          startCursor: { epoch: "e1", seq: 1 },
          hasOlder: false,
          rows: [
            {
              seq: 1,
              seqStart: 1,
              seqEnd: 1,
              timestamp: "2026-12-25T00:00:00.000Z",
              item: { type: "assistant_message", text: "Subagent message" },
            },
          ],
        }),
    });
    const subagent = {
      id: "sub-1",
      title: "Explore repo",
      subtitle: "Researcher · 12k tokens",
      status: "running" as const,
      cwd: null,
      harnessId: "claude",
      model: null,
      createdAt: "2026-12-25T00:00:00.000Z",
    };
    const scope: Parameters<typeof ThreadPeekDialog>[0]["scope"] = {
      client: () => harnessClient,
      epoch: () => 0,
      catalog: () => [],
      alternateAccounts: () => [],
      hostLabel: () => null,
      offlineNotice: () => null,
      offlineBusy: () => false,
    };
    let peek!: ReturnType<typeof createThreadPeek>;
    dispose = render(() => {
      peek = createThreadPeek();
      return (
        <ThreadPeekDialog
          peek={peek}
          lookup={{ get: () => parent, request: () => {}, reset: () => {} }}
          scope={scope}
          connState="connected"
          threads={[parent]}
          skillCache={createSkillCache()}
          isMobile={false}
          summarize={() => ({ statusKind: "idle", context: null, modelLabel: null })}
          harness={{
            resolve: (parentId, subId) => (parentId === ID && subId === "sub-1" ? subagent : null),
            clientFor: () => harnessClient,
            cwdFor: () => null,
            subscriptionFor: () => "ready",
            onTimeline: () => () => {},
            onRecover: () => {},
          }}
          canOpen={() => true}
          onOpen={() => {}}
          onClick={() => {}}
          onTurnStatusChange={() => {}}
          onRespond={() => Promise.resolve()}
          onRestore={() => Promise.resolve()}
        />
      );
    }, host);
    peek.peekHarness(ID, "sub-1");
    flush();

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Subagent message");
    });
    expect(document.body.textContent).toContain("Researcher · 12k tokens");
    peek.peek(ID);
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Parent message");
    });
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Parent thread");
  });

  it("reads remote harness subagent transcript images through the parent host, never /local-image", async () => {
    const remoteParentId = `srv_gpu:${ID}`;
    const readFile = vi.fn(() => new Promise<never>(() => {}));
    const remoteClient = fakeRoutedClient({
      readFile,
      fetchHarnessSubagentTimeline: vi.fn().mockResolvedValue({
        epoch: "e1",
        window: { maxSeq: 1 },
        startCursor: { epoch: "e1", seq: 1 },
        hasOlder: false,
        rows: [
          {
            seq: 1,
            timestamp: "2026-12-25T00:00:00.000Z",
            item: {
              type: "assistant_message",
              text: "![plot](/home/peer/plot.png)",
              messageId: "a1",
            },
          },
        ],
      }),
    });
    const subagent: HarnessSubagentInfo = {
      id: "sub-remote",
      title: "Audit remote plot",
      subtitle: "Codex",
      status: "completed",
      cwd: "/home/peer",
      harnessId: "codex",
      model: null,
      createdAt: "2026-12-25T00:00:00.000Z",
    };
    const scope: Parameters<typeof ThreadPeekDialog>[0]["scope"] = {
      client: () => remoteClient,
      epoch: () => 0,
      catalog: () => [],
      alternateAccounts: () => [],
      hostLabel: () => "GPU Box",
      offlineNotice: () => null,
      offlineBusy: () => false,
    };
    let peek!: ReturnType<typeof createThreadPeek>;
    dispose = render(() => {
      peek = createThreadPeek();
      return (
        <ThreadPeekDialog
          peek={peek}
          lookup={{ get: () => null, request: () => {}, reset: () => {} }}
          scope={scope}
          connState="connected"
          threads={[]}
          skillCache={createSkillCache()}
          isMobile={false}
          summarize={() => ({ statusKind: "idle", context: null, modelLabel: null })}
          harness={{
            resolve: (parentId, subId) =>
              parentId === remoteParentId && subId === subagent.id ? subagent : null,
            clientFor: () => remoteClient,
            cwdFor: () => "/home/peer",
            subscriptionFor: () => "ready",
            onTimeline: () => () => {},
            onRecover: () => {},
          }}
          canOpen={() => false}
          onOpen={() => {}}
          onClick={() => {}}
          onTurnStatusChange={() => {}}
          onRespond={() => Promise.resolve()}
          onRestore={() => Promise.resolve()}
        />
      );
    }, host);
    peek.peekHarness(remoteParentId, subagent.id);
    flush();

    await vi.waitFor(() => expect(readFile).toHaveBeenCalled());
    expect(contentHostId(document.querySelector('[role="region"]'))).toBe("srv_gpu");
    expect(readFile.mock.calls[0]).toEqual([
      "/",
      "/home/peer/plot.png",
      undefined,
      expect.any(Number),
      expect.any(Number),
    ]);
    expect(
      [...document.querySelectorAll("img")].some((img) =>
        (img.getAttribute("src") ?? "").includes("/local-image"),
      ),
    ).toBe(false);
  });

  it("renders subagent model icon and formatted model label in header when known, and omits it when null", async () => {
    const harnessClient = fakeRoutedClient({
      fetchHarnessSubagentTimeline: vi.fn().mockResolvedValue({
        epoch: "e1",
        window: { maxSeq: 0 },
        startCursor: null,
        hasOlder: false,
        rows: [],
      }),
    });
    const mountSubagent = (
      subagent: HarnessSubagentInfo,
      catalog: readonly HarnessCatalogEntry[] = [],
    ) => {
      const scope: Parameters<typeof ThreadPeekDialog>[0]["scope"] = {
        client: () => harnessClient,
        epoch: () => 0,
        catalog: () => catalog,
        alternateAccounts: () => [],
        hostLabel: () => null,
        offlineNotice: () => null,
        offlineBusy: () => false,
      };
      let peek!: ReturnType<typeof createThreadPeek>;
      dispose = render(() => {
        peek = createThreadPeek();
        return (
          <ThreadPeekDialog
            peek={peek}
            lookup={{ get: () => null, request: () => {}, reset: () => {} }}
            scope={scope}
            connState="connected"
            threads={[]}
            skillCache={createSkillCache()}
            isMobile={false}
            summarize={() => ({ statusKind: "idle", context: null, modelLabel: null })}
            harness={{
              resolve: (parentId, subId) =>
                parentId === ID && subId === subagent.id ? subagent : null,
              clientFor: () => harnessClient,
              cwdFor: () => "/tmp/repo",
              subscriptionFor: () => "ready",
              onTimeline: () => () => {},
              onRecover: () => {},
            }}
            canOpen={() => false}
            onOpen={() => {}}
            onClick={() => {}}
            onTurnStatusChange={() => {}}
            onRespond={() => Promise.resolve()}
            onRestore={() => Promise.resolve()}
          />
        );
      }, host);
      peek.peekHarness(ID, subagent.id);
      flush();
    };

    mountSubagent(
      {
        id: "sub-model",
        title: "Explore repo",
        harnessId: "claude",
        model: "claude-haiku-4-5",
        subtitle: "Explore, High, 16.5k tokens",
        status: "completed",
        cwd: "/tmp/repo",
        createdAt: "2026-12-25T00:00:00.000Z",
      },
      [
        {
          harnessId: "claude",
          label: "Claude Code",
          models: [{ id: "claude-haiku-4-5", label: "Haiku 4.5", reasoningOptions: [] }],
          permissions: [],
        },
      ],
    );
    const meta = await vi.waitFor(() =>
      document.querySelector<HTMLElement>(`.${dialogStyles.meta}`)!,
    );
    expect(meta.textContent).toContain("Finished");
    expect(meta.textContent).toContain("Haiku 4.5");
    expect(meta.textContent).toContain("Explore, High, 16.5k tokens");
    expect(meta.querySelector(`.${dialogStyles.metaModel} svg`)).not.toBeNull();

    dispose?.();
    dispose = null;
    mountSubagent({
      id: "sub-null",
      title: "Explore repo",
      harnessId: "codex",
      model: null,
      subtitle: "Explore",
      status: "completed",
      cwd: "/tmp/repo",
      createdAt: "2026-12-25T00:00:00.000Z",
    });
    const fallbackMeta = await vi.waitFor(() =>
      document.querySelector<HTMLElement>(`.${dialogStyles.meta}`)!,
    );
    expect(fallbackMeta.querySelector(`.${dialogStyles.metaModel}`)).toBeNull();
    expect(fallbackMeta.textContent).toContain("Explore");
  });

  it("re-requests an unlisted thread after lookup.reset(), including during an in-flight fetch", async () => {
    const first = Promise.withResolvers<Thread | null>();
    const second = Promise.withResolvers<Thread | null>();
    const third = Promise.withResolvers<Thread | null>();
    const queue = [first.promise, second.promise, third.promise];
    const fetchThread = vi.fn(() => queue.shift() ?? Promise.resolve(null));
    const lookup = createThreadLookup(fetchThread);
    let peek!: ReturnType<typeof createThreadPeek>;
    dispose = render(() => {
      peek = createThreadPeek();
      return (
        <ThreadPeekDialog
          peek={peek}
          lookup={lookup}
          scope={{
            client: () => null,
            epoch: () => 0,
            catalog: () => [],
            alternateAccounts: () => [],
            hostLabel: () => null,
            offlineNotice: () => null,
            offlineBusy: () => false,
          }}
          connState="connected"
          threads={[]}
          skillCache={createSkillCache()}
          isMobile={false}
          summarize={() => ({ statusKind: "idle", context: null, modelLabel: null })}
          canOpen={() => false}
          onOpen={() => {}}
          onClick={() => {}}
          onTurnStatusChange={() => {}}
          onRespond={() => Promise.resolve()}
          onRestore={() => Promise.resolve()}
        />
      );
    }, host);
    peek.peek(ID);
    flush();

    expect(fetchThread).toHaveBeenCalledTimes(1);
    lookup.reset();
    flush();
    expect(fetchThread).toHaveBeenCalledTimes(2);

    first.resolve(archived);
    await Promise.resolve();
    second.resolve(archived);
    await vi.waitFor(() =>
      expect(document.querySelector("[data-peek-body]")?.textContent).toContain("Resume thread"),
    );

    lookup.reset();
    flush();
    expect(fetchThread).toHaveBeenCalledTimes(3);
    third.resolve({ ...archived, title: "Refetched release" });
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Refetched release"),
    );
  });

  it("keeps an already-loaded archived peek mounted with Restore disabled during primary reconnect", async () => {
    const [connState, setConnState] = createSignal<"connected" | "reconnecting">("connected");
    const lookup = createThreadLookup(async () => archived);
    let peek!: ReturnType<typeof createThreadPeek>;
    dispose = render(() => {
      peek = createThreadPeek();
      return (
        <ThreadPeekDialog
          peek={peek}
          lookup={lookup}
          scope={{
            client: () => null,
            epoch: () => 0,
            catalog: () => [],
            alternateAccounts: () => [],
            hostLabel: () => null,
            offlineNotice: () => null,
            offlineBusy: () => false,
          }}
          connState={connState()}
          threads={[]}
          skillCache={createSkillCache()}
          isMobile={false}
          summarize={() => ({ statusKind: "idle", context: null, modelLabel: null })}
          canOpen={() => false}
          onOpen={() => {}}
          onClick={() => {}}
          onTurnStatusChange={() => {}}
          onRespond={() => Promise.resolve()}
          onRestore={() => Promise.resolve()}
        />
      );
    }, host);
    peek.peek(ID);
    flush();

    const restoreBtn = await vi.waitFor(() => {
      const btn = Array.from(
        document.querySelectorAll<HTMLButtonElement>("[data-peek-body] button"),
      ).find((candidate) => candidate.textContent?.includes("Resume thread"));
      expect(btn).toBeTruthy();
      return btn!;
    });
    expect(restoreBtn.disabled).toBe(false);

    setConnState("reconnecting");
    lookup.reset();
    await Promise.resolve();
    expect(document.querySelector("[data-peek-body]")?.textContent).toContain("Resume thread");
    expect(restoreBtn.disabled).toBe(false);
    expect(restoreBtn.getAttribute("aria-disabled")).toBe("true");
    expect(restoreBtn.dataset.tooltip).toBe(t("errors.common.notConnected"));
  });

  it("prefers live runtime primary status over hostInfo fallback when peeking a primary child from a remote thread", () => {
    const [primaryTone, setPrimaryTone] = createSignal<"connecting" | "online">("connecting");
    const lookup = createThreadLookup(async () => null);
    let peek!: ReturnType<typeof createThreadPeek>;
    dispose = render(() => {
      peek = createThreadPeek();
      return (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: (id) => (id === null ? "Studio" : "GPU Box"),
            hostStatus: (id) =>
              id === null
                ? primaryTone() === "connecting"
                  ? { tone: "connecting", label: "Connecting…" }
                  : { tone: "online", label: "Online" }
                : { tone: "online", label: "Online" },
          }}
        >
          <ThreadPeekDialog
            peek={peek}
            lookup={lookup}
            host={{
              isPrimary: true,
              hostId: null,
              label: "Studio",
              status: "online",
              enabled: true,
              nextRetryAt: null,
            }}
            stageThreadId="srv_gpu:parent"
            scope={{
              client: () => null,
              epoch: () => 0,
              catalog: () => [],
              alternateAccounts: () => [],
              hostLabel: () => null,
              offlineNotice: () => null,
              offlineBusy: () => false,
            }}
            connState="connected"
            threads={[
              {
                id: ID,
                title: "Primary child",
                provider: "codex",
                model: "gpt-5",
                status: "idle",
              } as Thread,
            ]}
            skillCache={createSkillCache()}
            isMobile={false}
            summarize={() => ({ statusKind: "idle", context: null, modelLabel: null })}
            canOpen={() => true}
            onOpen={() => {}}
            onClick={() => {}}
            onTurnStatusChange={() => {}}
            onRespond={() => Promise.resolve()}
            onRestore={() => Promise.resolve()}
          />
        </HostRuntimeContext>
      );
    }, host);
    peek.peek(ID);
    flush();

    const tag = document.querySelector<HTMLElement>('[role="dialog"] [data-host-tag]')!;
    expect(tag.textContent).toBe("Studio");
    expect(tag.dataset.tone).toBe("connecting");

    setPrimaryTone("online");
    flush();
    expect(tag.dataset.tone).toBeUndefined();
  });
});
