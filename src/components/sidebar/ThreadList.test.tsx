import type { RenAgent, RenWorkspace } from "@ren/client";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { must } from "../../test/assert";
import { buildSidebarSections, indexSidebarNodes } from "../../lib/sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import type { CollapsedSections } from "../../lib/sidebar/sidebarStore";
import { FakeAnimatable } from "../../test/waapi";
import { NameDialogHost } from "../shell/NameDialog";
import type { ThreadActionHandlers } from "../thread/ThreadActions";
import { ThreadList } from "./ThreadList";
import { stubMatchMedia } from "../../test/domStubs";

const makeThread = (id: string, title: string): RenAgent =>
  ({
    id,
    title,
    provider: "claude",
    status: "idle",
    workspaceId: "w1",
    createdAt: "2026-12-14T04:00:00.000Z",
    updatedAt: "2026-12-14T04:00:00.000Z",
    labels: {},
    pendingPermissions: [],
  }) as unknown as RenAgent;
const workspace = { id: "w1", name: "login-fix", projectDisplayName: "acme-app" } as RenWorkspace;
const noopActions: ThreadActionHandlers = {
  rename: async () => {},
  togglePin: () => {},
  setUnread: () => {},
  moveToFolder: () => {},
  createFolder: () => {},
  dismissFailed: () => {},
  isConnected: () => true,
  powerState: () => ({ pending: null, error: null }),
  runPower: async () => true,
  clearPowerError: () => {},
  registerPowerMenu: () => () => {},
};

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const listEl = () => host.firstElementChild as HTMLElement;
const press = (key: string) =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );

function mountList(
  o: {
    initialState?: SidebarState;
    threads?: RenAgent[];
    creatingThreadIds?: ReadonlySet<string>;
    pendingThreadIds?: ReadonlySet<string>;
    selectedId?: string | null;
    findInThreadId?: string | null;
    draftActive?: boolean;
    onNewThreadIn?: (fid: string) => void;
    onRenameFolder?: (fid: string, name: string) => void;
    onDeleteFolder?: (fid: string) => void;
    onReorderFolder?: (fid: string, toIndex: number) => void;
    onCreateFolder?: (name: string) => void;
    onTogglePin?: (threadId: string) => void;
    onMoveToFolder?: (threadId: string, folderId: string | null) => void;
    onDismissFailed?: (threadId: string) => void;
    onPinThread?: (threadId: string) => void;
    onSelect?: (threadId: string) => void;
    onPeek?: (threadId: string) => void;
    onFindInThread?: () => void;
    runPower?: ThreadActionHandlers["runPower"];
    keyHostLabelFor?: (id: string) => string | null;
    onRegisterFlip?: (run: (<T>(fn: () => T) => T) | null) => void;
  } = {},
) {
  const [state, setState] = createSignal<SidebarState>(o.initialState ?? DEFAULT_SIDEBAR_STATE);
  const [selectedId, setSelectedId] = createSignal<string | null>(o.selectedId ?? null);
  const [draftActive, setDraftActive] = createSignal(o.draftActive ?? false);
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});
  const [collapsedSections, setCollapsedSections] = createSignal<CollapsedSections>({});
  const [creatingThreadIds, setCreatingThreadIds] = createSignal<ReadonlySet<string> | undefined>(
    o.creatingThreadIds,
  );
  const [pendingThreadIds, setPendingThreadIds] = createSignal<ReadonlySet<string> | undefined>(
    o.pendingThreadIds,
  );
  const [threads, setThreads] = createSignal<RenAgent[]>(
    o.threads ?? [makeThread("t1", "Inbox task")],
  );
  const sections = () => buildSidebarSections(threads(), [workspace], state());
  const nodeById = () => indexSidebarNodes(sections());
  const threadActions: ThreadActionHandlers = {
    ...noopActions,
    togglePin: o.onTogglePin ?? noopActions.togglePin,
    createFolder: o.onCreateFolder ?? noopActions.createFolder,
    moveToFolder: o.onMoveToFolder ?? noopActions.moveToFolder,
    dismissFailed: o.onDismissFailed ?? noopActions.dismissFailed,
    runPower: o.runPower ?? noopActions.runPower,
  };
  dispose = render(
    () => (
      <>
        <ThreadList
          sections={sections()}
          nodeById={nodeById()}
          creatingThreadIds={creatingThreadIds()}
          pendingThreadIds={pendingThreadIds()}
          selectedId={selectedId()}
          connState="connected"
          initialLoaded
          error={null}
          onRetry={() => {}}
          sidebarState={state()}
          collapsedFolders={collapsed()}
          collapsedSections={collapsedSections()}
          onToggleSectionCollapsed={(section) =>
            setCollapsedSections((p) => ({ ...p, [section]: !p[section] }))
          }
          visible
          draftActive={draftActive()}
          onSortChange={() => {}}
          onSelect={o.onSelect ?? (() => {})}
          onPeek={o.onPeek}
          onPinThread={o.onPinThread}
          onRenameFolder={o.onRenameFolder ?? (() => {})}
          onReorderFolder={o.onReorderFolder}
          onDeleteFolder={o.onDeleteFolder ?? (() => {})}
          onToggleFolderCollapsed={(fid) => setCollapsed((p) => ({ ...p, [fid]: !p[fid] }))}
          onNewThreadIn={o.onNewThreadIn}
          keyHostLabelFor={o.keyHostLabelFor}
          onRegisterFlip={o.onRegisterFlip}
          findInThreadId={o.findInThreadId}
          onFindInThread={o.onFindInThread}
          threadActions={threadActions}
        />
        <NameDialogHost sheet={false} />
      </>
    ),
    host,
  );
  return {
    setState,
    setThreads,
    setSelectedId,
    setDraftActive,
    setCollapsed,
    setCollapsedSections,
    setCreatingThreadIds,
    setPendingThreadIds,
  };
}

