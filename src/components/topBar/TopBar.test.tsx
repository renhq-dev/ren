import type { JSX } from "@solidjs/web";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import type { RenAgent } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import type { DraftDetails } from "../../lib/locations/newThreadSidebar";
import {
  describeWorktreeSetup,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStore,
} from "../../lib/locations/worktreeSetup";
import type { ReturnTarget } from "../../lib/threads/returnTarget";
import { resolveTopBar } from "../../lib/shell/layout";
import { RightSidebarButton } from "./RightSidebarButton";
import { TopBar } from "./TopBar";
import { TopChrome } from "./TopChrome";
import { FloatingNotice, NoticeAction } from "../ui/Notice";
import { stubMatchMedia } from "../../test/domStubs";

type TopBarProps = Parameters<typeof TopBar>[0];
type TopChromeProps = Parameters<typeof TopChrome>[0];
const thread = {
  id: "aaaaaaaa-1111-4111-8111-111111111111",
  title: "Ship the release",
  provider: "codex",
  status: "idle",
  labels: {},
  pendingPermissions: [],
} as unknown as RenAgent;
const sidebarActions = { onOpenSubagent: () => {}, onOpenGit: () => {}, onOpenFiles: () => {} };

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
const calls = {
  toggleLeftSidebar: vi.fn(),
  openNewThread: vi.fn(),
  selectThread: vi.fn(),
  openTerminals: vi.fn(),
  setBarPopoverOpen: vi.fn(),
};

