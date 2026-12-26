import { createRoot, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { must } from "../../test/assert";
import { makeThread } from "../../test/builders";
import { i18n, setLocale } from "../../lib/i18n/runtime";
import { bindOverlay } from "../../lib/interaction/overlay";
import { buildNewThreadCatalog } from "../../lib/locations/locationCatalog";
import { buildQuickSwitcherItems, type QuickSwitcherItem } from "../../lib/shell/quickSwitcher";
import { buildSidebarSections } from "../../lib/sidebar/sidebar";
import { QuickSwitcher } from "./QuickSwitcher";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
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

describe("QuickSwitcher keys", () => {
  it("moves the active result with wrapping arrows while focus stays in the search field", () => {
    Element.prototype.scrollIntoView = vi.fn();
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={[thread("a", "one", null), thread("b", "two", null), thread("c", "three", null)]}
          currentThreadId={null}
          history={{
            client: null,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );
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
    expect(active()).toBe(rows[2]);
    press("ArrowDown");
    expect(active()).toBe(rows[0]);
    press("ArrowDown");
    expect(active()).toBe(rows[1]);
    expect(document.activeElement).toBe(input);
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("updates only the leaving and entering rows when moving active selection", () => {
    Element.prototype.scrollIntoView = vi.fn();
    const statusReads = new Map<string, number>();
    const trackedThread = (id: string, title: string): QuickSwitcherItem => {
      const item = thread(id, id, null, title);
      Object.defineProperty(item, "status", {
        enumerable: true,
        get() {
          statusReads.set(id, (statusReads.get(id) ?? 0) + 1);
          return "idle";
        },
      });
      return item;
    };
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={[
            trackedThread("a", "Alpha"),
            trackedThread("b", "Beta"),
            trackedThread("c", "Charlie"),
            trackedThread("d", "Delta"),
            trackedThread("e", "Echo"),
          ]}
          currentThreadId={null}
          history={{
            client: null,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    statusReads.clear();

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect([...statusReads.keys()].sort()).toEqual(["a", "b"]);

    statusReads.clear();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect([...statusReads.keys()].sort()).toEqual(["b", "c"]);
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("opens with motion=none and unmounts immediately on close", () => {
    vi.useFakeTimers();
    Element.prototype.scrollIntoView = vi.fn();
    const [open, setOpen] = createSignal(true);
    const sourceItems = [thread("a", "one", null, "Alpha"), thread("b", "two", null, "Beta")];
    dispose = render(
      () => (
        <QuickSwitcher
          open={open()}
          isMobile={false}
          items={open() ? sourceItems : []}
          currentThreadId={null}
          history={{
            client: null,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => setOpen(false)}
          onSelect={() => {}}
        />
      ),
      document.body,
    );
    expect(document.querySelector('[role="dialog"]')?.getAttribute("data-motion")).toBe("none");
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
    setOpen(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
});

describe("QuickSwitcher search", () => {
  const mount = (isMobile = false) => {
    Element.prototype.scrollIntoView = vi.fn();
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={isMobile}
          items={[thread("a", "one", null)]}
          currentThreadId={null}
          history={{
            client: null,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    };
    return { input, type };
  };

  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("points an empty Active search at Find in thread, but not on a phone", () => {
    const { type } = mount();
    type("hello");
    const empty = [...document.querySelectorAll('[role="status"]')].find((el) =>
      el.textContent?.includes("No matches for “hello”"),
    );
    expect(empty?.textContent).toMatch(/Press (⌘F|Ctrl\+F) in a thread to search its messages\./);
    dispose?.();
    dispose = null;
    document.body.replaceChildren();

    const phone = mount(true);
    phone.type("hello");
    expect(document.body.textContent).toContain("No matches for “hello”");
    expect(document.body.textContent).not.toContain("search its messages");
  });

  it("shows quiet empty lines on Archived without the Find in thread hint, scoped to the host it reads", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const client = {
      fetchAgentHistory: async () => ({
        entries: [],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      listArchivedWorkspaces: async () => ({ workspaces: [], hasMore: false }),
      fetchRecentProviderSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={[thread("a", "one", null)]}
          currentThreadId={null}
          history={{
            client: client as never,
            hostLabel: "Mac Studio",
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );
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
    expect(shown()).toContain("Archived on Mac Studio");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.value = "nothing";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.runOnlyPendingTimersAsync();
    expect(shown()).toContain("No matches for “nothing”");
    expect(shown()).not.toContain("search its messages");

    tabNamed("Sessions").click();
    await vi.waitFor(() => expect(shown()).toContain("No recent sessions"));
    expect(shown()).toContain("Sessions on Mac Studio");
  });

  it("clears the query and focuses the field when the tab changes", () => {
    const { input, type } = mount();
    type("history");
    (document.activeElement as HTMLElement | null)?.blur();
    const archived = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (tab) => tab.textContent === "Archived",
    )!;
    archived.click();
    expect(input.value).toBe("");
    expect(input.placeholder).toBe("Search archived threads and worktrees…");
    expect(document.activeElement).toBe(input);
  });

  it("locks navigation while resuming, keeps busy state through close, and prunes the resumed item from cache", async () => {
    Element.prototype.scrollIntoView = vi.fn();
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
    const fetchAgentHistory = vi
      .fn()
      .mockResolvedValueOnce({
        entries: [makeEntry("t1", "First archived"), makeEntry("t2", "Second archived")],
        pageInfo: { hasMore: false, nextCursor: null },
      })
      .mockReturnValue(new Promise(() => {}));
    const listArchivedWorkspaces = vi.fn(async () => ({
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
      fetchAgentHistory,
      listArchivedWorkspaces,
      fetchRecentProviderSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    const [open, setOpen] = createSignal(true);
    const onClose = vi.fn(() => setOpen(false));
    dispose = render(
      () => (
        <QuickSwitcher
          open={open()}
          isMobile={false}
          items={[thread("a", "one", null)]}
          currentThreadId={null}
          history={{
            client: client as never,
            onResume,
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread,
            onOpenWorktree: () => {},
          }}
          onClose={onClose}
          onSelect={() => {}}
        />
      ),
      document.body,
    );

    const tabNamed = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (tab) => tab.textContent === name,
      )!;
    tabNamed("Archived").click();
    const options = () => [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="listbox"][aria-label="Archived results"] [role="group"][aria-label="Archived threads"] [role="option"]',
      ),
    ];
    await vi.waitFor(() => expect(options()).toHaveLength(2));

    must(options()[0], "first archived option").click();
    expect(options()[0]?.getAttribute("aria-busy")).toBe("true");
    expect(options()[1]?.getAttribute("aria-disabled")).toBe("true");

    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(input.disabled).toBe(true);
    expect(tabNamed("Active").disabled).toBe(true);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    tabNamed("Active").click();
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
    expect(onClose).toHaveBeenCalledWith(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    vi.useRealTimers();

    setOpen(true);
    tabNamed("Archived").click();
    await vi.waitFor(() =>
      expect(options().map((el) => el.textContent)).toEqual([
        expect.stringContaining("Second archived"),
      ]),
    );
    expect(document.body.textContent).not.toContain("First archived");
  });

  it("unlocks navigation and shows an inline error when resume fails", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    let rejectResume!: (err: Error) => void;
    const onResume = vi.fn(
      () =>
        new Promise<string>((_, reject) => {
          rejectResume = reject;
        }),
    );
    const client = {
      fetchAgentHistory: async () => ({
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
      listArchivedWorkspaces: async () => ({ workspaces: [], hasMore: false }),
      fetchRecentProviderSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={[thread("a", "one", null)]}
          currentThreadId={null}
          history={{
            client: client as never,
            onResume,
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );

    const tabNamed = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (tab) => tab.textContent === name,
      )!;
    tabNamed("Archived").click();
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

    dispose?.();
    dispose = null;
    document.body.replaceChildren();
    stubMatchMedia((query) => query === "(pointer: coarse)");
    let rejectMobileResume!: (err: Error) => void;
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile
          items={[thread("a", "one", null)]}
          currentThreadId={null}
          history={{
            client: client as never,
            onResume: () =>
              new Promise<string>((_, reject) => {
                rejectMobileResume = reject;
              }),
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );
    tabNamed("Archived").click();
    await vi.waitFor(() => expect(option()).not.toBeNull());
    const mobileInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    mobileInput.focus();
    mobileInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(mobileInput.disabled).toBe(true);
    rejectMobileResume(new Error("Mobile resume failed"));
    await vi.waitFor(() => expect(option()!.textContent).toContain("Mobile resume failed"));
    expect(mobileInput.disabled).toBe(false);
    expect(document.activeElement).toBe(mobileInput);
  });

  it("resets scrollTop to 0 before DOM mutation when filtering across Active and Archived tabs", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const client = {
      fetchAgentHistory: async () => ({
        entries: [],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      listArchivedWorkspaces: async () => ({ workspaces: [], hasMore: false }),
      fetchRecentProviderSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={[
            thread("a", "one", null, "Alpha"),
            thread("b", "two", null, "Beta"),
            thread("c", "three", null, "Gamma"),
            thread("d", "four", null, "Delta"),
          ]}
          currentThreadId={null}
          history={{
            client: client as never,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );

    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    const listbox = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Results"]')!;
    const scrollEl = listbox.parentElement!.parentElement as HTMLDivElement;
    const optionCount = () => listbox.querySelectorAll('[role="option"]').length;
    const hasClearButton = () =>
      document.querySelector('button[aria-label="Clear search"]') !== null;
    const activeText = () =>
      document.getElementById(input.getAttribute("aria-activedescendant") ?? "")?.textContent;
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    };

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
    writes.length = 0;

    type("gamma");
    expect(scrollEl.scrollTop).toBe(0);
    expect(optionCount()).toBe(1);
    expect(activeText()).toContain("Gamma");
    expect(writes).toEqual([{ value: 0, optionsAtWrite: 4, clearShownAtWrite: false }]);

    type("");
    expect(optionCount()).toBe(4);
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    scrollPos = 90;
    writes.length = 0;

    type("delta");
    expect(scrollEl.scrollTop).toBe(0);
    expect(optionCount()).toBe(1);
    expect(activeText()).toContain("Delta");
    expect(writes).toEqual([{ value: 0, optionsAtWrite: 4, clearShownAtWrite: false }]);

    const archivedTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (t) => t.textContent === "Archived",
    )!;
    archivedTab.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("No archived threads"));

    scrollPos = 140;
    writes.length = 0;

    type("old");
    expect(scrollEl.scrollTop).toBe(0);
    expect(hasClearButton()).toBe(true);
    expect(writes).toEqual([{ value: 0, optionsAtWrite: 4, clearShownAtWrite: false }]);
  });

  it("syncs aria-expanded and single-listbox aria-controls across tabs, pairs tabpanels, and guards modifiers and zero-match arrows", async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const client = {
      fetchAgentHistory: async () => ({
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
      listArchivedWorkspaces: async () => ({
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
      fetchRecentProviderSessions: async () => ({ entries: [], providerErrors: [] }),
    };
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={[thread("a", "one", null, "Alpha"), thread("b", "two", null, "Beta")]}
          currentThreadId={null}
          history={{
            client: client as never,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );

    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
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
    expect(input.getAttribute("aria-activedescendant")).not.toBe(firstDesc);

    input.value = "zzzz-no-match";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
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

    tabNamed("Sessions").click();
    await vi.waitFor(() => expect(input.getAttribute("aria-expanded")).toBe("false"));
    expect(input.getAttribute("aria-controls")).toBeNull();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("steps long lists with PageDown/PageUp and peeks threads on Alt+Enter while forwarding the original opener", () => {
    Element.prototype.scrollIntoView = vi.fn();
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
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={threads}
          currentThreadId="t1"
          history={{
            client: null,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={onClose}
          onSelect={onSelect}
          onPeekThread={onPeekThread}
        />
      ),
      document.body,
    );
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.value = "Match thread";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));

    const active = () => input.getAttribute("aria-activedescendant");
    expect(active()).toMatch(/thread:t1$/);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }),
    );
    expect(active()).toMatch(/thread:t9$/);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }),
    );
    expect(active()).toMatch(/thread:t12$/);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "PageUp", bubbles: true, cancelable: true }),
    );
    expect(active()).toMatch(/thread:t4$/);

    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onPeekThread).toHaveBeenCalledWith("t4", true, opener);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    opener.remove();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("forwards the popover opener to Peek when Quick Switcher opens from inside a popover menu", () => {
    Element.prototype.scrollIntoView = vi.fn();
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
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={[thread("t1", "Current", null), thread("t2", "Other", null)]}
          currentThreadId="t1"
          history={{
            client: null,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={onClose}
          onSelect={() => {}}
          onPeekThread={onPeekThread}
        />
      ),
      document.body,
    );

    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(onPeekThread).toHaveBeenCalledWith("t2", true, trigger);
    expect(onClose).toHaveBeenCalledTimes(1);
    releasePopover();
    trigger.remove();
    menu.remove();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("keeps the contextual thread group mounted when its display label changes", () => {
    const [rootTitle, setRootTitle] = createSignal("Auth overhaul");
    const items = () => [
      { ...thread("root", null, null, rootTitle()), rootThreadId: "root" },
      {
        ...thread("child", null, null, "Fix auth"),
        rootThreadId: "root",
        parentTitle: rootTitle(),
      },
    ];
    dispose = render(
      () => (
        <QuickSwitcher
          open
          isMobile={false}
          items={items()}
          currentThreadId="root"
          history={{
            client: null,
            onResume: async () => "",
            onRestore: async () => null,
            onImport: async () => "",
            onOpenThread: () => {},
            onOpenWorktree: () => {},
          }}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ),
      document.body,
    );
    const groupBefore = document.querySelector<HTMLElement>('[role="group"]');
    expect(groupBefore?.getAttribute("aria-label")).toBe("In Auth overhaul");

    setRootTitle("Auth cleanup");
    const groupAfter = document.querySelector<HTMLElement>('[role="group"]');
    expect(groupAfter).toBe(groupBefore);
    expect(groupAfter?.getAttribute("aria-label")).toBe("In Auth cleanup");
  });

  it("updates labels reactively across locale switches without remounting groups or losing active selection", async () => {
    Element.prototype.scrollIntoView = vi.fn();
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
      dispose = render(
        () => (
          <QuickSwitcher
            open
            isMobile={false}
            items={reactiveItems()}
            currentThreadId={null}
            history={{
              client: null,
              onResume: async () => "",
              onRestore: async () => null,
              onImport: async () => "",
              onOpenThread: () => {},
              onOpenWorktree: () => {},
            }}
            onClose={() => {}}
            onSelect={() => {}}
          />
        ),
        document.body,
      );

      const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      input.focus();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );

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
      const cronRows = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(cronRows.length).toBeGreaterThan(0);
      expect(cronRows[0]?.id).toContain("action:openSchedules");
    } finally {
      await setLocale("en");
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("pins row order and membership while open across live thread status/recency updates and nextAttention, updating metadata in place", () => {
    Element.prototype.scrollIntoView = vi.fn();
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
    try {
      dispose = render(
        () => (
          <QuickSwitcher
            open={open()}
            isMobile={false}
            items={items()}
            currentThreadId={null}
            history={{
              client: null,
              onResume: async () => "",
              onRestore: async () => null,
              onImport: async () => "",
              onOpenThread: () => {},
              onOpenWorktree: () => {},
            }}
            onClose={() => setOpen(false)}
            onSelect={onSelect}
          />
        ),
        document.body,
      );

      const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      input.focus();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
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
      expect(threadRows().map((el) => el.id.split("-thread:")[1])).toEqual(["t7"]);

      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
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
      expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: "thread:t3" }), false);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("recomputes phone disambiguation when a live title rename creates a collision while open", () => {
    Element.prototype.scrollIntoView = vi.fn();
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
    try {
      dispose = render(
        () => (
          <QuickSwitcher
            open
            isMobile
            items={items()}
            currentThreadId={null}
            history={{
              client: null,
              onResume: async () => "",
              onRestore: async () => null,
              onImport: async () => "",
              onOpenThread: () => {},
              onOpenWorktree: () => {},
            }}
            onClose={() => {}}
            onSelect={() => {}}
          />
        ),
        document.body,
      );

      const rowTexts = () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="option"][data-thread-row]')].map(
          (el) => el.textContent ?? "",
        );
      expect(rowTexts()[0]).not.toContain(", feat-auth");
      expect(rowTexts()[1]).not.toContain(", feat-billing");

      setSecondTitle("Review");
      expect(rowTexts()[0]).toContain(", feat-auth");
      expect(rowTexts()[1]).toContain(", feat-billing");
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });
});