describe("ThreadList contract", () => {
  it.each([false, true])(
    "keeps focus by a removed row, including its open menu (%s)",
    async (menu) => {
      const threads = [makeThread("a", "A"), makeThread("b", "B"), makeThread("c", "C")];
      const { setThreads } = mountList({ threads });
      const [first, middle, last] = [
        ...host.querySelectorAll<HTMLElement>("[data-thread-row] > button:first-of-type"),
      ];
      middle!.focus();
      if (menu) {
        middle!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        await vi.waitUntil(() => document.activeElement?.getAttribute("role") === "menuitem");
      }
      setThreads(threads.filter((thread) => thread.id !== "b"));
      await vi.waitFor(() => expect(document.activeElement).toBe(last));
      expect(first!.isConnected).toBe(true);
    },
  );

  it.each(["folder", "section"])(
    "cancels an active FLIP when a %s collapses mid-flight",
    (target) => {
      const prev = Element.prototype.animate;
      const targets = new Map<Element, FakeAnimatable>();
      const targetFor = (el: Element) => {
        let t = targets.get(el);
        if (!t) {
          t = new FakeAnimatable();
          targets.set(el, t);
        }
        return t;
      };
      Element.prototype.animate = function (this: Element, kf, opts) {
        return targetFor(this).animate(
          kf as Keyframe[],
          (opts ?? {}) as KeyframeAnimationOptions,
        ) as unknown as Animation;
      };
      onTestFinished(() => {
        Element.prototype.animate = prev;
      });
      let flip!: <T>(fn: () => T) => T;
      const { setState, setCollapsed, setCollapsedSections } = mountList({
        initialState: {
          ...DEFAULT_SIDEBAR_STATE,
          pinnedIds: ["p1"],
          folders: [{ id: "f1", name: "Work" }],
          agentFolders: { ft1: "f1" },
        },
        threads: [
          makeThread("p1", "Pinned"),
          makeThread("ft1", "Folder"),
          makeThread("t2", "Second"),
        ],
        onRegisterFlip: (fn) => {
          if (fn) flip = fn;
        },
      });
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
        this: Element,
      ) {
        const idx = [...listEl().querySelectorAll("[data-flip-key]")].indexOf(this);
        return idx >= 0 ? new DOMRect(8, idx * 36, 224, 32) : new DOMRect(0, 0, 240, 600);
      });
      flip(() => setState((p) => ({ ...p, pinnedIds: ["p1", "t2"] })));
      flushSync();
      const moved = listEl().querySelector<HTMLElement>('[data-flip-key="thread:t2"]')!;
      expect(targetFor(moved).running.size).toBe(1);
      if (target === "folder") setCollapsed({ f1: true });
      else setCollapsedSections({ folders: true });
      flushSync();
      expect(targetFor(moved).last()!.cancelled).toBe(true);
    },
  );

  it("toggles each section from its header and keeps header actions separate", async () => {
    const pressFocused = () =>
      document.activeElement!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    mountList({
      initialState: {
        ...DEFAULT_SIDEBAR_STATE,
        pinnedIds: ["p1"],
        folders: [{ id: "f1", name: "Work" }],
        agentFolders: { ft1: "f1" },
      },
      threads: [
        makeThread("p1", "Pinned task"),
        makeThread("ft1", "Folder task"),
        makeThread("t1", "Inbox task"),
      ],
    });
    const toggle = (name: string) =>
      [...listEl().querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find(
        (el) => el.textContent === name,
      )!;
    const rowsShown = () =>
      [...listEl().querySelectorAll("[data-thread-row], [data-folder-id]")].map(
        (el) => el.getAttribute("data-flip-key") ?? el.getAttribute("data-folder-id"),
      );
    const folders = toggle("Folders");
    folders.focus();
    pressFocused();
    flushSync();
    expect([rowsShown(), folders.getAttribute("aria-expanded"), document.activeElement]).toEqual([
      ["thread:p1", "thread:t1"],
      "false",
      folders,
    ]);
    toggle("Inbox").focus();
    pressFocused();
    flushSync();
    toggle("Pinned").click();
    flushSync();
    expect(rowsShown()).toEqual([]);

    listEl().querySelector<HTMLButtonElement>('button[aria-label^="Sort"]')!.click();
    flushSync();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    listEl().querySelector<HTMLButtonElement>('button[aria-label="New folder"]')!.click();
    flushSync();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="New folder"]')!;
    [...dialog.querySelectorAll("button")].find((el) => el.textContent === "Cancel")!.click();
    await vi.waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(
      ["Pinned", "Folders", "Inbox"].map((name) => toggle(name).getAttribute("aria-expanded")),
    ).toEqual(["false", "false", "false"]);

    folders.click();
    flushSync();
    expect(rowsShown()).toEqual(["f1", "thread:ft1"]);
  });

  it("focuses keyboard-opened menus, supports arrows/typeahead/Escape, and routes folder create and rename through NameDialog", async () => {
    const onNewThreadIn = vi.fn();
    const onCreateFolder = vi.fn();
    const onRenameFolder = vi.fn();
    mountList({
      initialState: {
        ...DEFAULT_SIDEBAR_STATE,
        pinnedIds: ["p1"],
        folders: [{ id: "f1", name: "Work" }],
        agentFolders: { ft1: "f1" },
      },
      threads: [
        makeThread("p1", "Pinned"),
        makeThread("ft1", "Folder task"),
        makeThread("t1", "Inbox task"),
      ],
      onNewThreadIn,
      onCreateFolder,
      onRenameFolder,
    });
    const trigger = listEl().querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Inbox task"]',
    )!;
    trigger.focus();
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    await new Promise((r) => requestAnimationFrame(r));
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="Thread actions"]')!;
    expect(menu.contains(document.activeElement)).toBe(true);
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    must(items[0], "first menu item").focus();
    press("ArrowUp");
    flushSync();
    expect(document.activeElement).toBe(items.at(-1));
    press("Home");
    flushSync();
    expect(document.activeElement).toBe(items[0]);
    press("Escape");
    flushSync();

    listEl().querySelector<HTMLButtonElement>('button[aria-label="New thread in Work"]')!.click();
    flushSync();
    expect(onNewThreadIn).toHaveBeenLastCalledWith("f1");

    listEl().querySelector<HTMLButtonElement>('button[aria-label="New folder"]')!.click();
    flushSync();
    expect(listEl().querySelector("input")).toBeNull();
    const createDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="New folder"]',
    )!;
    const createInput = createDialog.querySelector<HTMLInputElement>(
      'input[aria-label="New folder name"]',
    )!;
    createInput.value = "Clients";
    createInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    createDialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="New folder"]')).toBeNull(),
    );
    expect(onCreateFolder).toHaveBeenCalledExactlyOnceWith("Clients");

    listEl()
      .querySelector<HTMLButtonElement>('button[aria-label="Folder actions for Work"]')!
      .click();
    flushSync();
    const renameBtn = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    ].find((el) => el.textContent?.includes("Rename folder"))!;
    renameBtn.click();
    flushSync();
    expect(listEl().querySelector("input")).toBeNull();
    const renameDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Rename folder"]',
    )!;
    const renameInput = renameDialog.querySelector<HTMLInputElement>(
      'input[aria-label="Folder name"]',
    )!;
    expect(renameInput.value).toBe("Work");
    renameInput.value = "Team";
    renameInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    renameDialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="Rename folder"]')).toBeNull(),
    );
    expect(onRenameFolder).toHaveBeenCalledExactlyOnceWith("f1", "Team");
  });

  it("never renders a synthetic draft row and clears active thread highlight while draftActive", () => {
    const { setDraftActive } = mountList({
      initialState: {
        ...DEFAULT_SIDEBAR_STATE,
        folders: [
          { id: "f1", name: "Work" },
          { id: "f2", name: "Empty" },
        ],
        agentFolders: { ft1: "f1" },
      },
      threads: [makeThread("ft1", "Folder task")],
      selectedId: "ft1",
      draftActive: false,
    });
    const keys = (root: ParentNode) =>
      [...root.querySelectorAll("[data-thread-row]")].map((el) => el.getAttribute("data-flip-key"));
    expect(keys(listEl())).toEqual(["thread:ft1"]);
    expect(
      listEl().querySelector('[data-thread-row-active="true"]')?.getAttribute("data-flip-key"),
    ).toBe("thread:ft1");
    expect(listEl().querySelector('[data-flip-key="section:inbox"]')).toBeNull();

    setDraftActive(true);
    flushSync();
    expect(keys(listEl())).toEqual(["thread:ft1"]);
    expect(listEl().querySelector('[data-thread-row-active="true"]')).toBeNull();
    expect(listEl().querySelector('[data-flip-key="section:inbox"]')).toBeNull();
    expect(listEl().querySelector('[data-folder-id="f2"]')?.textContent).toContain("No threads");
  });

  it("renders host tags only on remote threads in multi-host mode", () => {
    mountList({
      threads: [makeThread("local-1", "Local"), makeThread("srv_gpu:remote-1", "Remote")],
    });
    expect(listEl().querySelectorAll("[data-host-tag]")).toHaveLength(0);
    dispose?.();
    mountList({
      threads: [makeThread("local-1", "Local"), makeThread("srv_gpu:remote-1", "Remote")],
      keyHostLabelFor: (id) => (id.startsWith("srv_gpu:") ? "GPU Box" : null),
    });
    expect(listEl().querySelector('[data-flip-key="thread:local-1"] [data-host-tag]')).toBeNull();
    expect(
      listEl().querySelector('[data-flip-key="thread:srv_gpu:remote-1"] [data-host-tag]')
        ?.textContent,
    ).toBe("GPU Box");
  });

  it("restores focus to the moved New folder button after creating the first folder", async () => {
    const offsetDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? this.parentElement : null;
      },
    });
    try {
      const { setState: updateState } = mountList({
        initialState: DEFAULT_SIDEBAR_STATE,
        threads: [makeThread("t1", "Inbox task")],
        onCreateFolder: (name) =>
          updateState((prev) => ({ ...prev, folders: [...prev.folders, { id: "f_new", name }] })),
      });
      const initialBtn = listEl().querySelector<HTMLButtonElement>(
        'button[aria-label="New folder"]',
      )!;
      initialBtn.focus();
      initialBtn.click();
      flushSync();
      const dialog = document.querySelector<HTMLElement>(
        '[role="dialog"][aria-label="New folder"]',
      )!;
      const input = dialog.querySelector<HTMLInputElement>('input[aria-label="New folder name"]')!;
      input.value = "First";
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      flushSync();
      dialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
      await vi.waitFor(() =>
        expect(document.querySelector('[role="dialog"][aria-label="New folder"]')).toBeNull(),
      );
      const movedBtn = listEl().querySelector<HTMLButtonElement>(
        'button[aria-label="New folder"]',
      )!;
      expect(movedBtn).not.toBe(initialBtn);
      await vi.waitFor(() => expect(document.activeElement).toBe(movedBtn));
    } finally {
      if (offsetDesc) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetDesc);
    }
  });

  it("drags threads to folders, empty Pinned, and Inbox, reorders folders, and suppresses ghost clicks", () => {
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(performance.now());
      return 1;
    });
    const onMoveToFolder = vi.fn();
    const onPinThread = vi.fn();
    const onReorderFolder = vi.fn();
    const onSelect = vi.fn();
    const onPeek = vi.fn();
    const { setState, setThreads, setCreatingThreadIds, setPendingThreadIds } = mountList({
      initialState: {
        ...DEFAULT_SIDEBAR_STATE,
        folders: [
          { id: "f1", name: "Alpha" },
          { id: "f2", name: "Beta" },
        ],
        agentFolders: { ft1: "f1" },
      },
      threads: [
        makeThread("ft1", "Folder task"),
        makeThread("t1", "Inbox task"),
        makeThread("c1", "Creating task"),
      ],
      creatingThreadIds: new Set(["c1"]),
      pendingThreadIds: new Set(["c1"]),
      onMoveToFolder,
      onPinThread,
      onReorderFolder,
      onSelect,
      onPeek,
    });

    const rectMap = new Map<Element, DOMRect>();
    const setRect = (el: Element | null, x: number, y: number, w: number, h: number) => {
      if (el) rectMap.set(el, new DOMRect(x, y, w, h));
    };
    const syncRects = () => {
      setRect(listEl(), 0, 0, 260, 500);
      setRect(listEl().querySelector('[data-folder-id="f1"]'), 8, 60, 244, 68);
      setRect(listEl().querySelector('[data-folder-id="f2"]'), 8, 130, 244, 32);
      setRect(listEl().querySelector('[data-drag-key="folder:f1"]'), 8, 60, 244, 32);
      setRect(listEl().querySelector('[data-drag-key="folder:f2"]'), 8, 130, 244, 32);
      setRect(listEl().querySelector('[data-section="inbox"]'), 8, 180, 244, 140);
      setRect(listEl().querySelector('[data-section="pinned"]'), 8, 0, 244, 50);
      setRect(listEl().querySelector('[data-drag-key="thread:ft1"]'), 8, 94, 244, 32);
      setRect(listEl().querySelector('[data-drag-key="thread:t1"]'), 8, 244, 244, 32);
      setRect(
        listEl().querySelector('[data-section="pinned"] [data-drag-key="thread:t1"]'),
        8,
        14,
        244,
        32,
      );
      setRect(listEl().querySelector('[data-drag-key="thread:c1"]'), 8, 278, 244, 32);
      setRect(document.querySelector('[data-floating-pin="true"]'), 8, 4, 244, 34);
    };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      syncRects();
      return rectMap.get(this) ?? new DOMRect(0, 0, 0, 0);
    });

    const fire = (
      target: EventTarget,
      type: string,
      clientX: number,
      clientY: number,
      extra: PointerEventInit = {},
    ) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          clientX,
          clientY,
          ...extra,
        }),
      );

    const t1Row = listEl().querySelector<HTMLElement>('[data-drag-key="thread:t1"]')!;
    const dropOnSource = (row: Element, y: number, bucket: string) => {
      fire(row, "pointerdown", 100, y);
      flushSync();
      fire(window, "pointermove", 112, y);
      flushSync();
      expect(row.closest("[data-drop-zone]")?.getAttribute("data-drop-zone")).toBe(bucket);
      expect(row.closest("[data-drop-zone]")?.getAttribute("data-drop-active")).toBe("true");
      fire(window, "pointerup", 112, y);
      flushSync();
      expect(document.querySelector("[data-drag-ghost]")).toBeNull();
      expect(onMoveToFolder).not.toHaveBeenCalled();
      expect(onPinThread).not.toHaveBeenCalled();
    };
    dropOnSource(t1Row, 260, "inbox");
    dropOnSource(listEl().querySelector('[data-drag-key="thread:ft1"]')!, 110, "folder");
    fire(t1Row, "pointerdown", 100, 260);
    flushSync();
    fire(window, "pointermove", 100, 146);
    flushSync();
    expect(document.querySelector('[data-drag-ghost="true"]')).not.toBeNull();
    expect(t1Row.getAttribute("data-drag-source")).toBe("dragging");
    const lead = document.querySelector("[data-drag-lead]")!;
    const glyph = lead.querySelector("[data-state-glyph]")!;
    setThreads((threads) =>
      threads.map((t) => (t.id === "t1" ? { ...t, title: "Updated", status: "running" } : t)),
    );
    flushSync();
    expect(lead.isConnected).toBe(true);
    expect(lead.textContent).toContain("Updated");
    expect(glyph.isConnected).toBe(true);
    const dot = glyph.querySelector("[data-live-dot]")!;
    setThreads((threads) => [...threads]);
    flushSync();
    expect(dot.isConnected).toBe(true);
    expect(listEl().querySelector('[data-folder-id="f2"]')?.getAttribute("data-drop-active")).toBe(
      "true",
    );
    fire(window, "pointerup", 100, 146);
    flushSync();
    expect(onMoveToFolder).toHaveBeenCalledWith("t1", "f2");
    expect(document.querySelector('[data-drag-ghost="true"]')).toBeNull();

    t1Row.querySelector("button")!.click();
    expect(onSelect).not.toHaveBeenCalled();

    fire(t1Row, "pointerdown", 100, 260);
    flushSync();
    fire(window, "pointermove", 100, 20);
    flushSync();
    expect(
      document.querySelector('[data-floating-pin="true"]')?.getAttribute("data-drop-active"),
    ).toBe("true");
    fire(window, "pointerup", 100, 20);
    flushSync();
    expect(onPinThread).toHaveBeenCalledWith("t1");

    const f1Header = listEl().querySelector<HTMLElement>('[data-drag-key="folder:f1"]')!;
    fire(f1Header, "pointerdown", 100, 76);
    flushSync();
    fire(window, "pointermove", 100, 158);
    flushSync();
    expect(listEl().querySelector('[data-folder-drop-line="true"]')).not.toBeNull();
    fire(window, "pointerup", 100, 158);
    flushSync();
    expect(onReorderFolder).toHaveBeenCalledWith("f1", 1);

    const c1Row = listEl().querySelector<HTMLElement>('[data-drag-key="thread:c1"]')!;
    fire(c1Row, "pointerdown", 100, 294);
    flushSync();
    fire(window, "pointermove", 100, 146);
    flushSync();
    expect(document.querySelector('[data-drag-ghost="true"]')).not.toBeNull();
    expect(c1Row.getAttribute("data-drag-source")).toBe("dragging");
    fire(window, "pointerup", 100, 146);
    flushSync();
    expect(onMoveToFolder).toHaveBeenCalledWith("c1", "f2");

    fire(c1Row, "pointerdown", 100, 294);
    flushSync();
    fire(window, "pointermove", 100, 20);
    flushSync();
    expect(
      document.querySelector('[data-floating-pin="true"]')?.getAttribute("data-drop-active"),
    ).toBe("true");
    fire(window, "pointerup", 100, 20);
    flushSync();
    expect(onPinThread).toHaveBeenCalledWith("c1");

    onMoveToFolder.mockClear();
    fire(c1Row, "pointerdown", 100, 294);
    flushSync();
    fire(window, "pointermove", 100, 146);
    flushSync();
    expect(document.querySelector('[data-drag-ghost="true"]')).not.toBeNull();

    setCreatingThreadIds(new Set<string>());
    setPendingThreadIds(new Set<string>());

    flushSync();
    expect(document.querySelector('[data-drag-ghost="true"]')).not.toBeNull();
    fire(window, "pointerup", 100, 146);
    flushSync();
    expect(onMoveToFolder).toHaveBeenCalledExactlyOnceWith("c1", "f2");

    setCreatingThreadIds(new Set(["c1"]));
    setPendingThreadIds(new Set(["c1"]));
    flushSync();
    onSelect.mockClear();
    onPeek.mockClear();
    fire(c1Row, "pointerdown", 100, 294, { altKey: true });
    flushSync();
    c1Row
      .querySelector("button")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    expect(onPeek).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("c1", true);

    t1Row
      .querySelector("button")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    flushSync();
    expect(onPeek).toHaveBeenCalledWith("t1", true, t1Row.querySelector("button"));

    onMoveToFolder.mockClear();
    onPinThread.mockClear();
    setState((s) => ({ ...s, pinnedIds: ["t1"] }));
    flushSync();
    dropOnSource(listEl().querySelector('[data-drag-key="thread:t1"]')!, 30, "pinned");

    fire(f1Header, "pointerdown", 100, 76);
    flushSync();
    fire(window, "pointermove", 100, 158);
    flushSync();
    expect(document.querySelector('[data-drag-ghost="true"]')).not.toBeNull();
    setState((s) => ({ ...s, folders: s.folders.filter((f) => f.id !== "f1") }));
    flushSync();
    expect(document.querySelector('[data-drag-ghost="true"]')).toBeNull();
    expect(listEl().dataset.gestureLock).toBeUndefined();
  });

  it("does not re-evaluate non-dragged rows or untouched folders while moving across drop targets", () => {
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(performance.now());
      return 1;
    });
    const statusReads = new Map<string, number>();
    const folderCollapsedReads = new Map<string, number>();
    const initialState: SidebarState = {
      ...DEFAULT_SIDEBAR_STATE,
      folders: [
        { id: "f1", name: "Alpha" },
        { id: "f2", name: "Beta" },
        { id: "f3", name: "Gamma" },
      ],
      agentFolders: { ft1: "f1" },
    };
    const threads = [
      makeThread("ft1", "Folder task"),
      makeThread("t1", "Inbox one"),
      makeThread("t2", "Inbox two"),
      makeThread("t3", "Inbox three"),
    ];
    const built = buildSidebarSections(threads, [workspace], initialState);
    for (const node of [
      ...built.pinned,
      ...built.folders.flatMap((g) => g.nodes),
      ...built.inbox,
    ]) {
      const id = node.thread.id;
      const value = node.effectiveStatus;
      Object.defineProperty(node, "effectiveStatus", {
        enumerable: true,
        get() {
          statusReads.set(id, (statusReads.get(id) ?? 0) + 1);
          return value;
        },
      });
    }
    const collapsedFolders = new Proxy<Record<string, boolean>>(
      {},
      {
        get(_target, prop: string) {
          folderCollapsedReads.set(prop, (folderCollapsedReads.get(prop) ?? 0) + 1);
          return false;
        },
      },
    );
    const nodeById = new Map(
      [...built.pinned, ...built.folders.flatMap((g) => g.nodes), ...built.inbox].map((n) => [
        n.thread.id,
        n,
      ]),
    );
    dispose = render(
      () => (
        <ThreadList
          sections={built}
          nodeById={nodeById}
          selectedId={null}
          connState="connected"
          initialLoaded
          error={null}
          onRetry={() => {}}
          sidebarState={initialState}
          collapsedFolders={collapsedFolders}
          collapsedSections={{}}
          onToggleSectionCollapsed={() => {}}
          visible
          onSortChange={() => {}}
          onSelect={() => {}}
          onRenameFolder={() => {}}
          onDeleteFolder={() => {}}
          onToggleFolderCollapsed={() => {}}
          threadActions={noopActions}
        />
      ),
      host,
    );

    const rectMap = new Map<Element, DOMRect>();
    const setRect = (el: Element | null, x: number, y: number, w: number, h: number) => {
      if (el) rectMap.set(el, new DOMRect(x, y, w, h));
    };
    const syncRects = () => {
      setRect(listEl(), 0, 0, 260, 540);
      setRect(listEl().querySelector('[data-folder-id="f1"]'), 8, 60, 244, 68);
      setRect(listEl().querySelector('[data-folder-id="f2"]'), 8, 130, 244, 32);
      setRect(listEl().querySelector('[data-folder-id="f3"]'), 8, 164, 244, 32);
      setRect(listEl().querySelector('[data-drag-key="folder:f1"]'), 8, 60, 244, 32);
      setRect(listEl().querySelector('[data-drag-key="folder:f2"]'), 8, 130, 244, 32);
      setRect(listEl().querySelector('[data-drag-key="folder:f3"]'), 8, 164, 244, 32);
      setRect(listEl().querySelector('[data-section="inbox"]'), 8, 210, 244, 160);
      setRect(listEl().querySelector('[data-drag-key="thread:t1"]'), 8, 240, 244, 32);
      setRect(listEl().querySelector('[data-drag-key="thread:t2"]'), 8, 274, 244, 32);
      setRect(listEl().querySelector('[data-drag-key="thread:t3"]'), 8, 308, 244, 32);
    };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      syncRects();
      return rectMap.get(this) ?? new DOMRect(0, 0, 0, 0);
    });

    const fire = (target: EventTarget, type: string, clientX: number, clientY: number) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          clientX,
          clientY,
        }),
      );

    const t1Row = listEl().querySelector<HTMLElement>('[data-drag-key="thread:t1"]')!;
    statusReads.clear();
    folderCollapsedReads.clear();

    fire(t1Row, "pointerdown", 100, 256);
    flushSync();
    fire(window, "pointermove", 100, 146);
    flushSync();
    expect(t1Row.getAttribute("data-drag-source")).toBe("dragging");
    expect(listEl().querySelector('[data-folder-id="f2"]')?.getAttribute("data-drop-active")).toBe(
      "true",
    );
    expect(statusReads.get("t2")).toBeUndefined();
    expect(statusReads.get("t3")).toBeUndefined();
    expect(statusReads.get("ft1")).toBeUndefined();
    expect(folderCollapsedReads.get("f3")).toBeUndefined();

    statusReads.clear();
    folderCollapsedReads.clear();
    fire(window, "pointermove", 100, 76);
    flushSync();
    expect(listEl().querySelector('[data-folder-id="f1"]')?.getAttribute("data-drop-active")).toBe(
      "true",
    );
    expect(
      listEl().querySelector('[data-folder-id="f2"]')?.getAttribute("data-drop-active"),
    ).toBeNull();
    fire(window, "pointermove", 100, 146);
    flushSync();
    expect([...statusReads.keys()]).toEqual([]);
    expect(folderCollapsedReads.get("f3")).toBeUndefined();

    fire(window, "pointerup", 100, 146);
    flushSync();
    expect(statusReads.get("t2")).toBeUndefined();
    expect(statusReads.get("t3")).toBeUndefined();
    expect(statusReads.get("ft1")).toBeUndefined();
    expect(folderCollapsedReads.get("f3")).toBeUndefined();
  });

  it("snaps selection only on leaving and entering rows across thread and draft switches", () => {
    let queued: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      queued.push(cb);
      return queued.length;
    });
    const flushFrame = () => {
      const batchCbs = queued;
      queued = [];
      for (const cb of batchCbs) cb(performance.now());
    };
    const threads = Array.from({ length: 10 }, (_, i) => makeThread(`t${i}`, `Thread ${i}`));
    const { setSelectedId, setDraftActive } = mountList({
      threads,
      selectedId: "t0",
      draftActive: false,
    });
    const snappedKeys = () =>
      [...listEl().querySelectorAll<HTMLElement>("[data-selection-snap]")].map((el) =>
        el.getAttribute("data-drag-key"),
      );

    rafSpy.mockClear();
    queued = [];
    setSelectedId("t4");
    flushSync();
    expect(snappedKeys()).toEqual(["thread:t0", "thread:t4"]);
    expect(rafSpy).toHaveBeenCalledTimes(2);
    flushFrame();
    expect(snappedKeys()).toEqual(["thread:t0", "thread:t4"]);
    expect(rafSpy).toHaveBeenCalledTimes(4);
    flushFrame();
    expect(snappedKeys()).toEqual([]);
    expect(rafSpy).toHaveBeenCalledTimes(4);

    rafSpy.mockClear();
    queued = [];
    setDraftActive(true);
    flushSync();
    expect(snappedKeys()).toEqual(["thread:t4"]);
    flushFrame();
    flushFrame();
    expect(snappedKeys()).toEqual([]);
    expect(rafSpy).toHaveBeenCalledTimes(2);

    rafSpy.mockClear();
    queued = [];

    setDraftActive(false);
    setSelectedId("t2");

    flushSync();
    expect(snappedKeys()).toEqual(["thread:t2"]);
    flushFrame();
    flushFrame();
    expect(snappedKeys()).toEqual([]);
    expect(rafSpy).toHaveBeenCalledTimes(2);
  });

  it("opens sidebar thread, folder, and sort menus with instantOpen from both right-click and buttons and closes on selection", () => {
    vi.useFakeTimers();
    try {
      const onTogglePin = vi.fn((tid: string) => {
        setState((prev) => ({ ...prev, pinnedIds: [...prev.pinnedIds, tid] }));
      });
      const deleted: string[] = [];
      const { setState } = mountList({
        initialState: {
          ...DEFAULT_SIDEBAR_STATE,
          folders: [{ id: "f1", name: "Work" }],
        },
        threads: [makeThread("t1", "Inbox task")],
        onTogglePin,
        onDeleteFolder: (fid) => {
          deleted.push(fid);
          setState((prev) => ({
            ...prev,
            folders: prev.folders.filter((f) => f.id !== fid),
          }));
        },
      });

      const actionsBtn = listEl().querySelector<HTMLButtonElement>(
        'button[aria-label="Actions for Inbox task"]',
      )!;
      actionsBtn.click();
      flushSync();
      const btnPop = document.querySelector<HTMLElement>('[data-sidebar-menu="true"]')!;
      expect(btnPop.hasAttribute("data-instant-open")).toBe(true);
      expect(document.getElementById(actionsBtn.getAttribute("aria-controls")!)).toBe(btnPop);
      actionsBtn.click();
      flushSync();
      expect(actionsBtn.hasAttribute("aria-controls")).toBe(false);
      vi.advanceTimersByTime(250);
      flushSync();

      const threadRow = listEl().querySelector<HTMLElement>('[data-drag-key="thread:t1"]')!;
      threadRow.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 20,
        }),
      );
      flushSync();
      const threadPop = document.querySelector<HTMLElement>('[data-sidebar-menu="true"]')!;
      expect(threadPop.hasAttribute("data-instant-open")).toBe(true);

      const pinBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (el) => el.textContent?.includes("Pin"),
      )!;
      pinBtn.click();
      flushSync();
      expect(onTogglePin).toHaveBeenCalledExactlyOnceWith("t1");
      expect(threadPop.dataset.state).toBe("closed");

      vi.advanceTimersByTime(250);
      flushSync();
      const folderRow = listEl().querySelector<HTMLElement>('[data-drag-key="folder:f1"]')!;
      folderRow.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 60,
        }),
      );
      flushSync();
      const folderPop = document.querySelector<HTMLElement>('[data-sidebar-menu="true"]')!;
      expect(folderPop.hasAttribute("data-instant-open")).toBe(true);
      const folderAction = folderRow.querySelector('[aria-haspopup="menu"]')!;
      expect(document.getElementById(folderAction.getAttribute("aria-controls")!)).toBe(folderPop);

      const delBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (el) => el.textContent?.includes("Delete folder"),
      )!;
      delBtn.click();
      flushSync();
      expect(delBtn.textContent).toContain("Confirm delete (keeps threads)");
      delBtn.click();
      flushSync();
      expect(deleted).toEqual(["f1"]);
      expect(folderPop.dataset.state).toBe("closed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reorders folders from the folder menu with bounds, live announcements, keyboard contextmenu, and focus handoff on deletion", async () => {
    const scrollIntoView = vi.fn();
    const prevScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    try {
      const reordered: [string, number][] = [];
      const { setState, setThreads } = mountList({
        initialState: {
          ...DEFAULT_SIDEBAR_STATE,
          folders: [
            { id: "f1", name: "Alpha" },
            { id: "f2", name: "Beta" },
          ],
        },
        threads: [makeThread("t1", "First thread"), makeThread("t2", "Second thread")],
        onReorderFolder: (folderId, toIndex) => {
          reordered.push([folderId, toIndex]);
          setState((prev) => {
            const folders = [...prev.folders];
            const from = folders.findIndex((f) => f.id === folderId);
            const [moved] = folders.splice(from, 1);
            if (moved) folders.splice(toIndex, 0, moved);
            return { ...prev, folders };
          });
        },
        onDeleteFolder: (fid) => {
          setState((prev) => ({
            ...prev,
            folders: prev.folders.filter((f) => f.id !== fid),
          }));
        },
        runPower: async (tid, action) => {
          if (action === "archive") {
            setThreads((prev) => prev.filter((t) => t.id !== tid));
            return true;
          }
          return false;
        },
      });

      const firstFolderBtn = listEl().querySelector<HTMLButtonElement>(
        'button[aria-label="Folder actions for Alpha"]',
      )!;
      firstFolderBtn.focus();
      firstFolderBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      flushSync();
      const moveUp = () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
          (el) => el.textContent?.trim() === "Move up",
        )!;
      const moveDown = () =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
          (el) => el.textContent?.trim() === "Move down",
        )!;
      expect(moveUp().disabled).toBe(true);
      expect(moveDown().disabled).toBe(false);

      moveDown().click();
      flushSync();
      expect(reordered).toEqual([["f1", 1]]);
      expect(document.querySelector("[data-live-announce]")?.textContent).toBe(
        "Alpha moved to position 2 of 2",
      );
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

      const movedTrigger = listEl().querySelector<HTMLButtonElement>(
        'button[aria-label="Folder actions for Alpha"]',
      )!;
      movedTrigger.focus();
      movedTrigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      flushSync();
      expect(moveUp().disabled).toBe(false);
      expect(moveDown().disabled).toBe(true);
      const delBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (el) => el.textContent?.includes("Delete folder"),
      )!;
      delBtn.focus();
      delBtn.click();
      flushSync();
      delBtn.click();
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      expect(document.activeElement).not.toBe(document.body);
      expect(listEl().contains(document.activeElement)).toBe(true);

      const t1Button = listEl().querySelector<HTMLButtonElement>(
        '[data-drag-key="thread:t1"] > button:first-of-type',
      )!;
      t1Button.focus();
      t1Button.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 0,
          clientY: 0,
        }),
      );
      flushSync();
      const kbdPop = document.querySelector<HTMLElement>('[data-sidebar-menu="true"]')!;
      expect(kbdPop.getAttribute("data-motion")).toBe("none");
      const archiveItem = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ].find((el) => el.textContent?.includes("Archive"))!;
      archiveItem.focus();
      archiveItem.click();
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      const t2Button = listEl().querySelector<HTMLButtonElement>(
        '[data-drag-key="thread:t2"] > button:first-of-type',
      )!;
      expect(document.activeElement).toBe(t2Button);
    } finally {
      Element.prototype.scrollIntoView = prevScrollIntoView;
    }
  });

  it("keeps focus on a sort option reached before initial focus runs", async () => {
    mountList({ threads: [makeThread("t1", "Alpha")] });
    const sort = listEl().querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    sort.focus();
    sort.click();
    flushSync();
    const option = document.querySelector<HTMLElement>(
      '[data-sort-menu] [role="option"][aria-selected="false"]',
    )!;
    option.focus();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(option);
    option.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(sort);
  });

  it("gates SortPicker initial focus on byKeyboard, guards scroll-close focus, and wires disclosure aria-controls", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    mountList({
      initialState: {
        ...DEFAULT_SIDEBAR_STATE,
        folders: [{ id: "f1", name: "Work" }],
      },
      threads: [makeThread("t1", "Alpha")],
    });

    const folderBtn = listEl().querySelector<HTMLButtonElement>(
      '[data-folder-id="f1"] > [data-disclosure] > button:first-of-type',
    )!;
    const controlsId = folderBtn.getAttribute("aria-controls")!;
    expect(controlsId).toBeTruthy();
    expect(document.getElementById(controlsId)).not.toBeNull();
    folderBtn.click();
    flushSync();
    expect(folderBtn.getAttribute("aria-controls")).toBeNull();

    const sortBtn = listEl().querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    outside.focus();
    sortBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.querySelector("[data-sort-menu]")).not.toBeNull();
    expect(document.activeElement).toBe(outside);

    listEl().dispatchEvent(new Event("scroll", { bubbles: true }));
    flushSync();
    expect(document.querySelector('[data-sort-menu][data-state="open"]')).toBeNull();
    expect(document.activeElement).toBe(outside);

    sortBtn.focus();
    sortBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const selectedOption = document.querySelector<HTMLElement>(
      '[data-sort-menu] [role="option"][aria-selected="true"]',
    )!;
    expect(document.activeElement).toBe(selectedOption);
    expect(document.getElementById(sortBtn.getAttribute("aria-controls")!)).toBe(
      selectedOption.closest('[role="listbox"]'),
    );

    listEl().dispatchEvent(new Event("scroll", { bubbles: true }));
    flushSync();
    expect(document.querySelector('[data-sort-menu][data-state="open"]')).toBeNull();
    expect(document.activeElement).toBe(sortBtn);
    outside.remove();
  });

  it("Option-clicks the owning root to peek while a descendant subagent is selected", () => {
    const onSelect = vi.fn();
    const onPeek = vi.fn();
    const root = makeThread("root", "Parent task");
    const child = {
      ...makeThread("child", "Child task"),
      labels: { "ren.parent-agent-id": "root" },
    } as unknown as RenAgent;
    mountList({
      threads: [root, child],
      selectedId: "child",
      onSelect,
      onPeek,
    });
    const rootBtn = listEl().querySelector<HTMLButtonElement>(
      '[data-drag-key="thread:root"] > button:first-of-type',
    )!;
    expect(rootBtn.getAttribute("aria-current")).toBe("page");
    rootBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true, detail: 1 }));
    flushSync();
    expect(onPeek).toHaveBeenCalledWith("root", false, rootBtn);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("returns focus to the row action trigger when peeking from a menu", () => {
    const onPeek = vi.fn();
    mountList({ onPeek });
    const trigger = listEl().querySelector<HTMLButtonElement>("[data-drag-ignore][aria-haspopup]")!;
    trigger.click();
    flushSync();
    const peek = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.includes("Peek"),
    )!;
    peek.click();
    flushSync();
    expect(onPeek).toHaveBeenCalledExactlyOnceWith("t1", true, trigger);
  });

  it("shows the archive shortcut hint only on the active thread's sidebar menu", async () => {
    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mac OS X" });
    mountList({
      threads: [makeThread("t1", "Current task"), makeThread("t2", "Other task")],
      selectedId: "t1",
      findInThreadId: "t1",
    });

    const openMenuFor = async (title: string) => {
      listEl()
        .querySelector<HTMLButtonElement>(`button[aria-label="Actions for ${title}"]`)!
        .click();
      await new Promise((r) => requestAnimationFrame(r));
      const archiveBtn = document.querySelector<HTMLButtonElement>('[data-arm="archive"]')!;
      return [...archiveBtn.querySelectorAll("kbd")].map((el) => el.textContent);
    };

    expect(await openMenuFor("Other task")).toEqual([]);
    expect(await openMenuFor("Current task")).toEqual(["⇧", "⌘", "E"]);
  });

  it("opens starting-safe row menus via button and right-click, and keeps Archive on failed pending threads", async () => {
    const onTogglePin = vi.fn();
    const onMoveToFolder = vi.fn();
    const onDismissFailed = vi.fn();
    const onPeek = vi.fn();
    const onFindInThread = vi.fn();
    mountList({
      initialState: {
        ...DEFAULT_SIDEBAR_STATE,
        folders: [{ id: "f1", name: "Work" }],
      },
      threads: [
        { ...makeThread("s1", "Starting task"), status: "initializing" },
        { ...makeThread("e1", "Failed task"), status: "error" },
      ],
      creatingThreadIds: new Set(["s1"]),
      pendingThreadIds: new Set(["s1", "e1"]),
      selectedId: "s1",
      findInThreadId: "s1",
      onTogglePin,
      onMoveToFolder,
      onDismissFailed,
      onPeek,
      onFindInThread,
    });

    const startingBtn = listEl().querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Starting task"]',
    )!;
    expect(startingBtn).not.toBeNull();
    startingBtn.click();
    await new Promise((r) => requestAnimationFrame(r));
    const menuLabels = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map((el) =>
        el.textContent?.trim(),
      );
    expect(menuLabels()).toEqual(["Pin", "Move toInbox"]);
    expect(document.querySelectorAll('[role="menu"] [role="separator"]')).toHaveLength(0);

    startingBtn.click();
    flushSync();
    const startingRow = listEl().querySelector<HTMLElement>('[data-drag-key="thread:s1"]')!;
    startingRow.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 24, clientY: 24 }),
    );
    await new Promise((r) => requestAnimationFrame(r));
    expect(menuLabels()).toEqual(["Pin", "Move toInbox"]);
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((el) => el.textContent?.includes("Pin"))!
      .click();
    flushSync();
    expect(onTogglePin).toHaveBeenCalledExactlyOnceWith("s1");

    const failedBtn = listEl().querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Failed task"]',
    )!;
    failedBtn.click();
    await new Promise((r) => requestAnimationFrame(r));
    expect(menuLabels()).toEqual(["Pin", "Mark as unread", "Move toInbox", "Discard draft"]);
    expect(document.querySelectorAll('[role="menu"] [role="separator"]')).toHaveLength(1);
    document.querySelector<HTMLButtonElement>('[data-arm="archive"]')!.click();
    flushSync();
    expect(onDismissFailed).toHaveBeenCalledExactlyOnceWith("e1");
  });

  it("toggles menu-open state on only the targeted thread, folder, or sort trigger", () => {
    mountList({
      initialState: {
        ...DEFAULT_SIDEBAR_STATE,
        folders: [
          { id: "f1", name: "Work" },
          { id: "f2", name: "Personal" },
        ],
        agentFolders: { ft1: "f1" },
      },
      threads: [
        makeThread("ft1", "Folder task"),
        makeThread("t1", "Inbox one"),
        makeThread("t2", "Inbox two"),
      ],
    });
    const expandedLabels = () =>
      [...listEl().querySelectorAll<HTMLButtonElement>('button[aria-expanded="true"]')]
        .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim())
        .filter((label) => !["Folders", "Inbox", "Work", "Personal"].includes(label ?? ""));

    const t1Btn = listEl().querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Inbox one"]',
    )!;
    const t2Btn = listEl().querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Inbox two"]',
    )!;
    const f1Btn = listEl().querySelector<HTMLButtonElement>(
      'button[aria-label="Folder actions for Work"]',
    )!;
    const sortBtn = listEl().querySelector<HTMLButtonElement>('button[aria-label^="Sort"]')!;

    expect(expandedLabels()).toEqual([]);
    t1Btn.click();
    flushSync();
    expect(expandedLabels()).toEqual(["Actions for Inbox one"]);
    t2Btn.click();
    flushSync();
    expect(expandedLabels()).toEqual(["Actions for Inbox two"]);
    f1Btn.click();
    flushSync();
    expect(expandedLabels()).toEqual(["Folder actions for Work"]);
    sortBtn.click();
    flushSync();
    expect(expandedLabels()).toEqual([sortBtn.getAttribute("aria-label")]);
    sortBtn.click();
    flushSync();
    expect(expandedLabels()).toEqual([]);
  });
});