beforeEach(() => {
  stubMatchMedia();
  for (const c of Object.values(calls)) c.mockClear();
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

function mount(scene: {
  isMobile?: boolean;
  leftSidebarVisible?: boolean;
  thread?: RenAgent | null;
  pendingThread?: RenAgent | null;
  projectLabel?: string | null;
  newThreadOpen?: boolean;
  hasDraft?: boolean;
  draft?: DraftDetails | null;
  rightSidebarSlot?: boolean;
  rightSidebarDockable?: boolean;
  harnessBlocked?: boolean;
  parent?: { id: string; title: string } | null;
  returnTarget?: ReturnTarget | null;
  onWheelForward?: ((e: WheelEvent) => void) | null;
  hasTerminals?: boolean;
  updateDot?: "accent" | "warn" | null;
  notice?: () => JSX.Element;
}) {
  const isMobile = scene.isMobile ?? true;
  const leftSidebarVisible = scene.leftSidebarVisible ?? false;
  const [rightSidebarSlot, setRightSidebarSlot] = createSignal(scene.rightSidebarSlot ?? false);
  const [rightSidebarGliding, setRightSidebarGliding] = createSignal(false);
  const [rightSidebarDockable, setRightSidebarDockable] = createSignal(
    scene.rightSidebarDockable ?? false,
  );
  const [harnessBlocked, setHarnessBlocked] = createSignal(scene.harnessBlocked ?? false);
  const parent = scene.parent ?? null;
  const [newThreadOpen, setDraftOpen] = createSignal(scene.newThreadOpen ?? false);
  const [hasDraft, setHasDraft] = createSignal(scene.hasDraft ?? false);
  const [draft, setDraft] = createSignal<DraftDetails | null>(scene.draft ?? null);
  const [returnTarget, setReturnTarget] = createSignal<ReturnTarget | null>(
    scene.returnTarget === undefined
      ? parent
        ? { ...parent, source: "parent" }
        : null
      : scene.returnTarget,
  );
  const [selected, setSelected] = createSignal(scene.thread ?? null);
  const [pending, setPending] = createSignal(scene.pendingThread ?? null);
  const props = {
    get bar() {
      return resolveTopBar({
        isMobile,
        leftSidebarVisible,
        rightSidebarSlot: rightSidebarSlot(),
        hasThread: (selected() ?? pending()) !== null,
        isSubagent: parent !== null,
        hasReturn: returnTarget() !== null,
      });
    },
    layout: {
      isMobile: () => isMobile,
      leftSidebarOpen: () => leftSidebarVisible,
      leftSidebarVisible: () => leftSidebarVisible,
      rightSidebarSlot,
      rightSidebarGliding,
      rightSidebarDockable,
      toggleLeftSidebar: calls.toggleLeftSidebar,
      barPopover: () => null,
      barPopoverByKeyboard: () => false,
      barPopoverReturnFocus: () => null,
      barPopoverMotion: () => "none",
      setBarPopoverOpen: calls.setBarPopoverOpen,
    },
    navigation: { openNewThread: calls.openNewThread, selectThread: calls.selectThread },
    actions: sidebarActions,
    rightSidebar: {
      host: () => null,
      remote: () => false,
      draft,
      draftTarget: () => null,
      view: {},
      activity: {},
    },
    held: false,
    afterSwitch: (run: () => void) => run(),
    isSubagent: parent !== null,
    parentTitle: parent?.title ?? null,
    get newThreadOpen() {
      return newThreadOpen();
    },
    get hasDraft() {
      return hasDraft();
    },
    get hasRightSidebarContent() {
      return selected() !== null || draft() !== null;
    },
    get harnessBlocked() {
      return harnessBlocked();
    },
    get thread() {
      return selected();
    },
    get pendingThread() {
      return pending();
    },
    projectLabel: scene.projectLabel ?? null,
    get returnTarget() {
      return returnTarget();
    },
    sidebarState: {},
    sameWorktreeThreads: [],
    hasTerminals: scene.hasTerminals ?? false,
    updateDot: scene.updateDot ?? null,
    threadActions: {},
    onFindInThread: () => {},
    onOpenTerminals: calls.openTerminals,
    onWheelForward: scene.onWheelForward ?? null,
    get notice() {
      return scene.notice?.();
    },
  } as unknown as TopBarProps;
  dispose = render(() => <TopBar {...props} />, host);
  return {
    setReturnTarget,
    setSelected,
    setPending,
    setDraftOpen,
    setHasDraft,
    setDraft,
    setRightSidebarSlot,
    setRightSidebarGliding,
    setRightSidebarDockable,
    setHarnessBlocked,
  };
}

it("hands off when the focused thread title disappears", async () => {
  const { setSelected } = mount({ thread });
  const main = document.createElement("main");
  main.id = "main-content";
  main.tabIndex = -1;
  host.append(main);
  host.querySelector<HTMLElement>('[data-focus-key="thread-title"]')!.focus();
  setSelected(null);
  await vi.waitFor(() => expect(document.activeElement).toBe(main));
});

it("keeps subagent Back mounted as an inert exit layer while the right sidebar glides open, then unmounts on settle", () => {
  const { setRightSidebarSlot, setRightSidebarGliding } = mount({
    isMobile: false,
    leftSidebarVisible: true,
    thread,
    parent: { id: "parent-1", title: "Parent thread" },
    rightSidebarSlot: false,
    rightSidebarDockable: true,
  });
  flushSync();
  const back = () => host.querySelector<HTMLButtonElement>("[data-top-bar-back]");
  expect(back()?.getAttribute("data-top-bar-back")).toBe("in");
  expect(back()?.hasAttribute("inert")).toBe(false);

  setRightSidebarSlot(true);
  setRightSidebarGliding(true);
  flushSync();
  expect(back()?.getAttribute("data-top-bar-back")).toBe("exit");
  expect(back()?.hasAttribute("inert")).toBe(true);
  expect(back()?.getAttribute("aria-hidden")).toBe("true");

  setRightSidebarGliding(false);
  flushSync();
  expect(back()).toBeNull();
});

it("un-frosts phone corner pill capsules on titled threads and keeps them frosted on drafts", () => {
  const { setSelected } = mount({ isMobile: true, thread });
  flushSync();
  expect(host.querySelectorAll("[data-collapsed]").length).toBe(0);

  setSelected(null);
  flushSync();
  expect(host.querySelectorAll("[data-collapsed]").length).toBe(2);
});

function mountChrome(
  scene: {
    thread?: RenAgent;
    rightSidebarSlot?: boolean;
    rightSidebarDockable?: boolean;
    newThreadOpen?: boolean;
    updateDot?: TopChromeProps["updateDot"];
  } = {},
) {
  const [leftOpen, setLeftOpen] = createSignal(true);
  const [leftPresent, setLeftPresent] = createSignal(true);
  const [dockable, setDockable] = createSignal(scene.rightSidebarDockable ?? true);
  const [newThreadOpen, setNewThreadOpen] = createSignal(scene.newThreadOpen ?? false);
  const [hasDraft, setHasDraft] = createSignal(false);
  const [hasTerminals, setHasTerminals] = createSignal(false);
  const [updateDot, setUpdateDot] = createSignal(scene.updateDot ?? null);
  const [harnessBlocked, setHarnessBlocked] = createSignal(false);
  const [hasRightSidebarContent, setHasRightSidebarContent] = createSignal(Boolean(scene.thread));
  const toggleRight = vi.fn();
  const layout = {
    refs: { chrome: () => {} },
    leftSidebarOpen: leftOpen,
    leftSidebarPresent: leftPresent,
    rightSidebarSlot: () => scene.rightSidebarSlot ?? false,
    rightSidebarDockable: dockable,
    toggleLeftSidebar: calls.toggleLeftSidebar,
    toggleRightSidebar: toggleRight,
    barPopover: () => null,
    barPopoverByKeyboard: () => false,
    barPopoverReturnFocus: () => null,
    barPopoverMotion: () => "none",
    setBarPopoverOpen: calls.setBarPopoverOpen,
  } as unknown as TopChromeProps["layout"];
  const navigation = {
    openNewThread: calls.openNewThread,
    selectThread: calls.selectThread,
  } as unknown as TopChromeProps["navigation"];
  const rightSidebar = {
    host: () => null,
    remote: () => false,
    draft: () => null,
    view: {},
    activity: {},
  } as unknown as TopChromeProps["rightSidebar"];
  dispose = render(
    () => (
      <TopChrome
        layout={layout}
        navigation={navigation}
        rightSidebar={rightSidebar}
        held={false}
        newThreadOpen={newThreadOpen()}
        hasDraft={hasDraft()}
        hasRightSidebarContent={hasRightSidebarContent()}
        harnessBlocked={harnessBlocked()}
        thread={scene.thread ?? null}
        sameWorktreeThreads={[]}
        hasTerminals={hasTerminals()}
        updateDot={updateDot()}
        actions={sidebarActions}
        onOpenQuickSwitcher={() => {}}
        onOpenTerminals={calls.openTerminals}
        onClick={() => {}}
      />
    ),
    host,
  );
  return {
    toggleRight,
    setLeftOpen,
    setLeftPresent,
    setUpdateDot,
    setNewThreadOpen,
    setHasDraft,
    setHasTerminals,
    setDockable,
    setHarnessBlocked,
    setHasRightSidebarContent,
  };
}

const cluster = (i: 0 | 2) => {
  const el = host.querySelector("header")!.children[i];
  if (!el) throw new Error(`Expected header cluster ${i}`);
  return el;
};
const buttons = (i: 0 | 2) =>
  [...cluster(i).querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));

describe("TopBar & TopChrome", () => {
  it("groups phone capsules, routes actions, keeps starting title inert until ready, and keeps Details mounted across Send handoff", () => {
    const carriedDraft = {
      projectId: "p1",
      projectLabel: "ren",
      worktreeBase: "main",
      location: null,
      workspace: null,
    } as unknown as DraftDetails;
    const starting = { ...thread, status: "initializing" } as RenAgent;
    const scene = mount({ newThreadOpen: true, draft: carriedDraft });
    const rightSidebarBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Open right sidebar"]',
    )!;
    expect([buttons(0), buttons(2)]).toEqual([
      ["Open left sidebar"],
      ["Terminals", "Open right sidebar"],
    ]);

    scene.setDraftOpen(false);
    scene.setPending(starting);
    flushSync();
    const titleBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Ship the release"]',
    )!;
    const titleSlot = titleBtn.closest("header > div:nth-child(2)") as HTMLElement & {
      inert: boolean;
    };
    expect([
      host.querySelector('button[aria-label="Open right sidebar"]') === rightSidebarBtn,
      titleSlot.hasAttribute("inert"),
      titleBtn.querySelector("svg"),
    ]).toEqual([true, true, null]);

    scene.setSelected(starting);
    scene.setPending(null);
    scene.setDraft(null);
    flushSync();
    expect([
      host.querySelector('button[aria-label="Open right sidebar"]') === rightSidebarBtn,
      titleSlot.hasAttribute("inert"),
      titleBtn.querySelector("svg") !== null,
    ]).toEqual([true, false, true]);

    host.querySelector<HTMLButtonElement>('button[aria-label="Open left sidebar"]')!.click();
    host.querySelector<HTMLButtonElement>('button[aria-label="Terminals"]')!.click();
    host.querySelector<HTMLButtonElement>('button[aria-label="Open right sidebar"]')!.click();
    titleBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    titleBtn.click();
    flushSync();
    expect([
      calls.toggleLeftSidebar.mock.calls.length,
      calls.openTerminals.mock.calls.length,
      calls.setBarPopoverOpen.mock.calls,
    ]).toEqual([
      1,
      1,
      [
        ["rightSidebar", true, "none", true, rightSidebarBtn],
        ["title", true, undefined, false],
        ["title", true, "none", true],
      ],
    ]);
  });

  it("seats a notice in the free phone center with a working Retry, and gives the center back to the title", () => {
    const retry = vi.fn();
    const scene = mount({
      newThreadOpen: true,
      notice: () => (
        <FloatingNotice
          inline
          danger
          action={
            <NoticeAction danger onClick={retry}>
              Retry
            </NoticeAction>
          }
        >
          Disconnected
        </FloatingNotice>
      ),
    });
    const notice = host.querySelector<HTMLElement>('header > div:nth-child(2) > [role="alert"]')!;
    const button = notice.querySelector("button")!;
    for (let el: HTMLElement | null = button; el && el !== host; el = el.parentElement)
      expect(el.inert ?? false).toBe(false);
    button.click();
    flushSync();
    expect(retry).toHaveBeenCalledTimes(1);

    scene.setPending(thread);
    flushSync();
    expect([
      host.querySelector('[role="alert"]'),
      host.querySelector('button[aria-label="Actions for Ship the release"]') !== null,
    ]).toEqual([null, true]);
  });

  it("seats leading back inside the unified title pill on phone, yields the New thread slot while Back is active, restores focus after unmount, and keeps .barEnd free of back buttons", async () => {
    const scene = mount({
      thread,
      parent: { id: "parent", title: "Plan" },
      returnTarget: { id: "origin", title: "Captain", source: "origin" },
    });
    const titleBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Ship the release in Plan"]',
    )!;
    expect(titleBtn.textContent).toBe("Ship the release in Plan");
    expect([buttons(0), buttons(2)]).toEqual([
      ["Open left sidebar"],
      ["Terminals", "Open right sidebar"],
    ]);

    calls.selectThread.mockImplementationOnce(() => {
      scene.setReturnTarget(null);
      scene.setSelected({ ...thread, id: "origin", title: "Captain" } as RenAgent);
    });
    const back = host.querySelector<HTMLButtonElement>('button[aria-label="Back to Captain"]')!;
    expect(back.parentElement).toBe(titleBtn.parentElement);
    expect([back.dataset.tooltip, back.dataset.tooltipDetail]).toEqual(["Back", "Captain"]);
    back.focus();
    back.click();
    flushSync();
    expect(calls.selectThread).toHaveBeenCalledWith("origin");
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Actions for Captain in Plan");

    dispose?.();
    const standalone = mount({
      thread,
      returnTarget: { id: "origin", title: "Captain", source: "origin" },
    });
    expect(buttons(0)).toEqual(["Open left sidebar"]);
    standalone.setReturnTarget(null);
    flushSync();
    expect(buttons(0)).toEqual(["Open left sidebar", "New thread"]);
  });

  it("hides parent back on docked desktop subagents, reveals it when undocked, and always shows origin returns", () => {
    const scene = mount({
      isMobile: false,
      leftSidebarVisible: true,
      rightSidebarSlot: true,
      thread,
      parent: { id: "parent", title: "Plan" },
    });
    expect(
      host.querySelector('button[aria-label="Actions for Ship the release in Plan"]'),
    ).not.toBeNull();
    expect(host.querySelector('button[aria-label="Back to Plan"]')).toBeNull();

    scene.setRightSidebarSlot(false);
    flushSync();
    const parentBack = host.querySelector<HTMLButtonElement>('button[aria-label="Back to Plan"]')!;
    expect(parentBack).not.toBeNull();
    expect(parentBack.closest("header > div:nth-child(2)")).not.toBeNull();
    expect(cluster(2).querySelector('button[aria-label^="Back to "]')).toBeNull();

    scene.setRightSidebarSlot(true);
    flushSync();
    expect(host.querySelector('button[aria-label="Back to Plan"]')).toBeNull();

    scene.setReturnTarget({ id: "origin", title: "Captain", source: "origin" });
    flushSync();
    const originBack = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Back to Captain"]',
    )!;
    expect(originBack).not.toBeNull();
    expect(originBack.closest("header > div:nth-child(2)")).not.toBeNull();
  });

  it("renders no standalone return button inside TopChrome", () => {
    mountChrome({ thread, rightSidebarSlot: true });
    expect(host.querySelector('button[aria-label="Settings"]')).toBeNull();
    expect(host.querySelector('button[aria-label^="Back to "]')).toBeNull();
    host.querySelector<HTMLButtonElement>('button[aria-label="Terminals"]')!.click();
    flushSync();
    expect(calls.openTerminals).toHaveBeenCalledTimes(1);
  });

  it("forwards wheel events from TopBar on titled glass headers and macOS drag bands while preserving drag-region attribute", () => {
    const forward = vi.fn();
    delete document.documentElement.dataset.shell;
    mount({ isMobile: false, leftSidebarVisible: false, thread: null, onWheelForward: forward });
    host
      .querySelector("header")!
      .dispatchEvent(new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }));
    expect(forward).not.toHaveBeenCalled();
    expect(host.querySelector("header")!.getAttribute("data-tauri-drag-region")).toBeNull();

    dispose?.();
    mount({ isMobile: false, thread, onWheelForward: forward });
    host
      .querySelector("header")!
      .dispatchEvent(new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }));
    expect(forward).toHaveBeenCalledTimes(1);
    expect(host.querySelector("header")!.getAttribute("data-tauri-drag-region")).toBeNull();

    dispose?.();
    forward.mockClear();
    document.documentElement.dataset.shell = "macos";
    try {
      mount({ isMobile: false, leftSidebarVisible: false, thread: null, onWheelForward: forward });
      const header = host.querySelector("header")!;
      expect(header.getAttribute("data-tauri-drag-region")).toBe("deep");
      header.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }),
      );
      flushSync();
      expect(forward).toHaveBeenCalledTimes(1);
    } finally {
      delete document.documentElement.dataset.shell;
    }
  });

  it("shows UpdateGlyph on LeftSidebarToggleButton only while the sidebar is fully off-screen", () => {
    const { setLeftOpen, setLeftPresent, setUpdateDot } = mountChrome({
      rightSidebarDockable: false,
      updateDot: "accent",
    });

    expect(host.querySelector("[data-update-mark]")).toBeNull();
    setLeftOpen(false);
    flushSync();
    expect(host.querySelector("[data-update-mark]")).toBeNull();
    setLeftPresent(false);
    flushSync();
    expect(host.querySelector("[data-update-mark]")?.getAttribute("data-update-mark")).toBe(
      "accent",
    );
    setUpdateDot("warn");
    flushSync();
    expect(host.querySelector("[data-update-mark]")?.getAttribute("data-update-mark")).toBe("warn");
    setUpdateDot(null);
    flushSync();
    expect(host.querySelector("[data-update-mark]")).toBeNull();
    dispose?.();
    dispose = null;

    mount({ isMobile: true, leftSidebarVisible: false, updateDot: "accent" });
    expect(host.querySelector("[data-update-mark]")?.getAttribute("data-update-mark")).toBe(
      "accent",
    );
  });

  it("shows the inked draft state on NewThreadButton and lit cursor on TerminalsButton without corner dots", () => {
    const { setNewThreadOpen, setHasDraft, setHasTerminals } = mountChrome();

    expect(host.querySelector("[data-draft-active]")).toBeNull();
    expect(host.querySelector("[data-terminal-active]")).toBeNull();
    setHasDraft(true);
    flushSync();
    const draftBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="New thread, draft in progress"]',
    );
    expect(draftBtn).not.toBeNull();
    expect(draftBtn?.dataset.tooltipDetail).toBe("Draft in progress");
    expect(draftBtn?.querySelector("[data-draft-active]")).not.toBeNull();
    expect(draftBtn?.querySelector("[data-live-dot]")).toBeNull();

    setHasTerminals(true);
    flushSync();
    const terminalsBtn = host.querySelector<HTMLButtonElement>(
      'button[data-focus-key="terminals"]',
    );
    const baseline = () => terminalsBtn?.querySelector('path[d="M12 19h8"]');
    expect(terminalsBtn?.querySelector("[data-terminal-active]")).not.toBeNull();
    expect(terminalsBtn?.dataset.tooltipDetail).toBeTruthy();
    expect(baseline()?.getAttribute("stroke")).toBe("var(--accent)");
    expect(baseline()?.getAttribute("stroke-width")).toBe("2.4");
    expect(terminalsBtn?.querySelector("[data-live-dot]")).toBeNull();
    setHasTerminals(false);
    flushSync();
    expect(terminalsBtn?.querySelector("[data-terminal-active]")).toBeNull();
    expect(terminalsBtn?.dataset.tooltipDetail).toBeUndefined();
    expect(baseline()?.getAttribute("stroke")).toBeNull();
    expect(baseline()?.getAttribute("stroke-width")).toBeNull();

    setNewThreadOpen(true);
    flushSync();
    expect(host.querySelector("[data-draft-active]")).toBeNull();
    const rightToggle = host.querySelector('button[aria-label="Open right sidebar"]');
    expect(rightToggle?.closest("[hidden]")).toBeNull();
    dispose?.();
    dispose = null;

    const phone = mount({
      isMobile: true,
      leftSidebarVisible: false,
      thread,
      newThreadOpen: false,
      hasDraft: true,
      hasTerminals: true,
    });
    expect(host.querySelector("[data-draft-active]")).not.toBeNull();
    expect(host.querySelector("[data-terminal-active]")).not.toBeNull();
    phone.setHasDraft(false);
    flushSync();
    expect(host.querySelector("[data-draft-active]")).toBeNull();
  });

  it("shows the right sidebar toggle on dockable unset drafts, hides it on harnessBlocked and narrow/mobile unset drafts, and matches desktop TopBar slot reservation", () => {
    const { toggleRight, setDockable, setHarnessBlocked, setHasRightSidebarContent } = mountChrome({
      newThreadOpen: true,
    });

    const toggleBtn = () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Open right sidebar"]')!;
    expect(toggleBtn().closest("[hidden]")).toBeNull();
    toggleBtn().click();
    flushSync();
    expect(toggleRight).toHaveBeenCalledTimes(1);

    setHarnessBlocked(true);
    flushSync();
    expect(toggleBtn().closest("[hidden]")).not.toBeNull();

    setHarnessBlocked(false);
    setDockable(false);
    flushSync();
    expect(toggleBtn().closest("[hidden]")).not.toBeNull();

    setHasRightSidebarContent(true);
    flushSync();
    expect(toggleBtn().closest("[hidden]")).toBeNull();

    const unmount = () => {
      dispose?.();
      dispose = null;
    };
    unmount();

    const desktopBar = mount({
      isMobile: false,
      leftSidebarVisible: true,
      rightSidebarSlot: false,
      rightSidebarDockable: true,
      newThreadOpen: true,
      harnessBlocked: false,
    });
    expect(cluster(2).querySelectorAll("span")).toHaveLength(2);
    desktopBar.setHarnessBlocked(true);
    flushSync();
    expect(cluster(2).querySelectorAll("span")).toHaveLength(1);
    desktopBar.setHarnessBlocked(false);
    desktopBar.setRightSidebarDockable(false);
    flushSync();
    expect(cluster(2).querySelectorAll("span")).toHaveLength(1);

    unmount();

    const mobileBar = mount({
      isMobile: true,
      leftSidebarVisible: false,
      newThreadOpen: true,
      draft: null,
    });
    expect(buttons(2)).toEqual(["Terminals"]);
    mobileBar.setDraft({
      projectId: "p1",
      projectLabel: "ren",
      worktreeBase: "main",
      location: null,
      locationRecord: null,
    } as unknown as DraftDetails);
    flushSync();
    expect(buttons(2)).toEqual(["Terminals", "Open right sidebar"]);
    mobileBar.setDraft(null);
    flushSync();
    expect(buttons(2)).toEqual(["Terminals"]);
  });

  it("renders ContextMeter in the trailing stage bar cluster even when both sidebars are docked and coordinates popovers with the title menu", () => {
    const withUsage = {
      ...thread,
      lastUsage: { contextWindowMaxTokens: 200_000, contextWindowUsedTokens: 84_000 },
    } as unknown as RenAgent;
    const [popover, setPopover] = createSignal<"title" | "rightSidebar" | "context" | null>(null);
    const props = {
      bar: resolveTopBar({
        isMobile: false,
        leftSidebarVisible: true,
        rightSidebarSlot: true,
        hasThread: true,
        isSubagent: false,
        hasReturn: false,
      }),
      layout: {
        isMobile: () => false,
        leftSidebarOpen: () => true,
        leftSidebarVisible: () => true,
        rightSidebarSlot: () => true,
        rightSidebarGliding: () => false,
        rightSidebarDockable: () => true,
        toggleLeftSidebar: calls.toggleLeftSidebar,
        barPopover: popover,
        barPopoverByKeyboard: () => false,
        barPopoverReturnFocus: () => null,
        barPopoverMotion: () => "none",
        setBarPopoverOpen: (name: "title" | "rightSidebar" | "context", open: boolean) =>
          setPopover(open ? name : null),
      },
      navigation: { openNewThread: calls.openNewThread, selectThread: calls.selectThread },
      actions: sidebarActions,
      rightSidebar: {
        host: () => null,
        remote: () => false,
        draft: () => null,
        draftTarget: () => null,
        view: {},
        activity: {},
      },
      held: false,
      afterSwitch: (run: () => void) => run(),
      isSubagent: false,
      parentTitle: null,
      projectLabel: "ren",
      newThreadOpen: false,
      hasDraft: false,
      hasRightSidebarContent: true,
      harnessBlocked: false,
      thread: withUsage,
      pendingThread: null,
      returnTarget: null,
      sidebarState: DEFAULT_SIDEBAR_STATE,
      sameWorktreeThreads: [],
      hasTerminals: false,
      updateDot: null,
      threadActions: {
        isConnected: () => true,
        powerState: () => null,
        registerPowerMenu: () => () => {},
      },
      onFindInThread: () => {},
      onOpenTerminals: calls.openTerminals,
      onWheelForward: null,
    } as unknown as TopBarProps;
    dispose = render(() => <TopBar {...props} />, host);

    const contextBtn = cluster(2).querySelector<HTMLButtonElement>(
      'button[aria-label^="Context:"]',
    )!;
    const titleBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Actions for Ship the release"]',
    )!;
    expect(contextBtn.textContent).toBe("");
    expect(contextBtn.getAttribute("aria-label")).toBe("Context: 84k of 200k tokens, 42%");
    expect(host.querySelector('[translate="no"]')?.textContent).toBe("ren");

    contextBtn.click();
    flushSync();
    expect([
      contextBtn.getAttribute("aria-expanded"),
      titleBtn.getAttribute("aria-expanded"),
    ]).toEqual(["true", "false"]);

    titleBtn.click();
    flushSync();
    expect([
      contextBtn.getAttribute("aria-expanded"),
      titleBtn.getAttribute("aria-expanded"),
    ]).toEqual(["false", "true"]);
  });

  it("prioritizes RightSidebarButton IconBadge across subagent and worktree setup states, clears on fold/dock, and closes popover on setup open", async () => {
    const [docked, setDocked] = createSignal(false);
    const [popover, setPopover] = createSignal<string | null>(null);
    let lastPopover: string | null = null;
    const [tree, setTree] = createSignal<{
      hasTree: boolean;
      needsInput: boolean;
      activeCount: number;
    }>({ hasTree: false, needsInput: false, activeCount: 0 });
    const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>(null);
    const [folded, setFolded] = createSignal(false);
    const onOpenSetup = vi.fn();

    const setup: WorktreeSetupStore = {
      worktreeId: () => "wt-1",
      state: () => describeWorktreeSetup(snapshot(), { reran: false }),
      folded,
      blockedConfig: () => ({ kind: "idle" }),
      refreshBlockedConfig: () => {},
      starting: () => false,
      rerunError: () => null,
      dismiss: () => setFolded(true),
      rerun: async () => {},
    };

    dispose = render(
      () => (
        <RightSidebarButton
          layout={
            {
              barPopover: popover,
              barPopoverMotion: () => "none",
              barPopoverByKeyboard: () => false,
              barPopoverReturnFocus: () => null,
              setBarPopoverOpen: (name: string, next: boolean) => {
                lastPopover = next ? name : null;
                setPopover(lastPopover);
              },
            } as unknown as Parameters<typeof RightSidebarButton>[0]["layout"]
          }
          thread={thread}
          rightSidebar={
            {
              host: () => null,
              remote: () => false,
              draft: () => null,
              draftTarget: () => null,
              view: {
                location: () => ({
                  kind: "worktree",
                  isGit: true,
                  repoHost: "github",
                  repoLabel: "ren",
                  repoSlug: "acme/ren",
                  repoUrl: null,
                  pathLabel: "wt-1",
                  rawCwd: "/w",
                  rootPath: "/r",
                  branch: "feat",
                  aheadCount: 0,
                  behindCount: 0,
                  isDirty: null,
                  diffStat: null,
                }),
                isGit: () => false,
                baseRef: () => null,
                changes: () => ({ kind: "clean" }),
                error: () => null,
                retry: () => {},
              },
              activity: {
                subagentTree: () => ({
                  ...tree(),
                  activeEntries: [],
                  completedEntries: [],
                }),
                subscriptions: () => ({ peers: [], quietSubagentIds: new Set<string>() }),
                bgItems: () => [],
                bgKnown: () => true,
                stoppingIds: () => ({}),
                stopWork: async () => {},
                stopError: () => null,
                clearStopError: () => {},
              },
              worktreeSetup: setup,
            } as unknown as Parameters<typeof RightSidebarButton>[0]["rightSidebar"]
          }
          held={false}
          sameWorktreeThreads={[]}
          docked={docked()}
          onToggle={() => setDocked((v) => !v)}
          actions={{ ...sidebarActions, onOpenSetup }}
        />
      ),
      host,
    );

    const btn = () => host.querySelector<HTMLButtonElement>("button")!;
    expect(btn().getAttribute("data-tooltip-detail")).toBeNull();

    setSnapshot({
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat",
        log: "",
        commands: [
          { index: 0, command: "pnpm i", cwd: "/w", status: "running", exitCode: null, log: "" },
        ],
      },
      error: null,
    });
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBe("Setting up worktree…");
    expect(btn().getAttribute("data-tooltip-tone")).toBeNull();

    const dot = btn().querySelector("[data-live-dot]");
    expect(dot).not.toBeNull();
    setTree({ hasTree: true, needsInput: false, activeCount: 1 });
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBe("Active subagents");
    expect(btn().querySelector("[data-live-dot]")).toBe(dot);

    setSnapshot({
      status: "blocked",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "pr-1",
        log: "",
        commands: [],
      },
      error: null,
    });
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBe("Setup didn't run");
    expect(btn().getAttribute("data-tooltip-tone")).toBe("warn");
    expect(btn().querySelector("[data-alert-glyph]")).not.toBeNull();

    setSnapshot({
      status: "failed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat",
        log: "",
        commands: [
          { index: 0, command: "pnpm i", cwd: "/w", status: "failed", exitCode: 1, log: "err" },
        ],
      },
      error: null,
    });
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBe("Worktree setup failed");
    expect(btn().getAttribute("data-tooltip-tone")).toBe("danger");

    setTree({ hasTree: true, needsInput: true, activeCount: 1 });
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBe("Subagent needs input");
    expect(btn().getAttribute("data-tooltip-tone")).toBe("warn");

    setTree({ hasTree: false, needsInput: false, activeCount: 0 });
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBe("Worktree setup failed");

    setFolded(true);
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBeNull();
    expect(btn().getAttribute("data-tooltip-tone")).toBeNull();

    setFolded(false);
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBe("Worktree setup failed");
    setDocked(true);
    flushSync();
    expect(btn().getAttribute("data-tooltip-detail")).toBeNull();

    setDocked(false);
    setPopover("rightSidebar");
    flushSync();
    const viewLogBtn = await vi.waitUntil(() =>
      [...document.querySelectorAll<HTMLButtonElement>("[data-worktree-setup-trigger]")].find(
        (b) => b.textContent?.trim() === "View log",
      ),
    );
    viewLogBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    expect(onOpenSetup).toHaveBeenCalledWith(btn(), false);
    expect(lastPopover).toBeNull();
  });
});
