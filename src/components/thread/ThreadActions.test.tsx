import { PARENT_AGENT_ID_LABEL } from "@ren/protocol/agent-labels";
import type { Thread } from "../../lib/daemon/domain";
import { flush, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import { ThreadActions, type ThreadActionHandlers, type ThreadPendingState } from "./ThreadActions";
import { makeThread } from "../../test/builders";
import { stubMatchMedia } from "../../test/domStubs";

describe("ThreadActions Move to", () => {
  const invoke = vi.fn(async (_command: string, _args: { style: string }) => null);
  const moveToFolder = vi.fn();
  let root: HTMLElement;
  let dispose = () => {};

  beforeEach(() => {
    vi.stubGlobal("__REN_SHELL__", {
      platform: "ios",
      home: "tauri://localhost",
      commands: ["haptic_tap"],
    });
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    stubMatchMedia();
    Element.prototype.animate = function () {
      return {
        finished: Promise.resolve(),
        cancel() {},
        finish() {},
        addEventListener() {},
      } as unknown as Animation;
    };
    root = document.body.appendChild(document.createElement("div"));
  });

  afterEach(() => {
    dispose();
    root.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Element.prototype, "animate");
  });

  const button = (label: string) =>
    [...root.querySelectorAll("button")].find((el) => el.textContent?.trim().startsWith(label))!;
  const checked = () =>
    [...root.querySelectorAll("[role='menuitemradio'][aria-checked='true']")].map(
      (el) => el.textContent,
    );

  const mount = (
    pinnedIds: string[],
    options: {
      status?: Thread["status"];
      pendingState?: ThreadPendingState;
      showArchiveShortcut?: boolean;
      canPeek?: boolean;
      onFindInThread?: () => void;
      connected?: boolean | (() => boolean);
      parent?: string;
      powerError?: string | null;
      onClose?: () => void;
      dismissFailed?: ReturnType<typeof vi.fn>;
    } = {},
  ) => {
    const [state, setState] = createSignal<SidebarState>({
      ...DEFAULT_SIDEBAR_STATE,
      folders: [
        { id: "f1", name: "Work" },
        { id: "f2", name: "Personal" },
      ],
      agentFolders: { t1: "f1" },
      pinnedIds,
    });
    const dismissFailed = options.dismissFailed ?? vi.fn();
    const actions = {
      moveToFolder,
      isConnected: () =>
        typeof options.connected === "function" ? options.connected() : (options.connected ?? true),
      powerState: () => (options.powerError ? { pending: null, error: options.powerError } : null),
      registerPowerMenu: () => () => {},
      clearPowerError: vi.fn(),
      runPower: vi.fn(async () => true),
      dismissFailed,
    } as unknown as ThreadActionHandlers;
    dispose = render(
      () => (
        <ThreadActions
          thread={makeThread("t1", {
            labels: options.parent ? { [PARENT_AGENT_ID_LABEL]: options.parent } : {},
            status: options.status ?? "idle",
          })}
          sidebarState={state()}
          pendingState={options.pendingState}
          showArchiveShortcut={options.showArchiveShortcut ?? false}
          canPeek={options.canPeek ?? false}
          onFindInThread={options.onFindInThread}
          actions={actions}
          onClose={options.onClose ?? (() => {})}
        />
      ),
      root,
    );
    return setState;
  };

  it("explains the full thread fork in the thread menu", () => {
    mount([]);
    expect(button("Fork").dataset.tooltipDetail).toMatch(/full thread.*draft.*directory/);
  });

  it("replaces the fork explanation with a warning when offline", () => {
    mount([], { connected: false, parent: "parent" });
    const fork = button("Fork");
    expect(fork.dataset.tooltipTone).toBe("warn");
    expect(fork.getAttribute("aria-disabled")).toBe("true");
    expect(fork.dataset.tooltipDetail).not.toMatch(/draft/);
    fork.focus();
    for (const action of ["Reload", "Detach", "Archive"]) {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
      const control = button(action);
      expect(document.activeElement).toBe(control);
      expect(control.getAttribute("aria-disabled")).toBe("true");
      expect(control.dataset.tooltip).toBe(fork.dataset.tooltipDetail);
      control.click();
      flush();
      expect(control.textContent).toContain(action);
    }
  });

  it("disarms reload when the host disconnects and keeps the reason reachable", () => {
    const [connected, setConnected] = createSignal(true);
    mount([], { status: "running", connected });
    const reload = button("Reload");
    const label = reload.textContent;
    reload.focus();
    reload.click();
    flush();
    expect(reload.textContent).not.toBe(label);
    setConnected(false);
    flush();
    expect(reload.textContent).toBe(label);
    expect(document.activeElement).toBe(reload);
    expect(reload.dataset.tooltip).toBeTruthy();
  });

  it("shows a pinned thread in Pinned, with no folder checked, until it is unpinned", () => {
    const setState = mount(["t1"]);
    expect(button("Move to").textContent).toBe("Move toPinned");
    button("Move to").click();
    flush();
    expect(checked()).toEqual([]);
    setState((prev) => ({ ...prev, pinnedIds: [] }));
    flush();
    expect(checked()).toEqual(["Work"]);
  });

  it.each([
    ["Work", "f1"],
    ["Personal", "f2"],
    ["Inbox", null],
  ])("moves a pinned thread to %s with a haptic tick", (label, folderId) => {
    mount(["t1"]);
    button("Move to").click();
    flush();
    button(label).click();
    expect(moveToFolder.mock.calls).toEqual([["t1", folderId]]);
    expect(invoke.mock.calls).toEqual([["haptic_tap", { style: "selection" }]]);
  });

  it("stays silent when an unpinned thread picks the folder it is already in", () => {
    mount([]);
    expect(button("Move to").textContent).toBe("Move toWork");
    button("Move to").click();
    flush();
    button("Work").click();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("shows platform-accurate shortcut hints only for the current thread and hides archive hint when armed, creating, or non-current", () => {
    const archive = () => root.querySelector<HTMLButtonElement>('[data-arm="archive"]')!;
    const caps = () => [...archive().querySelectorAll("kbd")].map((el) => el.textContent);

    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mac OS X" });
    mount([], { status: "idle" });
    expect(caps()).toEqual([]);
    dispose();

    mount([], { status: "idle", showArchiveShortcut: false });
    expect(caps()).toEqual([]);
    dispose();

    vi.stubGlobal("navigator", { platform: "Linux x86_64", userAgent: "Linux" });
    mount([], { status: "running", showArchiveShortcut: true });
    expect(caps()).toEqual(["Ctrl", "Shift", "E"]);
    dispose();

    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mac OS X" });
    mount([], { status: "running", showArchiveShortcut: true });
    expect(caps()).toEqual(["⇧", "⌘", "E"]);
    archive().click();
    flush();
    expect(archive().textContent).toContain("Stop and archive");
    expect(caps()).toEqual([]);

    dispose();
    mount([], { pendingState: "failed", showArchiveShortcut: true });
    expect(caps()).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("distinguishes starting vs failed pending menus without dangling separators", () => {
    const dismissFailed = vi.fn();
    const onClose = vi.fn();
    mount([], {
      status: "initializing",
      pendingState: "starting",
      canPeek: true,
      onFindInThread: vi.fn(),
      showArchiveShortcut: true,
      powerError: "Should stay hidden",
      dismissFailed,
      onClose,
    });
    const labels = () =>
      [...root.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map((el) =>
        el.textContent?.trim(),
      );
    expect(labels()).toEqual(["Pin", "Move toWork"]);
    expect(root.querySelectorAll('[role="separator"]')).toHaveLength(0);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    button("Move to").click();
    flush();
    expect(
      [...root.querySelectorAll<HTMLElement>('[role="menu"] button')].map((el) =>
        el.textContent?.trim(),
      ),
    ).toContain("New folder…");

    dispose();
    mount([], {
      status: "error",
      pendingState: "failed",
      canPeek: true,
      onFindInThread: vi.fn(),
      showArchiveShortcut: true,
      connected: false,
      powerError: "Should stay hidden",
      dismissFailed,
      onClose,
    });
    expect(labels()).toEqual(["Pin", "Mark as unread", "Move toWork", "Discard draft"]);
    expect(root.querySelectorAll('[role="separator"]')).toHaveLength(1);
    expect(root.querySelector('[role="alert"]')).toBeNull();
    const archiveBtn = root.querySelector<HTMLButtonElement>('[data-arm="archive"]')!;
    expect(archiveBtn.getAttribute("aria-disabled")).toBeNull();
    archiveBtn.click();
    expect(dismissFailed).toHaveBeenCalledExactlyOnceWith("t1");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("re-registers power menu and clears each thread's own shown error across batched switches", () => {
    const [thread, setThread] = createSignal({ id: "t1", status: "idle" } as Thread);
    const firstError = { pending: null, error: "First failed" };
    const secondError = { pending: null, error: "Second failed" };
    const [errors, setErrors] = createSignal<Record<string, { pending: null; error: string }>>({
      t1: firstError,
    });
    const events: string[] = [];
    const clearPowerError = vi.fn((id: string, shown?: { pending: null; error: string }) => {
      events.push(`clear:${id}:${shown?.error ?? "all"}`);
    });
    const actions = {
      moveToFolder,
      isConnected: () => true,
      powerState: (id: string) => errors()[id] ?? null,
      registerPowerMenu: (id: string) => {
        events.push(`register:${id}`);
        return () => events.push(`unregister:${id}`);
      },
      clearPowerError,
      runPower: vi.fn(async () => true),
      dismissFailed: vi.fn(),
    } as unknown as ThreadActionHandlers;

    dispose = render(
      () => (
        <ThreadActions
          thread={thread()}
          sidebarState={DEFAULT_SIDEBAR_STATE}
          actions={actions}
          onClose={() => {}}
        />
      ),
      root,
    );

    expect(events).toEqual(["register:t1"]);

    flush(() => {
      setErrors({ t1: firstError, t2: secondError });
      setThread({ id: "t2", status: "idle" } as Thread);
    });
    expect(events).toEqual([
      "register:t1",
      "clear:t1:First failed",
      "unregister:t1",
      "register:t2",
    ]);
    expect(clearPowerError).toHaveBeenCalledWith("t1", firstError);

    root.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click();
    expect(clearPowerError).toHaveBeenLastCalledWith("t2");
    setErrors({});
  });

  it("maintains roving tabIndex and lets ArrowDown from Back enter folders and ArrowLeft step back", async () => {
    mount([]);
    await Promise.resolve();
    const mainItems = [
      ...root.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    ];
    expect(mainItems.filter((el) => el.tabIndex === 0)).toHaveLength(1);

    button("Move to").click();
    await new Promise((r) => requestAnimationFrame(r));
    const backBtn = root.querySelector<HTMLButtonElement>(
      'button[aria-label="Back to thread menu"]',
    )!;
    expect(document.activeElement).toBe(backBtn);

    backBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement?.textContent).toContain("Work");
    const folderItems = [
      ...root.querySelectorAll<HTMLButtonElement>(
        '[role="menu"][aria-label="Move to"] [role="menuitem"], [role="menu"][aria-label="Move to"] [role="menuitemradio"]',
      ),
    ];
    expect(folderItems.filter((el) => el.tabIndex === 0)).toHaveLength(1);

    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
    );
    await new Promise((r) => requestAnimationFrame(r));
    expect(document.activeElement).toBe(button("Move to"));
  });

  it("keeps focus on pending/failed power actions via aria-disabled and mounts ErrorBanner outside role=menu", async () => {
    const [powerState, setPowerState] = createSignal<{
      pending: "fork" | null;
      error: string | null;
    } | null>(null);
    let finishFork!: (ok: boolean) => void;
    const runPower = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          setPowerState({ pending: "fork", error: null });
          finishFork = (ok) => {
            setPowerState(ok ? null : { pending: null, error: "Fork failed" });
            resolve(ok);
          };
        }),
    );
    const [connected, setConnected] = createSignal(true);
    const actions = {
      moveToFolder,
      isConnected: connected,
      powerState: () => powerState(),
      registerPowerMenu: () => () => {},
      clearPowerError: () => setPowerState(null),
      runPower,
      dismissFailed: vi.fn(),
    } as unknown as ThreadActionHandlers;

    dispose = render(
      () => (
        <ThreadActions
          thread={{ id: "t1", status: "idle" } as Thread}
          sidebarState={DEFAULT_SIDEBAR_STATE}
          actions={actions}
          onClose={() => {}}
        />
      ),
      root,
    );

    const tabbableMenuItems = () =>
      [...root.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')].filter(
        (el) => el.tabIndex === 0,
      );

    const forkBtn = button("Fork");
    forkBtn.focus();
    forkBtn.click();
    await Promise.resolve();
    expect(runPower).toHaveBeenCalledTimes(1);
    expect(forkBtn.disabled).toBe(false);
    expect(forkBtn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(forkBtn);
    expect(tabbableMenuItems()).toHaveLength(1);
    expect(forkBtn.tabIndex).toBe(-1);

    forkBtn.click();
    expect(runPower).toHaveBeenCalledTimes(1);

    finishFork(false);
    flush();
    await Promise.resolve();
    expect(forkBtn.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(forkBtn);
    expect(tabbableMenuItems()).toEqual([forkBtn]);

    setConnected(false);
    flush();
    await Promise.resolve();
    expect(tabbableMenuItems()).toHaveLength(1);
    expect(forkBtn.tabIndex).toBe(-1);

    const alert = root.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert).not.toBeNull();
    expect(alert.closest('[role="menu"]')).toBeNull();
  });

  it("pins menu structure across starting settle and detach changes, and pins FolderMenuRows order across cross-client folder sync", () => {
    const [thread, setThread] = createSignal<Thread>({
      id: "t1",
      status: "initializing",
    } as Thread);
    const [pendingState, setPendingState] = createSignal<ThreadPendingState | undefined>(
      "starting",
    );
    const [sidebarState, setSidebarState] = createSignal<SidebarState>({
      ...DEFAULT_SIDEBAR_STATE,
      folders: [
        { id: "f1", name: "Work" },
        { id: "f2", name: "Personal" },
      ],
      agentFolders: { t1: "f1" },
    });
    const runPower = vi.fn(async () => true);
    const actions = {
      moveToFolder,
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
      clearPowerError: vi.fn(),
      runPower,
      dismissFailed: vi.fn(),
    } as unknown as ThreadActionHandlers;

    dispose = render(
      () => (
        <ThreadActions
          thread={thread()}
          sidebarState={sidebarState()}
          pendingState={pendingState()}
          canPeek
          onFindInThread={() => {}}
          actions={actions}
          onClose={() => {}}
        />
      ),
      root,
    );

    const menuLabels = () =>
      [...root.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].map((el) =>
        el.textContent?.trim(),
      );

    expect(menuLabels()).toEqual(["Pin", "Move toWork"]);
    setPendingState(undefined);
    setThread({
      id: "t1",
      status: "idle",
      labels: { "ren.parent-agent-id": "parent-1" },
    } as unknown as Thread);
    flush();
    expect(menuLabels()).toEqual(["Pin", "Move toWork"]);

    button("Move to").click();
    flush();
    const folderLabels = () =>
      [...root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((el) =>
        el.textContent?.trim(),
      );
    expect(folderLabels()).toEqual(["Inbox", "Work", "Personal"]);

    setSidebarState((prev) => ({
      ...prev,
      folders: [
        { id: "f3", name: "Urgent" },
        { id: "f2", name: "Personal Renamed" },
        { id: "f1", name: "Work Renamed" },
      ],
    }));
    flush();
    expect(folderLabels()).toEqual(["Inbox", "Work Renamed", "Personal Renamed"]);

    dispose();
    const [detachThread, setDetachThread] = createSignal<Thread>({
      id: "t2",
      status: "idle",
      labels: { "ren.parent-agent-id": "parent-1" },
    } as unknown as Thread);
    dispose = render(
      () => (
        <ThreadActions
          thread={detachThread()}
          sidebarState={sidebarState()}
          actions={actions}
          onClose={() => {}}
        />
      ),
      root,
    );
    expect(menuLabels()).toContain("Detach");
    const archiveBefore = button("Archive");
    setDetachThread({ id: "t2", status: "idle", labels: {} } as unknown as Thread);
    flush();
    expect(menuLabels()).toContain("Detach");
    expect(button("Detach").getAttribute("aria-disabled")).toBe("true");
    expect(button("Archive")).toBe(archiveBefore);
    button("Detach").click();
    expect(runPower).not.toHaveBeenCalled();

    dispose();
    const [attachThread, setAttachThread] = createSignal<Thread>({
      id: "t3",
      status: "idle",
      labels: {},
    } as unknown as Thread);
    dispose = render(
      () => (
        <ThreadActions
          thread={attachThread()}
          sidebarState={sidebarState()}
          actions={actions}
          onClose={() => {}}
        />
      ),
      root,
    );
    expect(menuLabels()).not.toContain("Detach");
    setAttachThread({
      id: "t3",
      status: "idle",
      labels: { "ren.parent-agent-id": "parent-1" },
    } as unknown as Thread);
    expect(menuLabels()).not.toContain("Detach");
  });

  it("does not offer Mark as read while waiting, even with a manual unread mark, until waiting ends", () => {
    const setUnread = vi.fn();
    const [thread, setThread] = createSignal<Thread>(
      makeThread("t1", {
        status: "idle",
        waitingOn: 1,
        requiresAttention: true,
        attentionReason: "finished",
      }),
    );
    const [sidebarState, setSidebarState] = createSignal<SidebarState>(DEFAULT_SIDEBAR_STATE);
    const actions = {
      moveToFolder,
      setUnread,
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
      clearPowerError: vi.fn(),
      runPower: vi.fn(async () => true),
      dismissFailed: vi.fn(),
    } as unknown as ThreadActionHandlers;

    const mountMenu = () => {
      dispose();
      dispose = render(
        () => (
          <ThreadActions
            thread={thread()}
            sidebarState={sidebarState()}
            actions={actions}
            onClose={() => {}}
          />
        ),
        root,
      );
    };

    mountMenu();
    expect(button("Mark as read")).toBeUndefined();
    const markUnread = button("Mark as unread");
    expect(markUnread).toBeDefined();
    markUnread.click();
    expect(setUnread).toHaveBeenCalledExactlyOnceWith("t1", true);

    setSidebarState({ ...DEFAULT_SIDEBAR_STATE, unreadIds: ["t1"] });
    mountMenu();
    expect(button("Mark as read")).toBeUndefined();
    expect(button("Mark as unread")).toBeUndefined();

    setThread(
      makeThread("t1", {
        status: "idle",
        waitingOn: 0,
        requiresAttention: true,
        attentionReason: "finished",
      }),
    );
    flush();
    expect(button("Mark as read")).toBeDefined();

    setSidebarState(DEFAULT_SIDEBAR_STATE);
    flush();
    expect(button("Mark as read")).toBeDefined();

    setThread(
      makeThread("t1", {
        status: "idle",
        waitingOn: 1,
        requiresAttention: true,
        attentionReason: "error",
      }),
    );
    flush();
    expect(button("Mark as read")).toBeDefined();
  });
});
