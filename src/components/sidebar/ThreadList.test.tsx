import type { RenAgent, RenWorkspace } from "@ren/client";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { buildSidebarSections } from "../../lib/sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import type { CollapsedSections } from "../../lib/sidebar/sidebarStore";
import { FakeAnimatable } from "../../test/waapi";
import { NameDialogHost } from "../ui/NameDialog";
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
    onNewThreadIn?: (fid: string) => void;
    onRenameFolder?: (fid: string, name: string) => void;
    onCreateFolder?: (name: string) => void;
    hostLabelFor?: (id: string) => string | null;
    onRegisterFlip?: (run: (<T>(fn: () => T) => T) | null) => void;
    draftFolderId?: string | null;
  } = {},
) {
  const [state, setState] = createSignal<SidebarState>(o.initialState ?? DEFAULT_SIDEBAR_STATE);
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});
  const [collapsedSections, setCollapsedSections] = createSignal<CollapsedSections>({});
  const [draftFolderId, setDraftFolderId] = createSignal(o.draftFolderId);
  const draft = () =>
    draftFolderId() === undefined
      ? null
      : { active: true, label: "New thread", hasContent: false, folderId: draftFolderId() };
  const threads = o.threads ?? [makeThread("t1", "Inbox task")];
  const sections = () => buildSidebarSections(threads, [workspace], state());
  const nodeById = () =>
    new Map(
      [
        ...sections().pinned,
        ...sections().folders.flatMap((g) => g.nodes),
        ...sections().inbox,
      ].map((n) => [n.thread.id, n]),
    );
  const threadActions: ThreadActionHandlers = {
    ...noopActions,
    createFolder: o.onCreateFolder ?? noopActions.createFolder,
  };
  dispose = render(
    () => (
      <>
        <ThreadList
          sections={sections()}
          nodeById={nodeById()}
          selectedId={null}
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
          draft={draft()}
          draftActive={false}
          onSortChange={() => {}}
          onSelect={() => {}}
          onRenameFolder={o.onRenameFolder ?? (() => {})}
          onDeleteFolder={() => {}}
          onToggleFolderCollapsed={(fid) => setCollapsed((p) => ({ ...p, [fid]: !p[fid] }))}
          onNewThreadIn={o.onNewThreadIn}
          hostLabelFor={o.hostLabelFor}
          onRegisterFlip={o.onRegisterFlip}
          threadActions={threadActions}
        />
        <NameDialogHost sheet={false} />
      </>
    ),
    host,
  );
  return { setState, setCollapsed, setCollapsedSections, setDraftFolderId };
}

