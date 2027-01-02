import { flush as flushSync, createRoot, createSignal, merge, type ComponentProps } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { must } from "../../test/assert";
import { makeThread } from "../../test/builders";
import { asHostId } from "../../lib/daemon/hostRef";
import { i18n, setLocale } from "../../lib/i18n/runtime";
import { bindOverlay } from "../../lib/interaction/overlay";
import { buildNewThreadCatalog } from "../../lib/locations/locationCatalog";
import { buildQuickSwitcherItems, type QuickSwitcherItem } from "../../lib/shell/quickSwitcher";
import { buildSidebarSections } from "../../lib/sidebar/sidebar";
import { QuickSwitcher } from "./QuickSwitcher";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { createHarnessSubagentStore } from "../../lib/threads/harnessSubagents";
import { fakeRoutedClient } from "../../test/fakeDaemon";
import type { HarnessSubagentInfo, HarnessSubagentUpdate } from "../../lib/daemon/daemon";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

function unmountSwitcher() {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
}

afterEach(() => {
  unmountSwitcher();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const thread = (
  id: string,
  detail: string | null,
  shortId: string | null,
  title = "Review",
): QuickSwitcherItem => ({
  kind: "thread",
  key: `thread:${id}`,
  title,
  detail,
  keywords: [],
  threadId: id,
  shortId,
  parentTitle: null,
  status: "idle",
  model: null,
  harness: "codex",
  latestActivityAt: "2026-12-14T10:00:00.000Z",
});

const resultsScrollport = () => document.querySelector('[role="tabpanel"]')!.parentElement!;

type SwitcherProps = ComponentProps<typeof QuickSwitcher>;

async function mountSwitcher(
  options: Partial<Omit<SwitcherProps, "history">> & {
    history?: Partial<SwitcherProps["history"]>;
  } = {},
) {
  Element.prototype.scrollIntoView = vi.fn();
  const history = merge(
    {
      client: null,
      onResume: async () => "",
      onRestore: async () => null,
      onImport: async () => "",
      onOpenThread: () => {},
      onOpenWorktree: () => {},
    },
    options.history ?? {},
  );
  dispose = render(
    () => (
      <QuickSwitcher
        open
        isMobile={false}
        items={[thread("a", "one", null)]}
        currentThreadId={null}
        onClose={() => {}}
        onSelect={() => {}}
        {...options}
        history={history}
      />
    ),
    document.body,
  );
  const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  if (input) await vi.waitUntil(() => document.querySelector('[role="listbox"]'));
  const type = (value: string) => {
    input.value = value;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  return { input, type };
}

describe("QuickSwitcher progressive results", () => {
  const items = [
    thread("root", null, null, "Root"),
    ...Array.from({ length: 65 }, (_, index) => ({
      ...thread(String(index), null, null, `Child ${String(index).padStart(2, "0")}`),
      rootThreadId: "root",
      parentTitle: "Root",
    })),
    thread("other", null, null, "Other"),
  ];
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

  it("fills the viewport before paint, then appends the remaining groups over frames", async () => {
    const frames = stubFrames();
    await mountSwitcher({ items, currentThreadId: "root" });
    const initial = options();
    expect(initial.length).toBeGreaterThanOrEqual(15);
    expect(initial.length).toBeLessThan(65);
    frames.flush();
    expect(options()).toEqual(initial);
    frames.flush();
    expect(options().length).toBeGreaterThan(initial.length);
    expect(options().length).toBeLessThan(66);
    for (let i = 0; i < 6; i++) frames.flush();
    expect(options()).toHaveLength(66);
    expect(options()[0]).toBe(initial[0]);
    expect(options().at(-1)?.id).toMatch(/thread:other$/);
  });

  it("wraps across unmounted groups and reveals the selected option synchronously", async () => {
    stubFrames();
    const { input } = await mountSwitcher({ items, currentThreadId: "root" });
    expect(options().at(-1)?.id).not.toMatch(/thread:other$/);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    flushSync();
    const active = document.getElementById(input.getAttribute("aria-activedescendant")!);
    expect(active?.id).toMatch(/thread:other$/);
    expect(active?.getAttribute("aria-selected")).toBe("true");
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts.at(-1)).toBe(active);
  });

  it("never writes the previous session's filter into a reopened search field", async () => {
    const [open, setOpen] = createSignal(true);
    const { type } = await mountSwitcher({
      items,
      get open() {
        return open();
      },
    });
    type("Child 42");
    flushSync();
    setOpen(false);
    flushSync();
    const writes = vi.spyOn(HTMLInputElement.prototype, "value", "set");
    setOpen(true);
    flushSync();
    const field = document.querySelector<HTMLInputElement>('input[role="combobox"]');
    expect(field?.value).toBe("");
    expect(writes).not.toHaveBeenCalledWith("Child 42");
  });

  it("cancels in-flight chunks on query replacement, history navigation and reopening", async () => {
    const frames = stubFrames();
    const [open, setOpen] = createSignal(true);
    const { type } = await mountSwitcher({
      items,
      currentThreadId: "root",
      get open() {
        return open();
      },
    });
    const initial = options().length;
    frames.flush();
    type("Child");
    flushSync();
    frames.flush();
    expect(options()).toHaveLength(initial);
    type("Child 42");
    flushSync();
    frames.flush();
    expect(options()).toHaveLength(1);
    expect(options()[0]?.id).toMatch(/thread:42$/);
    type("");
    flushSync();
    frames.flush();
    const [active, archived] = document.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    archived!.click();
    flushSync();
    frames.flush();
    frames.flush();
    expect(options()).toHaveLength(initial);
    active!.click();
    flushSync();
    frames.flush();
    setOpen(false);
    flushSync();
    expect(options()).toHaveLength(0);
    setOpen(true);
    flushSync();
    frames.flush();
    expect(options()).toHaveLength(initial);
    frames.flush();
    expect(options().length).toBeGreaterThan(initial);
  });
});

describe("QuickSwitcher keys", () => {
  it("keeps the search field usable on cold open and restores focus after Escape and a warm selection", async () => {
    vi.useFakeTimers();
    const opener = document.createElement("button");
    opener.style.position = "fixed";
    document.body.append(opener);
    opener.focus();
    const [open, setOpen] = createSignal(false);
    const onSelect = vi.fn();
    opener.onclick = () => setOpen(true);
    await mountSwitcher({
      get open() {
        return open();
      },
      onClose: () => setOpen(false),
      onSelect,
    });
    const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    const escape = () =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    setOpen(true);
    flushSync();
    expect(input()).toBeTruthy();
    escape();
    flushSync();
    await vi.advanceTimersByTimeAsync(500);
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(opener);

    opener.click();
    flushSync();
    input().value = "Review";
    input().dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(32);
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe("Review");
    expect(document.getElementById(input().getAttribute("aria-activedescendant")!)).toBeTruthy();
    escape();
    flushSync();
    await vi.advanceTimersByTimeAsync(500);
    expect(document.activeElement).toBe(opener);
    opener.click();
    flushSync();
    await vi.advanceTimersByTimeAsync(32);
    expect(input().value).toBe("");
    document.querySelector<HTMLButtonElement>('[role="option"]')!.click();
    await vi.advanceTimersByTimeAsync(500);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(input()).toBeNull();
    opener.focus();
    setOpen(true);
    flushSync();
    await vi.advanceTimersByTimeAsync(32);
    input().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(input()).toBeNull();
  });

  it("opens search from a hardware keyboard on touch and hands focus to the selected thread", async () => {
    stubMatchMedia((query) => query.includes("coarse"));
    const [open, setOpen] = createSignal(true);
    const main = document.createElement("main");
    main.id = "main-content";
    main.tabIndex = -1;
    document.body.append(main);
    const { input } = await mountSwitcher({
      isMobile: true,
      byKeyboard: true,
      get open() {
        return open();
      },
      onClose: () => setOpen(false),
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(document.activeElement).toBe(main));
  });

  it("skips a result removed while the switcher is open without moving pinned rows", async () => {
    const [items, setItems] = createSignal([thread("a", null, null), thread("b", null, null)]);
    const onSelect = vi.fn();
    const { input } = await mountSwitcher({
      get items() {
        return items();
      },
      onSelect,
    });
    input.focus();
    const first = document.getElementById(input.getAttribute("aria-activedescendant")!)!;
    setItems((current) => current.slice(1));
    flushSync();
    expect(first.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(input.getAttribute("aria-activedescendant")!)).not.toBe(first);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    flushSync();
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ threadId: "b" }), true);
  });

  it("returns to main when Escape has no surviving opener", async () => {
    const main = document.createElement("main");
    main.id = "main-content";
    main.tabIndex = -1;
    const opener = document.createElement("button");
    document.body.append(main, opener);
    opener.focus();
    const [open, setOpen] = createSignal(true);
    const { input } = await mountSwitcher({
      get open() {
        return open();
      },
      onClose: () => setOpen(false),
    });
    input.focus();
    opener.remove();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(main));
  });

  it("moves the active result with wrapping arrows while focus stays in the search field", async () => {
    await mountSwitcher({
      items: [thread("a", "one", null), thread("b", "two", null), thread("c", "three", null)],
    });
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-activedescendant], input[role="combobox"]',
    )!;
    input.focus();
    const active = () =>
      document.getElementById(input.getAttribute("aria-activedescendant") ?? "")?.textContent;
    const press = (key: string) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    const rows = [...document.querySelectorAll('[role="option"][data-thread-row]')].map(
      (row) => row.textContent,
    );
    expect(active()).toBe(rows[0]);
    press("ArrowUp");
    flushSync();
    expect(active()).toBe(rows[2]);
    press("ArrowDown");
    flushSync();
    expect(active()).toBe(rows[0]);
    press("ArrowDown");
    flushSync();
    expect(active()).toBe(rows[1]);
    expect(document.activeElement).toBe(input);
  });

  it("restarts the two-frame snap for results crossed again on the next arrow", async () => {
    const frames = stubFrames();
    const { input } = await mountSwitcher({
      items: [thread("a", "one", null), thread("b", "two", null), thread("c", "three", null)],
    });
    const rows = [...document.querySelectorAll('[role="option"][data-thread-row]')];
    expect(rows).toHaveLength(3);
    const snapped = () => rows.filter((row) => row.hasAttribute("data-selection-snap"));
    const next = () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(snapped()).toEqual([]);
    next();
    flushSync();
    expect(snapped()).toEqual(rows.slice(0, 2));
    frames.flush();
    next();
    flushSync();
    frames.flush();
    expect(snapped()).toEqual(rows.slice(1));
    frames.flush();
    expect(snapped()).toEqual([]);
  });

  it("updates only the leaving and entering rows when moving active selection", async () => {
    const { default: SwitcherResults } = await import("./SwitcherResults");
    const [active, setActive] = createSignal("thread:a");
    const optionId = vi.fn((key: string) => key);
    const items = ["a", "b", "c", "d", "e"].map((id) => thread(id, null, null, id));
    dispose = render(
      () => (
        <SwitcherResults
          open
          isMobile={false}
          items={items}
          currentThreadId={null}
          pending={false}
          tab="active"
          query=""
          listId="results"
          optionId={optionId}
          activeKey={active()}
          locked={false}
          onActive={setActive}
          onSelect={() => {}}
          register={() => {}}
        />
      ),
      document.body,
    );
    for (const [previous, key] of [
      ["thread:a", "thread:b"],
      ["thread:b", "thread:c"],
    ] as const) {
      optionId.mockClear();
      setActive(key);
      flushSync();
      expect(optionId.mock.calls.map(([id]) => id).sort()).toEqual([previous, key]);
      expect(document.getElementById(key)?.getAttribute("aria-selected")).toBe("true");
    }
  });

  it("leaves fresh results scrollports untouched on open and reopen", async () => {
    const frames = stubFrames();
    const reads = vi.spyOn(Element.prototype, "scrollTop", "get");
    const writes = vi.spyOn(Element.prototype, "scrollTop", "set");
    const [open, setOpen] = createSignal(true);
    await mountSwitcher({
      get open() {
        return open();
      },
    });
    const first = resultsScrollport();
    frames.flush();
    expect(reads.mock.contexts).not.toContain(first);
    expect(writes.mock.contexts).not.toContain(first);

    first.dispatchEvent(new Event("scroll"));
    flushSync();
    setOpen(false);
    flushSync();
    setOpen(true);
    flushSync();
    const second = resultsScrollport();
    expect(second).not.toBe(first);
    first.dispatchEvent(new Event("scroll"));
    flushSync();
    document.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click();
    flushSync();
    frames.flush();
    expect(reads.mock.contexts).not.toContain(second);
    expect(writes.mock.contexts).not.toContain(second);
  });

  it("resets once when keyboard navigation returns to the first result before a scroll event", async () => {
    const { input } = await mountSwitcher({
      items: [thread("a", null, null), thread("b", null, null)],
    });
    const scrollEl = resultsScrollport();
    const writes = vi.spyOn(scrollEl, "scrollTop", "set");
    const press = (key: string) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    press("ArrowDown");
    flushSync();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledOnce();
    press("ArrowUp");
    flushSync();
    expect(writes.mock.calls).toEqual([[0]]);
    press("PageUp");
    flushSync();
    expect(writes.mock.calls).toEqual([[0]]);
  });

  it("opens with motion=none and unmounts immediately on close", async () => {
    vi.useFakeTimers();
    const [open, setOpen] = createSignal(true);
    const sourceItems = [thread("a", "one", null, "Alpha"), thread("b", "two", null, "Beta")];
    await mountSwitcher({
      get open() {
        return open();
      },
      get items() {
        return open() ? sourceItems : [];
      },
      onClose: () => setOpen(false),
    });
    expect(document.querySelector('[role="dialog"]')?.getAttribute("data-motion")).toBe("none");
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
    setOpen(false);
    flushSync();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe("QuickSwitcher search", () => {
  it("points an empty Active search at Find in thread, but not on a phone", async () => {
    const { type } = await mountSwitcher();
    type("hello");
    flushSync();
    const empty = [...document.querySelectorAll('[role="status"]')].find((el) =>
      el.textContent?.includes("No matches for “hello”"),
    );
    expect(empty?.textContent).toMatch(/Press (⌘F|Ctrl\+F) in a thread to search its messages\./);
    unmountSwitcher();

    const phone = await mountSwitcher({ isMobile: true });
    phone.type("hello");
    flushSync();
    expect(document.body.textContent).toContain("No matches for “hello”");
    expect(document.body.textContent).not.toContain("search its messages");
  });

  it("shows the primary host notice only for Sessions", async () => {
    const client = {
      fetchThreadHistory: async () => ({
        entries: [],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      listArchivedLocations: async () => ({ workspaces: [], hasMore: false }),
      fetchRecentHarnessSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    await mountSwitcher({
      history: { client: client as never, hostLabel: "Mac Studio" },
    });
    const shown = () => {
      const copy = document.body.cloneNode(true) as HTMLElement;
      for (const el of copy.querySelectorAll("[hidden]")) el.remove();
      return copy.textContent ?? "";
    };
    const tabNamed = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (tab) => tab.textContent === name,
      )!;
    tabNamed("Archived").click();
    await vi.waitFor(() => expect(shown()).toContain("No archived threads"));
    expect(shown()).not.toContain("Mac Studio");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.value = "nothing";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.runOnlyPendingTimersAsync();
    expect(shown()).toContain("No matches for “nothing”");
    expect(shown()).not.toContain("search its messages");

    tabNamed("Sessions").click();
    await vi.waitFor(() => expect(shown()).toContain("No recent sessions"));
    expect(shown()).toContain("Showing sessions on Mac Studio only");
  });

  const archiveClient = (archivedAt: string) => ({
    fetchThreadHistory: vi.fn().mockResolvedValue({
      entries: [
        {
          agent: makeThread("same", {
            archivedAt,
            workspaceId: "ws",
            persistence: { provider: "claude", sessionId: "s" },
          }),
          project: null,
        },
      ],
      pageInfo: { hasMore: false },
    }),
    listArchivedLocations: vi.fn().mockResolvedValue({
      workspaces: [{ workspaceId: "ws", name: "Example", archivedAt, agents: [] }],
      hasMore: false,
    }),
    fetchRecentHarnessSessions: vi.fn().mockResolvedValue({ entries: [] }),
  });
  const archiveOptions = () => [
    ...document.querySelectorAll<HTMLElement>('[role="tabpanel"]:not([hidden]) [role="option"]'),
  ];
  const openArchive = () =>
    document.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click();

  it("keeps matching worktree and thread details distinct while navigating archive results", async () => {
    const archivedAt = "2026-12-14T10:00:00Z";
    const client = archiveClient(archivedAt);
    client.listArchivedLocations.mockResolvedValue({
      workspaces: [
        {
          workspaceId: "ws",
          name: "Example",
          projectName: "Queue",
          archivedAt,
          agents: [{ id: "a", title: "Queue" }],
        },
      ],
      hasMore: false,
    });
    const { input } = await mountSwitcher({ history: { client } });
    openArchive();
    await vi.waitFor(() => expect(archiveOptions()).toHaveLength(2));
    const row = must(archiveOptions()[1]);
    const details = () =>
      [...row.querySelectorAll("span")].filter((el) => el.textContent === "Queue");
    const original = details();
    expect(original).toHaveLength(2);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    flushSync();
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(details()[0]).toBe(original[0]);
    expect(details()[1]).toBe(original[1]);
  });

  it.each(["resume", "restore"])(
    "keeps peer identity through keyboard %s across colliding IDs",
    async (action) => {
      const client = archiveClient("2026-12-14T10:00:00Z");
      const peer = archiveClient("2026-12-13T10:00:00Z");
      const onResume = vi.fn(async () => "srv:same");
      const onRestore = vi.fn(async () => null);
      const opened = vi.fn();
      const { input } = await mountSwitcher({
        history: {
          client,
          hostLabel: "Studio",
          peers: [{ hostId: asHostId("srv"), label: "Mini", client: peer }],
          onResume,
          onRestore,
          onOpenThread: opened,
          onOpenWorktree: (worktree) => opened(worktree.id),
        },
      });
      openArchive();
      await vi.waitFor(() => expect(archiveOptions()).toHaveLength(4));
      const rows = archiveOptions();
      expect(new Set(rows.map((row) => row.id)).size).toBe(4);
      expect(rows.map((row) => row.dataset.hostId)).toEqual(["", "srv", "", "srv"]);
      expect(rows.map((row) => row.querySelector("[data-host-tag]")?.textContent)).toEqual([
        undefined,
        "Mini",
        undefined,
        "Mini",
      ]);
      const key = (key: string) =>
        input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      const peerRow = must(rows[action === "resume" ? 1 : 3]);
      expect(
        document.getElementById(peerRow.getAttribute("aria-describedby")!)?.textContent,
      ).toContain("Mini");
      key(action === "resume" ? "ArrowDown" : "ArrowUp");
      flushSync();
      expect(input.getAttribute("aria-activedescendant")).toBe(peerRow.id);
      key("Enter");
      flushSync();
      const resuming = action === "resume";
      const request = resuming ? onResume : onRestore;
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining(
          resuming ? { id: "srv:same", locationId: "srv:ws" } : { id: "srv:ws" },
        ),
      );
      await vi.waitFor(() => expect(opened).toHaveBeenCalledWith(resuming ? "srv:same" : "srv:ws"));
    },
  );

  it("retries a partial archive error, drops disconnected peers and keeps Sessions local", async () => {
    const client = archiveClient("2026-12-14T10:00:00Z");
    const peer = archiveClient("2026-12-13T10:00:00Z");
    peer.fetchThreadHistory.mockRejectedValueOnce(new Error("peer unavailable"));
    peer.listArchivedLocations.mockRejectedValueOnce(new Error("peer unavailable"));
    const [peers, setPeers] = createSignal([
      { hostId: asHostId("srv"), label: "Mini", client: peer },
    ]);
    await mountSwitcher({
      history: {
        client,
        hostLabel: "Studio",
        get peers() {
          return peers();
        },
      },
    });
    openArchive();
    await vi.waitFor(() => expect(archiveOptions()).toHaveLength(2));
    expect(document.body.textContent?.split("Mini: peer unavailable")).toHaveLength(2);
    const retries = [...document.querySelectorAll("button")].filter(
      (button) => button.textContent === "Retry",
    );
    expect(retries).toHaveLength(1);
    must(retries[0]).click();
    await vi.waitFor(() => expect(archiveOptions()).toHaveLength(4));
    expect(document.body.textContent).not.toContain("peer unavailable");
    expect(client.fetchThreadHistory).toHaveBeenCalledTimes(1);
    setPeers([]);
    await vi.waitFor(() =>
      expect(archiveOptions().map((row) => row.dataset.hostId)).toEqual(["", ""]),
    );
    setPeers([{ hostId: asHostId("srv"), label: "Mini", client: peer }]);
    flushSync();
    document.querySelectorAll<HTMLButtonElement>('[role="tab"]')[2]!.click();
    await vi.waitFor(() => expect(client.fetchRecentHarnessSessions).toHaveBeenCalledTimes(1));
    expect(peer.fetchRecentHarnessSessions).not.toHaveBeenCalled();
  });

  it("withholds the empty state until the failed section returns", async () => {
    const client = archiveClient("2026-12-14T10:00:00Z");
    client.fetchThreadHistory
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue({ entries: [], pageInfo: { hasMore: false } });
    client.listArchivedLocations.mockResolvedValue({ workspaces: [], hasMore: false });
    await mountSwitcher({ history: { client } });
    openArchive();
    await vi.waitFor(() => expect(document.body.textContent).toContain("unavailable"));
    const empty = i18n().t("switcher.history.emptyArchivedTitle");
    expect(document.body.textContent).not.toContain(empty);
    must(
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Retry"),
    ).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain(empty));
    expect(client.listArchivedLocations).toHaveBeenCalledTimes(1);
  });

  it("clears the query and focuses the field when the tab changes", async () => {
    const { input, type } = await mountSwitcher();
    type("history");
    flushSync();
    (document.activeElement as HTMLElement | null)?.blur();
    const archived = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (tab) => tab.textContent === "Archived",
    )!;
    archived.click();
    flushSync();
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("Search archived threads and worktrees…");
    expect(document.activeElement).toBe(input);
  });

  it("reloads history after reconnect and ignores a previous client's late restore", async () => {
    const makeClient = (name: string) => ({
      fetchThreadHistory: async () => ({ entries: [], pageInfo: { hasMore: false } }),
      listArchivedLocations: async () => ({
        workspaces: [{ workspaceId: "ws", name, archivedAt: "2026-12-14T10:00:00Z", agents: [] }],
        hasMore: false,
      }),
    });
    const [client, setClient] = createSignal<SwitcherProps["history"]["client"]>(
      makeClient("Old") as never,
    );
    let finish!: (id: string) => void;
    const onOpenThread = vi.fn();
    const { input } = await mountSwitcher({
      history: {
        get client() {
          return client();
        },
        onRestore: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
        onOpenThread,
      },
    });
    document.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click();
    flushSync();
    const active = () => document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
    await vi.waitFor(() => expect(active()?.textContent).toContain("Old"));
    active()!.click();
    flushSync();
    expect(input.disabled).toBe(true);
    setClient(null);
    flushSync();
    expect(active()).toBeNull();
    setClient(makeClient("New") as never);
    await vi.waitFor(() => expect(active()?.textContent).toContain("New"));
    finish("old-thread");
    await Promise.resolve();
    expect(onOpenThread).not.toHaveBeenCalled();
    expect(input.disabled).toBe(false);
  });

  it("skips unavailable archived threads on entry and arrow navigation", async () => {
    const entries = ["gone", "live"].map((id) => ({
      agent: makeThread(id, {
        title: id,
        archivedAt: "2026-12-14T10:00:00.000Z",
        persistence: id === "live" ? { provider: "claude", sessionId: "s" } : null,
      }),
      project: null,
    }));
    const client = {
      fetchThreadHistory: async () => ({ entries, pageInfo: { hasMore: false, nextCursor: null } }),
      listArchivedLocations: async () => ({ workspaces: [], hasMore: false }),
    };
    const { input } = await mountSwitcher({ history: { client: client as never } });
    document.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!.click();
    flushSync();
    const options = () =>
      document.querySelectorAll<HTMLElement>('[role="tabpanel"]:not([hidden]) [role="option"]');
    await vi.waitFor(() => expect(options()).toHaveLength(2));
    expect(options()[0]!.querySelector("[data-host-tag]")).toBeNull();
    expect(options()[0]!.getAttribute("aria-disabled")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options()[1]!.id);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    flushSync();
    expect(input.getAttribute("aria-activedescendant")).toBe(options()[1]!.id);
  });

  it("locks navigation while resuming, keeps busy state through close, and prunes the resumed item from cache", async () => {
    let resolveResume!: (id: string) => void;
    const onResume = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveResume = resolve;
        }),
    );
    const onOpenThread = vi.fn();
    const makeEntry = (id: string, title: string) => ({
      agent: {
        id,
        title,
        provider: "claude",
        model: null,
        cwd: "/tmp/repo",
        workspaceId: `ws-${id}`,
        updatedAt: "2026-12-14T10:00:00.000Z",
        archivedAt: "2026-12-14T10:00:00.000Z",
        persistence: { provider: "claude", sessionId: `s-${id}` },
      },
      project: null,
    });
    const fetchThreadHistory = vi
      .fn()
      .mockResolvedValueOnce({
        entries: [makeEntry("t1", "First archived"), makeEntry("t2", "Second archived")],
        pageInfo: { hasMore: false, nextCursor: null },
      })
      .mockReturnValue(new Promise(() => {}));
    const listArchivedLocations = vi.fn(async () => ({
      workspaces: [
        {
          workspaceId: "ws-t1",
          projectId: "p1",
          projectName: "ren",
          name: "first",
          branch: "first",
          archivedAt: "2026-12-14T10:00:00.000Z",
          agents: [],
        },
      ],
      hasMore: false,
    }));
    const client = {
      fetchThreadHistory,
      listArchivedLocations,
      fetchRecentHarnessSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    const [open, setOpen] = createSignal(true);
    const onClose = vi.fn(() => setOpen(false));
    await mountSwitcher({
      get open() {
        return open();
      },
      history: { client: client as never, onResume, onOpenThread },
      onClose,
    });

    const tabNamed = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (tab) => tab.textContent === name,
      )!;
    tabNamed("Archived").click();
    flushSync();
    const options = () => [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="listbox"][aria-label="Archived results"] [role="group"][aria-label="Archived threads"] [role="option"]',
      ),
    ];
    await vi.waitFor(() => expect(options()).toHaveLength(2));

    must(options()[0], "first archived option").click();
    flushSync();
    expect(options()[0]?.getAttribute("aria-busy")).toBe("true");
    expect(options()[1]?.getAttribute("aria-disabled")).toBe("true");

    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(input.disabled).toBe(true);
    expect(tabNamed("Active").disabled).toBe(true);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    tabNamed("Active").click();
    flushSync();
    expect(tabNamed("Archived").getAttribute("aria-selected")).toBe("true");

    vi.useFakeTimers();
    resolveResume("t1");
    await Promise.resolve();
    await Promise.resolve();
    expect(onOpenThread).toHaveBeenCalledWith("t1");
    expect(onClose).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(onClose).not.toHaveBeenCalled();
    expect(options()[0]?.getAttribute("aria-busy")).toBe("true");
    vi.advanceTimersToNextFrame();
    flushSync();
    expect(onClose).toHaveBeenCalledWith(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    vi.useRealTimers();

    setOpen(true);
    flushSync();
    tabNamed("Archived").click();
    await vi.waitFor(() =>
      expect(options().map((el) => el.textContent)).toEqual([
        expect.stringContaining("Second archived"),
      ]),
    );
    expect(document.body.textContent).not.toContain("First archived");
  });

  it("unlocks navigation and shows an inline error when resume fails", async () => {
    let rejectResume!: (err: Error) => void;
    const onResume = vi.fn(
      () =>
        new Promise<string>((_, reject) => {
          rejectResume = reject;
        }),
    );
    const client = {
      fetchThreadHistory: async () => ({
        entries: [
          {
            agent: {
              id: "t1",
              title: "Broken archive",
              provider: "claude",
              model: null,
              cwd: "/tmp/repo",
              workspaceId: "ws-1",
              updatedAt: "2026-12-14T10:00:00.000Z",
              archivedAt: "2026-12-14T10:00:00.000Z",
              persistence: { provider: "claude", sessionId: "s1" },
            },
            project: null,
          },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      listArchivedLocations: async () => ({ workspaces: [], hasMore: false }),
      fetchRecentHarnessSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    await mountSwitcher({
      history: { client: client as never, onResume },
    });

    const tabNamed = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (tab) => tab.textContent === name,
      )!;
    tabNamed("Archived").click();
    flushSync();
    const option = () =>
      document.querySelector<HTMLButtonElement>(
        '[role="listbox"][aria-label="Archived results"] [role="group"][aria-label="Archived threads"] [role="option"]',
      );
    await vi.waitFor(() => expect(option()).not.toBeNull());

    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(input.disabled).toBe(true);
    expect(tabNamed("Active").disabled).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);

    rejectResume(new Error("Branch is checked out elsewhere"));
    await vi.waitFor(() =>
      expect(option()!.textContent).toContain("Branch is checked out elsewhere"),
    );
    expect(input.disabled).toBe(false);
    expect(tabNamed("Active").disabled).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(option()!.getAttribute("aria-busy")).toBeNull();
    const listbox = document.querySelector('[role="listbox"][aria-label="Archived results"]')!;
    expect(listbox.querySelector('[role="alert"]')).toBeNull();
    const outerAlert = document.querySelector('[role="alert"]');
    expect(outerAlert?.textContent).toContain("Branch is checked out elsewhere");
    const descId = option()!.getAttribute("aria-describedby")!;
    expect(document.getElementById(descId)?.textContent).toContain(
      "Branch is checked out elsewhere",
    );

    unmountSwitcher();
    stubMatchMedia((query) => query === "(pointer: coarse)");
    let rejectMobileResume!: (err: Error) => void;
    await mountSwitcher({
      isMobile: true,
      history: {
        client: client as never,
        onResume: () =>
          new Promise<string>((_, reject) => {
            rejectMobileResume = reject;
          }),
      },
    });
    tabNamed("Archived").click();
    await vi.waitFor(() => expect(option()).not.toBeNull());
    const mobileInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    mobileInput.focus();
    mobileInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(mobileInput.disabled).toBe(true);
    rejectMobileResume(new Error("Mobile resume failed"));
    await vi.waitFor(() => expect(option()!.textContent).toContain("Mobile resume failed"));
    expect(mobileInput.disabled).toBe(false);
    expect(document.activeElement).toBe(mobileInput);
  });

  it("resets scrollTop to 0 before DOM mutation when filtering across Active and Archived tabs", async () => {
    const frames = stubFrames();
    const client = {
      fetchThreadHistory: async () => ({
        entries: [],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      listArchivedLocations: async () => ({ workspaces: [], hasMore: false }),
      fetchRecentHarnessSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    const { input, type } = await mountSwitcher({
      items: [
        thread("a", "one", null, "Alpha"),
        thread("b", "two", null, "Beta"),
        thread("c", "three", null, "Gamma"),
        thread("d", "four", null, "Delta"),
      ],
      history: { client: client as never },
    });
    const listbox = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Results"]')!;
    const scrollEl = resultsScrollport();
    const optionCount = () => listbox.querySelectorAll('[role="option"]').length;
    const hasClearButton = () =>
      document.querySelector('button[aria-label="Clear search"]') !== null;
    const activeText = () =>
      document.getElementById(input.getAttribute("aria-activedescendant") ?? "")?.textContent;

    let scrollPos = 0;
    const writes: { value: number; optionsAtWrite: number; clearShownAtWrite: boolean }[] = [];
    Object.defineProperty(scrollEl, "scrollTop", {
      configurable: true,
      get: () => scrollPos,
      set: (value: number) => {
        scrollPos = value;
        writes.push({
          value,
          optionsAtWrite: optionCount(),
          clearShownAtWrite: hasClearButton(),
        });
      },
    });

    scrollPos = 180;
    scrollEl.dispatchEvent(new Event("scroll"));
    flushSync();

    type("gamma");
    flushSync();
    expect(scrollEl.scrollTop).toBe(0);
    expect(optionCount()).toBe(1);
    expect(activeText()).toContain("Gamma");
    expect(writes).toEqual([{ value: 0, optionsAtWrite: 4, clearShownAtWrite: false }]);

    writes.length = 0;
    scrollEl.dispatchEvent(new Event("scroll"));
    flushSync();
    frames.flush();
    type("");
    flushSync();
    expect(writes).toEqual([]);
    expect(optionCount()).toBe(4);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    scrollPos = 90;

    type("delta");
    flushSync();
    expect(scrollEl.scrollTop).toBe(0);
    expect(optionCount()).toBe(1);
    expect(activeText()).toContain("Delta");
    expect(writes).toEqual([{ value: 0, optionsAtWrite: 4, clearShownAtWrite: false }]);

    const archivedTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (t) => t.textContent === "Archived",
    )!;
    writes.length = 0;
    scrollEl.dispatchEvent(new Event("scroll"));
    flushSync();
    archivedTab.click();
    flushSync();
    expect(writes).toEqual([{ value: 0, optionsAtWrite: 1, clearShownAtWrite: true }]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("No archived threads"));

    scrollPos = 140;
    scrollEl.dispatchEvent(new Event("scroll"));
    flushSync();
    writes.length = 0;

    type("old");
    flushSync();
    expect(scrollEl.scrollTop).toBe(0);
    expect(hasClearButton()).toBe(true);
    expect(writes).toEqual([{ value: 0, optionsAtWrite: 4, clearShownAtWrite: false }]);
  });

  it("syncs aria-expanded and single-listbox aria-controls across tabs, pairs tabpanels, and guards modifiers and zero-match arrows", async () => {
    const client = {
      fetchThreadHistory: async () => ({
        entries: [
          {
            agent: {
              id: "t1",
              title: "Archived one",
              provider: "claude",
              model: null,
              cwd: "/tmp/repo",
              workspaceId: "ws-1",
              updatedAt: "2026-12-14T10:00:00.000Z",
              archivedAt: "2026-12-14T10:00:00.000Z",
              persistence: { provider: "claude", sessionId: "s1" },
            },
            project: null,
          },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      listArchivedLocations: async () => ({
        workspaces: [
          {
            workspaceId: "ws-2",
            projectId: "p1",
            projectName: "ren",
            name: "feat-x",
            branch: "feat-x",
            archivedAt: "2026-12-14T10:00:00.000Z",
            agents: [],
          },
        ],
        hasMore: false,
      }),
      fetchRecentHarnessSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    const { input } = await mountSwitcher({
      items: [thread("a", "one", null, "Alpha"), thread("b", "two", null, "Beta")],
      history: { client: client as never },
    });
    const tabNamed = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (tab) => tab.textContent === name,
      )!;

    const activeTab = tabNamed("Active");
    const activePanelId = activeTab.getAttribute("aria-controls")!;
    expect(activePanelId).toBeTruthy();
    expect(document.getElementById(activePanelId)?.getAttribute("role")).toBe("tabpanel");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBeTruthy();

    const firstDesc = input.getAttribute("aria-activedescendant");
    const shiftDown = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(shiftDown);
    expect(shiftDown.defaultPrevented).toBe(false);
    expect(input.getAttribute("aria-activedescendant")).toBe(firstDesc);

    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "N",
        ctrlKey: true,
        shiftKey: false,
        bubbles: true,
        cancelable: true,
      }),
    );
    flushSync();
    expect(input.getAttribute("aria-activedescendant")).not.toBe(firstDesc);

    input.value = "zzzz-no-match";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.getAttribute("aria-controls")).toBeNull();
    const zeroArrow = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(zeroArrow);
    expect(zeroArrow.defaultPrevented).toBe(false);

    tabNamed("Archived").click();
    await vi.waitFor(() =>
      expect(
        document.querySelectorAll('[role="listbox"][aria-label="Archived results"]'),
      ).toHaveLength(1),
    );
    const archivedList = document.querySelector<HTMLElement>(
      '[role="listbox"][aria-label="Archived results"]',
    )!;
    expect(archivedList.querySelectorAll('[role="group"]')).toHaveLength(2);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBe(archivedList.id);
    const archivedPanelId = tabNamed("Archived").getAttribute("aria-controls")!;
    expect(document.getElementById(archivedPanelId)?.getAttribute("role")).toBe("tabpanel");

    const scrollEl = resultsScrollport();
    const writes = vi.spyOn(scrollEl, "scrollTop", "set");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    flushSync();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    flushSync();
    expect(writes.mock.calls).toEqual([[0]]);
    tabNamed("Sessions").click();
    flushSync();
    expect(writes.mock.calls).toEqual([[0]]);
    await vi.waitFor(() => expect(input.getAttribute("aria-expanded")).toBe("false"));
    expect(input.getAttribute("aria-controls")).toBeNull();
  });

  it("steps long lists with PageDown/PageUp and peeks threads on Alt+Enter while forwarding the original opener", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const onPeekThread = vi.fn();
    const onClose = vi.fn();
    const onSelect = vi.fn();
    const threads: QuickSwitcherItem[] = Array.from({ length: 12 }, (_, i) => ({
      kind: "thread",
      key: `thread:t${i + 1}`,
      title: `Match thread ${String(i + 1).padStart(2, "0")}`,
      detail: null,
      keywords: [],
      threadId: `t${i + 1}`,
      shortId: null,
      parentTitle: null,
      status: "idle",
      model: null,
      harness: "claude",
      latestActivityAt: `2026-12-14T10:${String(20 - i).padStart(2, "0")}:00.000Z`,
    }));
    const { input } = await mountSwitcher({
      items: threads,
      currentThreadId: "t1",
      onClose,
      onSelect,
      onPeekThread,
    });
    input.value = "Match thread";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();

    const active = () => input.getAttribute("aria-activedescendant");
    expect(active()).toMatch(/thread:t1$/);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(active()).toMatch(/thread:t9$/);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(active()).toMatch(/thread:t12$/);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "PageUp", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(active()).toMatch(/thread:t4$/);

    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    flushSync();
    expect(onPeekThread).toHaveBeenCalledWith("t4", true, opener);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    opener.remove();
  });

  it("forwards the popover opener to Peek when Quick Switcher opens from inside a popover menu", async () => {
    const trigger = document.createElement("button");
    const menu = document.createElement("div");
    const menuItem = document.createElement("button");
    menu.append(menuItem);
    document.body.append(trigger, menu);
    menuItem.focus();

    let releasePopover = () => {};
    createRoot((disposePopover) => {
      releasePopover = disposePopover;
      bindOverlay({
        modal: false,
        contains: (target) => menu.contains(target),
        opener: () => trigger,
        onClose: () => {
          menu.remove();
          disposePopover();
        },
      });
    });

    const onPeekThread = vi.fn();
    const onClose = vi.fn();
    const { input } = await mountSwitcher({
      items: [thread("t1", "Current", null), thread("t2", "Other", null)],
      currentThreadId: "t1",
      onClose,
      onPeekThread,
    });
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    flushSync();

    expect(onPeekThread).toHaveBeenCalledWith("t2", true, trigger);
    expect(onClose).toHaveBeenCalledTimes(1);
    releasePopover();
    trigger.remove();
    menu.remove();
  });

  it("keeps the contextual thread group mounted when its display label changes", async () => {
    const [rootTitle, setRootTitle] = createSignal("Auth overhaul");
    const items = () => [
      { ...thread("root", null, null, rootTitle()), rootThreadId: "root" },
      {
        ...thread("child", null, null, "Fix auth"),
        rootThreadId: "root",
        parentTitle: rootTitle(),
      },
    ];
    await mountSwitcher({
      get items() {
        return items();
      },
      currentThreadId: "root",
    });
    const groupBefore = document.querySelector<HTMLElement>('[role="group"]');
    expect(groupBefore?.getAttribute("aria-label")).toBe("In Auth overhaul");

    setRootTitle("Auth cleanup");
    flushSync();
    const groupAfter = document.querySelector<HTMLElement>('[role="group"]');
    expect(groupAfter).toBe(groupBefore);
    expect(groupAfter?.getAttribute("aria-label")).toBe("In Auth cleanup");
  });

  it("updates labels reactively across locale switches without remounting groups or losing active selection", async () => {
    const agents = [makeThread("t1", { title: "Alpha" }), makeThread("t2", { title: "Beta" })];
    const sections = buildSidebarSections(agents, [], DEFAULT_SIDEBAR_STATE);
    const catalog = buildNewThreadCatalog([], [], agents);
    const reactiveItems = () =>
      buildQuickSwitcherItems({
        sections,
        threadFolders: {},
        catalog,
        terminals: [],
        hasRightSidebarContent: true,
        hasGit: true,
        translator: i18n(),
      });

    try {
      const { input } = await mountSwitcher({
        get items() {
          return reactiveItems();
        },
      });
      input.focus();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
      flushSync();

      const groupsBefore = [...document.querySelectorAll<HTMLElement>('[role="group"]')];
      const activeIdBefore = input.getAttribute("aria-activedescendant");
      const activeRowBefore = activeIdBefore ? document.getElementById(activeIdBefore) : null;
      const initialActionsLabel = groupsBefore.at(-1)?.getAttribute("aria-label");
      const initialPlaceholder = input.placeholder;
      expect(groupsBefore.length).toBeGreaterThanOrEqual(2);
      expect(activeRowBefore?.getAttribute("aria-selected")).toBe("true");
      expect(initialActionsLabel).toBe("Actions");

      await setLocale("en-XA");

      const groupsAfter = [...document.querySelectorAll<HTMLElement>('[role="group"]')];
      expect(groupsAfter).toHaveLength(groupsBefore.length);
      for (let i = 0; i < groupsBefore.length; i++) {
        expect(groupsAfter[i]).toBe(groupsBefore[i]);
      }
      expect(groupsAfter.at(-1)?.getAttribute("aria-label")).not.toBe(initialActionsLabel);
      expect(input.placeholder).not.toBe(initialPlaceholder);
      expect(input.getAttribute("aria-activedescendant")).toBe(activeIdBefore);
      expect(document.getElementById(activeIdBefore ?? "")).toBe(activeRowBefore);
      expect(activeRowBefore?.getAttribute("aria-selected")).toBe("true");

      input.value = "cron";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
      const cronRows = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(cronRows.length).toBeGreaterThan(0);
      expect(cronRows[0]?.id).toContain("action:openSchedules");
    } finally {
      await setLocale("en");
    }
  });

  it("updates the action icon and command together in a pinned row", async () => {
    const action = {
      kind: "action",
      key: "action:current",
      title: "New thread",
      detail: null,
      keywords: [],
      action: "newThread",
      shortcut: null,
    } as const;
    const [items, setItems] = createSignal<readonly QuickSwitcherItem[]>([action]);
    const onSelect = vi.fn();
    await mountSwitcher({
      get items() {
        return items();
      },
      onSelect,
    });
    const row = document.querySelector<HTMLButtonElement>('[role="option"]')!;
    const icon = row.querySelector("svg")!.innerHTML;
    const next = { ...action, title: "Settings", action: "openSettings" } as const;
    setItems([next]);
    flushSync();
    expect(document.querySelector('[role="option"]')).toBe(row);
    expect(row.querySelector("svg")!.innerHTML).not.toBe(icon);
    row.click();
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ action: next.action });
  });

  it("pins row order and membership while open across live thread status/recency updates and nextAttention, updating metadata in place", async () => {
    const makeItem = (
      id: string,
      title: string,
      latestActivityAt: string,
      status: "idle" | "working" | "needs_input" = "idle",
    ): QuickSwitcherItem => ({
      kind: "thread",
      key: `thread:${id}`,
      title,
      detail: null,
      keywords: [],
      threadId: id,
      shortId: null,
      parentTitle: null,
      status,
      model: null,
      harness: "codex",
      latestActivityAt,
    });
    const newThreadAction: QuickSwitcherItem = {
      kind: "action",
      key: "action:newThread",
      title: "New thread",
      detail: null,
      keywords: ["new"],
      action: "newThread",
      shortcut: null,
    };
    const nextAttentionAction: QuickSwitcherItem = {
      kind: "action",
      key: "action:nextAttention",
      title: "Jump to next finished or needs input",
      detail: null,
      keywords: ["attention"],
      action: "nextAttention",
      shortcut: null,
    };

    const initialItems: QuickSwitcherItem[] = [
      makeItem("t1", "Thread 1", "2026-12-14T16:00:00.000Z"),
      makeItem("t2", "Thread 2", "2026-12-14T15:00:00.000Z"),
      makeItem("t3", "Thread 3", "2026-12-14T14:00:00.000Z"),
      makeItem("t4", "Thread 4", "2026-12-14T13:00:00.000Z"),
      makeItem("t5", "Thread 5", "2026-12-14T12:00:00.000Z"),
      makeItem("t6", "Thread 6", "2026-12-14T11:00:00.000Z"),
      makeItem("t7", "Thread 7", "2026-12-14T10:00:00.000Z"),
      newThreadAction,
    ];

    const [open, setOpen] = createSignal(true);
    const [items, setItems] = createSignal<readonly QuickSwitcherItem[]>(initialItems);
    const onSelect = vi.fn();
    const { input } = await mountSwitcher({
      get open() {
        return open();
      },
      get items() {
        return items();
      },
      onClose: () => setOpen(false),
      onSelect,
    });
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    const activeBefore = input.getAttribute("aria-activedescendant");
    expect(activeBefore).toContain("thread:t2");

    const threadRows = () => [
      ...document.querySelectorAll<HTMLButtonElement>('[role="option"][data-thread-row]'),
    ];
    const allOptions = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(threadRows().map((el) => el.id.split("-thread:")[1])).toEqual([
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
      "t6",
    ]);
    expect(allOptions().some((el) => el.id.includes("action:nextAttention"))).toBe(false);

    setItems([
      makeItem("t1", "Thread 1", "2026-12-14T16:00:00.000Z"),
      makeItem("t2", "Thread 2", "2026-12-14T15:00:00.000Z"),
      makeItem("t3", "Thread 3", "2026-12-14T18:00:00.000Z", "needs_input"),
      makeItem("t4", "Thread 4", "2026-12-14T13:00:00.000Z"),
      makeItem("t5", "Thread 5", "2026-12-14T12:00:00.000Z"),
      makeItem("t6", "Thread 6", "2026-12-14T11:00:00.000Z"),
      makeItem("t7", "Thread 7", "2026-12-14T19:00:00.000Z", "needs_input"),
      nextAttentionAction,
      newThreadAction,
    ]);
    flushSync();

    expect(threadRows().map((el) => el.id.split("-thread:")[1])).toEqual([
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
      "t6",
    ]);
    expect(allOptions().some((el) => el.id.includes("action:nextAttention"))).toBe(false);
    expect(threadRows()[2]?.textContent).toContain("needs input");
    expect(input.getAttribute("aria-activedescendant")).toBe(activeBefore);

    input.value = "Thread 7";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(threadRows().map((el) => el.id.split("-thread:")[1])).toEqual(["t7"]);

    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(threadRows().map((el) => el.id.split("-thread:")[1])).toEqual([
      "t7",
      "t3",
      "t1",
      "t2",
      "t4",
      "t5",
    ]);
    expect(allOptions().some((el) => el.id.includes("action:nextAttention"))).toBe(true);

    must(threadRows()[1], "second thread row").click();
    flushSync();
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: "thread:t3" }), false);
  });

  it("recomputes phone disambiguation when a live title rename creates a collision while open", async () => {
    const [secondTitle, setSecondTitle] = createSignal("Test");
    const items = (): QuickSwitcherItem[] => [
      {
        kind: "thread",
        key: "thread:a",
        title: "Review",
        detail: "ren / feat-auth",
        keywords: [],
        threadId: "a",
        shortId: null,
        parentTitle: null,
        branch: "feat-auth",
        status: "idle",
        model: null,
        harness: "codex",
        latestActivityAt: "2026-12-14T12:00:00.000Z",
      },
      {
        kind: "thread",
        key: "thread:b",
        title: secondTitle(),
        detail: "ren / feat-billing",
        keywords: [],
        threadId: "b",
        shortId: null,
        parentTitle: null,
        branch: "feat-billing",
        status: "idle",
        model: null,
        harness: "codex",
        latestActivityAt: "2026-12-14T11:00:00.000Z",
      },
    ];
    await mountSwitcher({
      isMobile: true,
      get items() {
        return items();
      },
    });

    const rowTexts = () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="option"][data-thread-row]')].map(
        (el) => el.textContent ?? "",
      );
    expect(rowTexts()[0]).not.toContain(", feat-auth");
    expect(rowTexts()[1]).not.toContain(", feat-billing");

    setSecondTitle("Review");
    flushSync();
    expect(rowTexts()[0]).toContain(", feat-auth");
    expect(rowTexts()[1]).toContain(", feat-billing");
  });

  it("includes global top-layer notice buttons in Quick Switcher Tab and Shift+Tab cycles", async () => {
    const globalHost = document.createElement("div");
    globalHost.dataset.globalNotices = "";
    const retry = document.createElement("button");
    retry.textContent = "Retry";
    const reload = document.createElement("button");
    reload.textContent = "Reload";
    for (const btn of [retry, reload]) {
      Object.defineProperty(btn, "offsetParent", { get: () => globalHost });
    }
    globalHost.append(retry, reload);
    document.body.append(globalHost);

    try {
      const { input } = await mountSwitcher({
        isMobile: true,
        items: [thread("t1", "Alpha", null)],
      });
      const closeBtn = document.querySelector<HTMLButtonElement>(
        '[role="dialog"] button[aria-label="Close quick switcher"]',
      )!;
      const sendTab = (shiftKey = false) =>
        (document.activeElement ?? document).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }),
        );

      input.focus();
      sendTab(true);
      expect(document.activeElement).toBe(reload);

      sendTab(true);
      expect(document.activeElement).toBe(retry);

      sendTab(true);
      expect(document.activeElement).toBe(closeBtn);

      sendTab(false);
      expect(document.activeElement).toBe(retry);

      sendTab(false);
      expect(document.activeElement).toBe(reload);

      sendTab(false);
      expect(document.activeElement).toBe(input);
    } finally {
      globalHost.remove();
    }
  });

  it("incorporates delayed subagent batch matches for an already-typed query without unpinning ordinary live updates", async () => {
    let applyUpdate!: (event: HarnessSubagentUpdate) => void;
    let resolveBatch!: (value: ReadonlyMap<string, HarnessSubagentInfo[]> | null) => void;
    const subagent = (
      id: string,
      title: string,
      status: HarnessSubagentInfo["status"],
    ): HarnessSubagentInfo => ({
      id,
      harnessId: "claude",
      model: null,
      title,
      subtitle: null,
      status,
      cwd: null,
      createdAt: "2026-12-14T06:00:00.000Z",
    });
    const threads = [
      makeThread("a", { title: "Primary work" }),
      makeThread("b", { title: "Backend work" }),
      makeThread("c", { title: "Docs work" }),
    ];
    const subscribe = (apply: (event: HarnessSubagentUpdate) => void) => {
      applyUpdate = apply;
      return { ready: Promise.resolve(), release: vi.fn() };
    };
    const client = fakeRoutedClient({
      listHarnessSubagents: async () => [],
      subscribeHarnessSubagents: subscribe,
    });
    const primaryClient = {
      listHarnessSubagents: async () => [],
      listRunningHarnessSubagents: async () => new Map(),
      listHarnessSubagentsBatch: () =>
        new Promise<ReadonlyMap<string, HarnessSubagentInfo[]> | null>((resolve) => {
          resolveBatch = resolve;
        }),
      subscribeHarnessSubagents: subscribe,
    };

    const { store, disposeStore } = createRoot((disposeStore) => ({
      disposeStore,
      store: createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => threads,
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      }),
    }));

    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.setAllThreadsRequired(true);
      const sections = buildSidebarSections(threads, [], DEFAULT_SIDEBAR_STATE);
      const catalog = buildNewThreadCatalog([], [], threads);
      const { type } = await mountSwitcher({
        get items() {
          return {
            sections,
            threadFolders: {},
            catalog,
            terminals: [],
            hasRightSidebarContent: false,
            hasGit: false,
            currentThreadId: "a",
            harnessSubagentsFor: store.forThread,
          };
        },
        get hydratedSubagents() {
          return store.switcherHydratedSubagents();
        },
      });

      type("oauth");
      flushSync();
      expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);

      applyUpdate({
        kind: "upsert",
        parentThreadId: "a",
        subagent: subagent("s-live-before", "OAuth live before batch", "running"),
      });
      flushSync();
      expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);

      resolveBatch(new Map([["b", [subagent("s-oauth", "OAuth token audit", "completed")]]]));
      await vi.waitFor(() => {
        const texts = [...document.querySelectorAll('[role="option"]')].map(
          (el) => el.textContent ?? "",
        );
        expect(texts.some((text) => text.includes("OAuth token audit"))).toBe(true);
      });

      const hydratedAfterBatch = store.switcherHydratedSubagents();
      applyUpdate({
        kind: "upsert",
        parentThreadId: "a",
        subagent: subagent("s-live", "OAuth live follow-up", "running"),
      });
      flushSync();
      expect(store.switcherHydratedSubagents()).toBe(hydratedAfterBatch);
      const pinnedTexts = [...document.querySelectorAll('[role="option"]')].map(
        (el) => el.textContent ?? "",
      );
      expect(pinnedTexts.some((text) => text.includes("OAuth token audit"))).toBe(true);
      expect(pinnedTexts.some((text) => text.includes("OAuth live before batch"))).toBe(false);
      expect(pinnedTexts.some((text) => text.includes("OAuth live follow-up"))).toBe(false);
    } finally {
      disposeStore();
    }
  });

  it("keeps empty-query pinned rows and keyboard selection intact when a delayed batch loads after a recency update", async () => {
    let resolveBatch!: (value: ReadonlyMap<string, HarnessSubagentInfo[]> | null) => void;
    const subagent = (
      id: string,
      title: string,
      status: HarnessSubagentInfo["status"],
    ): HarnessSubagentInfo => ({
      id,
      harnessId: "claude",
      model: null,
      title,
      subtitle: null,
      status,
      cwd: null,
      createdAt: "2026-12-14T06:00:00.000Z",
    });
    const [threads, setThreads] = createSignal([
      makeThread("a", { title: "Thread A", updatedAt: "2026-12-14T18:00:00.000Z" }),
      makeThread("b", { title: "Thread B", updatedAt: "2026-12-14T17:00:00.000Z" }),
      makeThread("c", { title: "Thread C", updatedAt: "2026-12-14T16:00:00.000Z" }),
      makeThread("d", { title: "Thread D", updatedAt: "2026-12-14T15:00:00.000Z" }),
      makeThread("e", { title: "Thread E", updatedAt: "2026-12-14T14:00:00.000Z" }),
      makeThread("f", { title: "Thread F", updatedAt: "2026-12-14T13:00:00.000Z" }),
      makeThread("g", { title: "Thread G", updatedAt: "2026-12-14T12:00:00.000Z" }),
      makeThread("h", { title: "Thread H", updatedAt: "2026-12-14T11:00:00.000Z" }),
    ]);
    const client = fakeRoutedClient({
      listHarnessSubagents: async () => [],
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    });
    const primaryClient = {
      listHarnessSubagents: async () => [],
      listRunningHarnessSubagents: async () => new Map(),
      listHarnessSubagentsBatch: () =>
        new Promise<ReadonlyMap<string, HarnessSubagentInfo[]> | null>((resolve) => {
          resolveBatch = resolve;
        }),
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    };

    const { store, disposeStore } = createRoot((disposeStore) => ({
      disposeStore,
      store: createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads,
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      }),
    }));

    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.setAllThreadsRequired(true);
      const onSelect = vi.fn();
      const { input } = await mountSwitcher({
        currentThreadId: "a",
        onSelect,
        get items() {
          const currentThreads = threads();
          return {
            sections: buildSidebarSections(currentThreads, [], DEFAULT_SIDEBAR_STATE),
            threadFolders: {},
            catalog: buildNewThreadCatalog([], [], currentThreads),
            terminals: [],
            hasRightSidebarContent: false,
            hasGit: false,
            currentThreadId: "a",
            harnessSubagentsFor: store.forThread,
          };
        },
        get hydratedSubagents() {
          return store.switcherHydratedSubagents();
        },
      });

      const threadIds = () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="option"][data-thread-row]')].map(
          (el) => el.id.split("-thread:")[1],
        );
      expect(threadIds()).toEqual(["b", "c", "d", "e", "f", "g"]);

      input.focus();
      for (let i = 0; i < 5; i++) {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
        );
        flushSync();
      }
      const activeBefore = input.getAttribute("aria-activedescendant");
      expect(activeBefore).toContain("thread:g");

      setThreads((prev) =>
        prev.map((item) =>
          item.id === "h" ? { ...item, updatedAt: "2026-12-14T20:00:00.000Z" } : item,
        ),
      );
      flushSync();
      expect(threadIds()).toEqual(["b", "c", "d", "e", "f", "g"]);
      expect(input.getAttribute("aria-activedescendant")).toBe(activeBefore);

      resolveBatch(new Map([["b", [subagent("s-b", "Unrelated B audit", "completed")]]]));
      await vi.waitFor(() => {
        expect(store.forThread("b").map((s) => s.id)).toEqual(["s-b"]);
      });
      flushSync();

      expect(threadIds()).toEqual(["b", "c", "d", "e", "f", "g"]);
      expect(input.getAttribute("aria-activedescendant")).toBe(activeBefore);

      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: "thread:g" }), true);
    } finally {
      disposeStore();
    }
  });

  it("incorporates matching delayed subagents without reranking pinned search rows or shifting the active target", async () => {
    let resolveBatch!: (value: ReadonlyMap<string, HarnessSubagentInfo[]> | null) => void;
    const subagent = (
      id: string,
      title: string,
      status: HarnessSubagentInfo["status"],
    ): HarnessSubagentInfo => ({
      id,
      harnessId: "claude",
      model: null,
      title,
      subtitle: null,
      status,
      cwd: null,
      createdAt: "2026-12-14T06:00:00.000Z",
    });
    const [threads, setThreads] = createSignal([
      makeThread("a", { title: "Primary work", updatedAt: "2026-12-14T18:00:00.000Z" }),
      makeThread("t1", { title: "Audit Alpha", updatedAt: "2026-12-14T17:00:00.000Z" }),
      makeThread("t2", { title: "Audit Beta", updatedAt: "2026-12-14T16:00:00.000Z" }),
      makeThread("t3", { title: "Other work", updatedAt: "2026-12-14T15:00:00.000Z" }),
      makeThread("t4", { title: "Backend work", updatedAt: "2026-12-14T14:00:00.000Z" }),
    ]);
    const client = fakeRoutedClient({
      listHarnessSubagents: async () => [],
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    });
    const primaryClient = {
      listHarnessSubagents: async () => [],
      listRunningHarnessSubagents: async () => new Map(),
      listHarnessSubagentsBatch: () =>
        new Promise<ReadonlyMap<string, HarnessSubagentInfo[]> | null>((resolve) => {
          resolveBatch = resolve;
        }),
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    };

    const { store, disposeStore } = createRoot((disposeStore) => ({
      disposeStore,
      store: createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads,
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      }),
    }));

    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.setAllThreadsRequired(true);
      const onSelect = vi.fn();
      const { input, type } = await mountSwitcher({
        currentThreadId: "a",
        onSelect,
        get items() {
          const currentThreads = threads();
          return {
            sections: buildSidebarSections(currentThreads, [], DEFAULT_SIDEBAR_STATE),
            threadFolders: {},
            catalog: buildNewThreadCatalog([], [], currentThreads),
            terminals: [],
            hasRightSidebarContent: false,
            hasGit: false,
            currentThreadId: "a",
            harnessSubagentsFor: store.forThread,
          };
        },
        get hydratedSubagents() {
          return store.switcherHydratedSubagents();
        },
      });

      type("audit");
      flushSync();
      const listId = document.querySelector<HTMLElement>('[role="listbox"]')?.id ?? "";
      const optionKeys = () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].map((el) =>
          el.id.slice(listId.length + 1),
        );
      expect(optionKeys()).toEqual(["thread:t1", "thread:t2"]);

      input.focus();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
      flushSync();
      const activeBefore = input.getAttribute("aria-activedescendant");
      expect(activeBefore).toContain("thread:t2");

      setThreads((prev) =>
        prev.map((item) =>
          item.id === "t3"
            ? { ...item, title: "Audit", updatedAt: "2026-12-14T20:00:00.000Z" }
            : item.id === "t2"
              ? { ...item, updatedAt: "2026-12-14T19:00:00.000Z" }
              : item,
        ),
      );
      flushSync();
      expect(optionKeys()).toEqual(["thread:t1", "thread:t2"]);

      resolveBatch(
        new Map([
          ["t1", [subagent("s-audit", "Audit", "completed")]],
          ["t4", [subagent("s-skip", "Docs", "completed")]],
        ]),
      );
      await vi.waitFor(() => {
        expect(optionKeys()).toEqual(["thread:t1", "thread:t2", "harness:t1:s-audit"]);
      });
      expect(input.getAttribute("aria-activedescendant")).toBe(activeBefore);

      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: "thread:t2" }), true);
    } finally {
      disposeStore();
    }
  });

  it("preserves the implicit active row when a delayed current-tree subagent creates the in-thread group on empty query", async () => {
    let resolveActive!: (value: HarnessSubagentInfo[]) => void;
    const subagent = (
      id: string,
      title: string,
      status: HarnessSubagentInfo["status"],
    ): HarnessSubagentInfo => ({
      id,
      harnessId: "claude",
      model: null,
      title,
      subtitle: null,
      status,
      cwd: null,
      createdAt: "2026-12-14T06:00:00.000Z",
    });
    const [threads, setThreads] = createSignal([
      makeThread("a", { title: "Thread A", updatedAt: "2026-12-14T18:00:00.000Z" }),
      makeThread("b", { title: "Thread B", updatedAt: "2026-12-14T17:00:00.000Z" }),
      makeThread("c", { title: "Thread C", updatedAt: "2026-12-14T16:00:00.000Z" }),
      makeThread("d", { title: "Thread D", updatedAt: "2026-12-14T15:00:00.000Z" }),
      makeThread("e", { title: "Thread E", updatedAt: "2026-12-14T14:00:00.000Z" }),
      makeThread("f", { title: "Thread F", updatedAt: "2026-12-14T13:00:00.000Z" }),
      makeThread("g", { title: "Thread G", updatedAt: "2026-12-14T12:00:00.000Z" }),
      makeThread("h", { title: "Thread H", updatedAt: "2026-12-14T11:00:00.000Z" }),
    ]);
    const listActive = () =>
      new Promise<HarnessSubagentInfo[]>((resolve) => {
        resolveActive = resolve;
      });
    const client = fakeRoutedClient({
      listHarnessSubagents: listActive,
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    });
    const primaryClient = {
      listHarnessSubagents: listActive,
      listRunningHarnessSubagents: async () => new Map(),
      listHarnessSubagentsBatch: async () => new Map(),
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    };

    const { store, disposeStore } = createRoot((disposeStore) => ({
      disposeStore,
      store: createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads,
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      }),
    }));

    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.setAllThreadsRequired(true);
      const onSelect = vi.fn();
      const { input } = await mountSwitcher({
        currentThreadId: "a",
        onSelect,
        get items() {
          const currentThreads = threads();
          return {
            sections: buildSidebarSections(currentThreads, [], DEFAULT_SIDEBAR_STATE),
            threadFolders: {},
            catalog: buildNewThreadCatalog([], [], currentThreads),
            terminals: [],
            hasRightSidebarContent: false,
            hasGit: false,
            currentThreadId: "a",
            harnessSubagentsFor: store.forThread,
          };
        },
        get hydratedSubagents() {
          return store.switcherHydratedSubagents();
        },
      });

      const threadIds = () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="option"][data-thread-row]')].map(
          (el) => el.id.split("-thread:")[1],
        );
      expect(threadIds()).toEqual(["b", "c", "d", "e", "f", "g"]);
      const activeBefore = input.getAttribute("aria-activedescendant");
      expect(activeBefore).toContain("thread:b");

      setThreads((prev) =>
        prev.map((item) =>
          item.id === "h" ? { ...item, updatedAt: "2026-12-14T20:00:00.000Z" } : item,
        ),
      );
      flushSync();

      resolveActive([subagent("s-in-a", "Current tree worker", "running")]);
      await vi.waitFor(() => {
        const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
        expect(options.some((el) => el.id.includes("harness:a:s-in-a"))).toBe(true);
      });
      flushSync();

      expect(threadIds()).toEqual(["b", "c", "d", "e", "f", "g"]);
      expect(input.getAttribute("aria-activedescendant")).toBe(activeBefore);

      input.focus();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: "thread:b" }), true);
    } finally {
      disposeStore();
    }
  });

  it("appends a delayed exact subagent match even when 50 weaker matches already fill the pinned list and keeps Enter on the selected row", async () => {
    const frames = stubFrames();
    let resolveBatch!: (value: ReadonlyMap<string, HarnessSubagentInfo[]> | null) => void;
    const subagent = (
      id: string,
      title: string,
      status: HarnessSubagentInfo["status"],
    ): HarnessSubagentInfo => ({
      id,
      harnessId: "claude",
      model: null,
      title,
      subtitle: null,
      status,
      cwd: null,
      createdAt: "2026-12-14T06:00:00.000Z",
    });
    const threads = [
      makeThread("a", { title: "Primary work", updatedAt: "2026-12-14T20:00:00.000Z" }),
      ...Array.from({ length: 50 }, (_, index) =>
        makeThread(`t${index}`, {
          title: `Audit ${index}`,
          updatedAt: `2026-12-14T19:${String(59 - index).padStart(2, "0")}:00.000Z`,
        }),
      ),
    ];
    const client = fakeRoutedClient({
      listHarnessSubagents: async () => [],
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    });
    const primaryClient = {
      listHarnessSubagents: async () => [],
      listRunningHarnessSubagents: async () => new Map(),
      listHarnessSubagentsBatch: () =>
        new Promise<ReadonlyMap<string, HarnessSubagentInfo[]> | null>((resolve) => {
          resolveBatch = resolve;
        }),
      subscribeHarnessSubagents: () => ({ ready: Promise.resolve(), release: vi.fn() }),
    };

    const { store, disposeStore } = createRoot((disposeStore) => ({
      disposeStore,
      store: createHarnessSubagentStore({
        client: () => client,
        primaryClient: () => primaryClient,
        clientEpoch: () => 1,
        connState: () => "connected",
        threads: () => threads,
        activeThreadId: () => "a",
        reconnect: vi.fn(),
      }),
    }));

    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.setAllThreadsRequired(true);
      const onSelect = vi.fn();
      const sections = buildSidebarSections(threads, [], DEFAULT_SIDEBAR_STATE);
      const catalog = buildNewThreadCatalog([], [], threads);
      const { input, type } = await mountSwitcher({
        currentThreadId: "a",
        onSelect,
        get items() {
          return {
            sections,
            threadFolders: {},
            catalog,
            terminals: [],
            hasRightSidebarContent: false,
            hasGit: false,
            currentThreadId: "a",
            harnessSubagentsFor: store.forThread,
          };
        },
        get hydratedSubagents() {
          return store.switcherHydratedSubagents();
        },
      });

      type("audit");
      flushSync();
      for (let i = 0; i < 6; i++) frames.flush();
      const listId = document.querySelector<HTMLElement>('[role="listbox"]')?.id ?? "";
      const optionKeys = () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].map((el) =>
          el.id.slice(listId.length + 1),
        );
      const expectedPinned = Array.from({ length: 50 }, (_, index) => `thread:t${index}`);
      expect(optionKeys()).toEqual(expectedPinned);

      input.focus();
      for (let i = 0; i < 3; i++) {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
        );
        flushSync();
      }
      const activeBefore = input.getAttribute("aria-activedescendant");
      expect(activeBefore).toContain("thread:t3");

      resolveBatch(
        new Map([
          [
            "t0",
            [
              subagent("s-exact", "Audit", "completed"),
              subagent("s-weak", "Summary notes", "completed"),
            ],
          ],
        ]),
      );
      await vi.waitFor(() => {
        expect(optionKeys()).toEqual([...expectedPinned, "harness:t0:s-exact"]);
      });
      expect(input.getAttribute("aria-activedescendant")).toBe(activeBefore);

      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: "thread:t3" }), true);
    } finally {
      disposeStore();
    }
  });
});