describe("ThreadList contract", () => {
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
      const moved = listEl().querySelector<HTMLElement>('[data-flip-key="thread:t2"]')!;
      expect(targetFor(moved).running.size).toBe(1);
      if (target === "folder") setCollapsed({ f1: true });
      else setCollapsedSections({ folders: true });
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
    expect([rowsShown(), folders.getAttribute("aria-expanded"), document.activeElement]).toEqual([
      ["thread:p1", "thread:t1"],
      "false",
      folders,
    ]);
    toggle("Inbox").focus();
    pressFocused();
    toggle("Pinned").click();
    expect(rowsShown()).toEqual([]);

    listEl().querySelector<HTMLButtonElement>('button[aria-label^="Sort"]')!.click();
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    listEl().querySelector<HTMLButtonElement>('button[aria-label="New folder"]')!.click();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="New folder"]')!;
    [...dialog.querySelectorAll("button")].find((el) => el.textContent === "Cancel")!.click();
    await vi.waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(
      ["Pinned", "Folders", "Inbox"].map((name) => toggle(name).getAttribute("aria-expanded")),
    ).toEqual(["false", "false", "false"]);

    folders.click();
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
    items[0].focus();
    press("ArrowUp");
    expect(document.activeElement).toBe(items.at(-1));
    press("Home");
    expect(document.activeElement).toBe(items[0]);
    press("Escape");

    listEl().querySelector<HTMLButtonElement>('button[aria-label="New thread in Work"]')!.click();
    expect(onNewThreadIn).toHaveBeenLastCalledWith("f1");

    listEl().querySelector<HTMLButtonElement>('button[aria-label="New folder"]')!.click();
    expect(listEl().querySelector("input")).toBeNull();
    const createDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="New folder"]',
    )!;
    const createInput = createDialog.querySelector<HTMLInputElement>(
      'input[aria-label="New folder name"]',
    )!;
    createInput.value = "Clients";
    createInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    createDialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="New folder"]')).toBeNull(),
    );
    expect(onCreateFolder).toHaveBeenCalledExactlyOnceWith("Clients");

    listEl()
      .querySelector<HTMLButtonElement>('button[aria-label="Folder actions for Work"]')!
      .click();
    const renameBtn = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    ].find((el) => el.textContent?.includes("Rename folder"))!;
    renameBtn.click();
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
    renameDialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="Rename folder"]')).toBeNull(),
    );
    expect(onRenameFolder).toHaveBeenCalledExactlyOnceWith("f1", "Team");
  });

  it("shows a draft at the top of its folder, and in the Inbox without one", () => {
    const { setState, setDraftFolderId } = mountList({
      initialState: {
        ...DEFAULT_SIDEBAR_STATE,
        folders: [
          { id: "f1", name: "Work" },
          { id: "f2", name: "Empty" },
        ],
        agentFolders: { ft1: "f1" },
      },
      threads: [makeThread("ft1", "Folder task")],
      draftFolderId: "f1",
    });
    const keys = (root: ParentNode) =>
      [...root.querySelectorAll("[data-thread-row]")].map((el) => el.getAttribute("data-flip-key"));
    const folder = (id: string) => listEl().querySelector(`[data-folder-id="${id}"]`)!;
    const inbox = () => listEl().querySelector('[data-flip-key="section:inbox"]');
    expect([keys(folder("f1")), keys(listEl()).length, inbox()]).toEqual([
      ["draft", "thread:ft1"],
      2,
      null,
    ]);
    setDraftFolderId("f2");
    expect([keys(folder("f2")), folder("f2").textContent?.includes("No threads")]).toEqual([
      ["draft"],
      false,
    ]);
    setState((s) => ({ ...s, folders: s.folders.slice(0, 1) }));
    expect([keys(listEl()), inbox() !== null]).toEqual([["thread:ft1", "draft"], true]);
  });

  it("renders host pills only on remote threads in multi-host mode", () => {
    mountList({
      threads: [makeThread("local-1", "Local"), makeThread("srv_gpu:remote-1", "Remote")],
    });
    expect(listEl().querySelectorAll("[data-account-tag]")).toHaveLength(0);
    dispose?.();
    mountList({
      threads: [makeThread("local-1", "Local"), makeThread("srv_gpu:remote-1", "Remote")],
      hostLabelFor: (id) => (id.startsWith("srv_gpu:") ? "GPU Box" : null),
    });
    expect(
      listEl().querySelector('[data-flip-key="thread:local-1"] [data-account-tag]'),
    ).toBeNull();
    expect(
      listEl().querySelector('[data-flip-key="thread:srv_gpu:remote-1"] [data-account-tag]')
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
      let updateState!: ReturnType<typeof mountList>["setState"];
      ({ setState: updateState } = mountList({
        initialState: DEFAULT_SIDEBAR_STATE,
        threads: [makeThread("t1", "Inbox task")],
        onCreateFolder: (name) =>
          updateState((prev) => ({ ...prev, folders: [...prev.folders, { id: "f_new", name }] })),
      }));
      const initialBtn = listEl().querySelector<HTMLButtonElement>(
        'button[aria-label="New folder"]',
      )!;
      initialBtn.focus();
      initialBtn.click();
      const dialog = document.querySelector<HTMLElement>(
        '[role="dialog"][aria-label="New folder"]',
      )!;
      const input = dialog.querySelector<HTMLInputElement>('input[aria-label="New folder name"]')!;
      input.value = "First";
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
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
});
