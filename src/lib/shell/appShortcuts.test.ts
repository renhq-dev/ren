import { createRoot, createSignal, flush } from "solid-js";
import type { RenAgent } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppShortcuts } from "./appShortcuts";
import type * as OverlayModule from "../interaction/overlay";
import { createSettingsController } from "../settings/settingsController";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { stubFrames } from "../../test/domStubs";
import { fakeDaemon } from "../../test/fakeDaemon";

const overlays = vi.hoisted(() => ({
  open: false,
  modal: false,
  popover: false,
  popoverOpenerEl: undefined as HTMLElement | undefined,
  topPopoverOpenerEl: undefined as HTMLElement | undefined,
  dismissTransientPopovers: vi.fn(),
}));
vi.mock("../interaction/overlay", async (importOriginal) => {
  const actual = await importOriginal<typeof OverlayModule>();
  return {
    ...actual,
    hasPopover: () => overlays.popover,
    isModalOpen: () => overlays.modal,
    isOverlayOpen: () => overlays.open || overlays.modal || overlays.popover,
    popoverOpener: () => overlays.popoverOpenerEl,
    topPopover: () =>
      overlays.topPopoverOpenerEl
        ? { opener: () => overlays.topPopoverOpenerEl, close: () => {} }
        : undefined,
    dismissTransientPopovers: () => overlays.dismissTransientPopovers(),
  };
});

type Key = Partial<
  Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat">
>;
const ESCAPE: Key = { key: "Escape", code: "Escape" };
const CTRL_BACKQUOTE: Key = { key: "`", code: "Backquote", ctrlKey: true };
const CMD_COMMA: Key = { key: ",", code: "Comma", metaKey: true };
const CMD_K: Key = { key: "k", code: "KeyK", metaKey: true };
const CMD_N: Key = { key: "n", code: "KeyN", metaKey: true };
const CMD_B: Key = { key: "b", code: "KeyB", metaKey: true };
const CMD_F: Key = { key: "f", code: "KeyF", metaKey: true };
const CMD_PERIOD: Key = { key: ".", code: "Period", metaKey: true };
const CMD_LB: Key = { key: "[", code: "BracketLeft", metaKey: true };
const CMD_RB: Key = { key: "]", code: "BracketRight", metaKey: true };
const CMD_SHIFT_E: Key = { key: "E", code: "KeyE", metaKey: true, shiftKey: true };
const CMD_SLASH: Key = { key: "/", code: "Slash", metaKey: true };
const OPT_SPACE: Key = { key: " ", code: "Space", altKey: true };
const thread = (status: RenAgent["status"]) =>
  ({ id: "a", title: "a", status, labels: {}, pendingPermissions: [] }) as unknown as RenAgent;

describe("createAppShortcuts", () => {
  let win: EventTarget & {
    history: { back: ReturnType<typeof vi.fn>; forward: ReturnType<typeof vi.fn> };
  };
  let frames: ReturnType<typeof stubFrames>;
  const press = (key: Key, before?: (e: Event) => void) => {
    const e = Object.assign(new Event("keydown", { cancelable: true }), {
      key: "",
      code: "",
      keyCode: 0,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      ...key,
    });
    before?.(e);
    win.dispatchEvent(e);
    flush();
    return e;
  };

  beforeEach(() => {
    win = Object.assign(new EventTarget(), { history: { back: vi.fn(), forward: vi.fn() } });
    frames = stubFrames();
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", { activeElement: null, querySelector: () => null });
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)",
    });
  });
  afterEach(() => {
    overlays.open = false;
    overlays.modal = false;
    overlays.popover = false;
    overlays.popoverOpenerEl = undefined;
    overlays.topPopoverOpenerEl = undefined;
    overlays.dismissTransientPopovers.mockReset();
    vi.unstubAllGlobals();
  });

  function setup(extra?: {
    sidebarEl?: () => HTMLElement | undefined;
    archiveThread?: (id: string) => Promise<boolean>;
    confirmArchiveRunningThread?: (
      t: RenAgent,
      returnFocus: () => HTMLElement | null,
    ) => Promise<boolean>;
    dismissFailedThread?: (id: string) => void;
  }) {
    const out = createRoot((dispose) => {
      const [booted, setBooted] = createSignal(true);
      const [isMobile, setIsMobile] = createSignal(false);
      const [mobileLeftSidebarOpen, setMobileLeftSidebarOpen] = createSignal(false);
      const [switcherOpen, setSwitcherOpen] = createSignal(false);
      const [newThreadOpen, setDraftOpen] = createSignal(false);
      const [draftHasContent, setDraftHasContent] = createSignal(false);
      const [canCloseDraft, setCanCloseDraft] = createSignal(true);
      const [ready, setReady] = createSignal<RenAgent | null>(null);
      const [failedPendingId, setFailedPendingId] = createSignal<string | null>(null);
      const [connected, setConnected] = createSignal(true);
      const [holding, setHolding] = createSignal(false);
      const [terminalOpen, setTerminalOpen] = createSignal(false);
      const [terminalTopModal, setTerminalTopModal] = createSignal(true);
      const [settingsTopModal, setSettingsTopModal] = createSignal(true);
      const [subagentPeekTopModal, setSubagentPeekTopModal] = createSignal(false);
      const [canDictate, setCanDictate] = createSignal(true);
      const queued: (() => void)[] = [];
      const field: { current: { focus: () => void } | null } = { current: null };
      const mainFocus = vi.fn();
      const main = {
        inert: false,
        focus: mainFocus,
        querySelector: () => field.current,
      } as unknown as HTMLElement;
      const spies = {
        setQuickSwitcherOpen: vi.fn((open: boolean) => setSwitcherOpen(open)),
        closeDraft: vi.fn(() => setDraftOpen(false)),
        stopThread: vi.fn(),
        archiveThread: vi.fn(extra?.archiveThread ?? (async () => true)),
        dismissFailedThread: vi.fn(extra?.dismissFailedThread ?? (() => {})),
        confirmArchiveRunningThread: vi.fn(
          extra?.confirmArchiveRunningThread ?? (async () => false),
        ),
        findInThread: vi.fn(),
        toggleDictation: vi.fn(),
        openTerminal: vi.fn(() => setTerminalOpen(true)),
        closeTerminal: vi.fn(() => setTerminalOpen(false)),
        newThread: vi.fn(),
        toggleRightSidebar: vi.fn(),
        toggleLeftSidebar: vi.fn(),
        stepSubagent: vi.fn(),
        selectThread: vi.fn(),
        focusDraftComposer: vi.fn(),
        beforeOpen: vi.fn(),
        mainFocus,
      };
      const settings = createSettingsController({
        daemon: fakeDaemon(),
        sidebar: {
          state: () => DEFAULT_SIDEBAR_STATE,
          setDefaultProject: () => {},
          setProjectLocation: () => {},
          clearProjectDefaults: () => {},
          setProjectDefault: () => {},
        },
        harnessCatalog: () => [],
        refreshCatalog: () => {},
        currentLocation: () => null,
        canOpenThread: () => true,
        openThread: () => {},
        isMobile: () => false,
        beforeOpen: spies.beforeOpen,
      });
      createAppShortcuts({
        hasBooted: booted,
        isMobile,
        mobileLeftSidebarOpen,
        closeMobileLeftSidebar: () => {
          if (isMobile()) setMobileLeftSidebarOpen(false);
        },
        quickSwitcherOpen: switcherOpen,
        setQuickSwitcherOpen: spies.setQuickSwitcherOpen,
        newThreadOpen,
        draftHasContent,
        canCloseDraft,
        closeDraft: spies.closeDraft,
        readyThread: ready,
        failedPendingThreadId: failedPendingId,
        holding,
        afterSwitch: (run) => {
          if (holding()) queued.push(run);
          else run();
        },
        connected,
        stopThread: spies.stopThread,
        archiveThread: spies.archiveThread,
        dismissFailedThread: spies.dismissFailedThread,
        confirmArchiveRunningThread: spies.confirmArchiveRunningThread,
        findInThread: spies.findInThread,
        canDictate,
        toggleDictation: spies.toggleDictation,
        mainEl: () => main,
        sidebarEl: extra?.sidebarEl ?? (() => undefined),
        runWhenMainInteractive: (run) => run(),
        focusDraftComposer: spies.focusDraftComposer,
        terminalOpen,
        isTerminalTopModal: () => terminalOpen() && terminalTopModal(),
        closeTerminal: spies.closeTerminal,
        openTerminal: spies.openTerminal,
        newThread: spies.newThread,
        toggleRightSidebar: spies.toggleRightSidebar,
        toggleLeftSidebar: spies.toggleLeftSidebar,
        isSettingsTopModal: () => settings.open() && settingsTopModal(),
        isSubagentPeekTopModal: subagentPeekTopModal,
        toggleSettings: settings.toggle,
        nextAttentionThreadId: () => null,
        adjacentThreadId: () => null,
        stepSubagent: spies.stepSubagent,
        selectThread: spies.selectThread,
      });
      const wrap =
        <T>(setter: (value: T) => void) =>
        (value: T) => {
          setter(value);
          flush();
        };
      const out = {
        ...spies,
        settings,
        main,
        queued,
        field,
        setBooted: wrap(setBooted),
        setIsMobile: wrap(setIsMobile),
        mobileLeftSidebarOpen,
        setMobileLeftSidebarOpen: wrap(setMobileLeftSidebarOpen),
        switcherOpen,
        setSwitcherOpen: wrap(setSwitcherOpen),
        newThreadOpen,
        setDraftOpen: wrap(setDraftOpen),
        setDraftHasContent: wrap(setDraftHasContent),
        setCanCloseDraft: wrap(setCanCloseDraft),
        setReady: wrap(setReady),
        setFailedPendingId: wrap(setFailedPendingId),
        setConnected: wrap(setConnected),
        setHolding: wrap(setHolding),
        setTerminalOpen: wrap(setTerminalOpen),
        setTerminalTopModal: wrap(setTerminalTopModal),
        setSettingsTopModal: wrap(setSettingsTopModal),
        setSubagentPeekTopModal: wrap(setSubagentPeekTopModal),
        setCanDictate: wrap(setCanDictate),
        dispose,
      };
      return out;
    });
    flush();
    return out;
  }

  it("gates on boot/dispose, dismisses drawer before empty draft, and guards dirty Settings on Cmd+,", () => {
    const ctx = setup();
    ctx.setBooted(false);
    press(CMD_N);
    expect(ctx.newThread).not.toHaveBeenCalled();
    ctx.setBooted(true);
    press(CMD_N);
    expect(ctx.newThread).toHaveBeenCalledTimes(1);

    ctx.setIsMobile(true);
    ctx.setMobileLeftSidebarOpen(true);
    ctx.setDraftOpen(true);
    press(ESCAPE);
    expect([ctx.mobileLeftSidebarOpen(), ctx.newThreadOpen()]).toEqual([false, true]);
    ctx.setDraftHasContent(true);
    press(ESCAPE);
    expect(ctx.closeDraft).not.toHaveBeenCalled();
    ctx.setDraftHasContent(false);
    ctx.setCanCloseDraft(false);
    press(ESCAPE);
    expect(ctx.closeDraft).not.toHaveBeenCalled();
    ctx.setCanCloseDraft(true);
    press(ESCAPE);
    expect(ctx.closeDraft).toHaveBeenCalledTimes(1);

    press(CMD_COMMA);
    expect(ctx.settings.motion()).toBe("none");
    overlays.modal = true;
    ctx.settings.registerCloseGuard(() => true);
    press(CMD_COMMA);
    expect(ctx.settings.open()).toBe(true);
    ctx.settings.completeDiscard();
    flush();
    expect(ctx.settings.open()).toBe(false);
    expect(ctx.settings.motion()).toBe("none");
    ctx.settings.openSettings();
    flush();
    expect(ctx.settings.motion()).toBeUndefined();
    ctx.settings.close();
    flush();
    ctx.dispose();
    press(CMD_N);
    expect(ctx.newThread).toHaveBeenCalledTimes(1);
  });

  it("focuses the composer once the next thread lands, unless focus moved meanwhile", () => {
    const body = {},
      row = {},
      other = {},
      input = {};
    const doc: { body: object; activeElement: object } = { body, activeElement: row };
    vi.stubGlobal("document", doc);
    const ctx = setup();
    const landWith = (moved: object | null) => {
      doc.activeElement = row;
      ctx.field.current = null;
      press(CMD_SLASH);
      frames.flush();
      ctx.field.current = {
        focus: () => {
          doc.activeElement = input;
        },
      };
      if (moved) doc.activeElement = moved;
      ctx.queued.splice(0).forEach((run) => run());
      return doc.activeElement;
    };
    ctx.setHolding(true);
    expect(
      [landWith(null), landWith(body), landWith(other)].map((el) => [input, other].indexOf(el)),
    ).toEqual([0, 0, 1]);
    ctx.dispose();
  });

  it("cancels shortcuts deferred until the switcher closes on disposal", () => {
    const ctx = setup();
    ctx.setSwitcherOpen(true);
    press(CTRL_BACKQUOTE);
    expect(frames.pending()).toBe(1);
    ctx.dispose();
    frames.flush();
    expect(ctx.openTerminal).not.toHaveBeenCalled();
  });

  it("handles Ctrl+` terminal, Cmd+K -> Cmd+N handoff, Cmd+. stop, Opt+Space dictation, and repeat suppression", () => {
    const ctx = setup();
    ctx.setSwitcherOpen(true);
    press(CMD_N);
    expect([ctx.newThread.mock.calls.length, ctx.switcherOpen()]).toEqual([1, true]);
    frames.flush();
    frames.flush();
    flush();
    expect([ctx.switcherOpen(), ctx.focusDraftComposer.mock.calls.length]).toEqual([false, 1]);

    ctx.setSwitcherOpen(true);
    press(CTRL_BACKQUOTE);
    frames.flush();
    flush();
    expect([ctx.switcherOpen(), ctx.openTerminal.mock.calls.length]).toEqual([false, 1]);
    expect(ctx.openTerminal).toHaveBeenCalledWith(true);

    ctx.setReady(thread("idle"));
    expect(press(CMD_PERIOD).defaultPrevented).toBe(false);
    ctx.setReady(thread("running"));
    ctx.setConnected(false);
    press(CMD_PERIOD);
    expect(ctx.stopThread).not.toHaveBeenCalled();
    ctx.setConnected(true);
    press(CMD_PERIOD);
    expect(ctx.stopThread).toHaveBeenCalledWith("a");

    ctx.setHolding(true);
    for (const key of [CMD_PERIOD, CMD_F, OPT_SPACE]) press(key);
    expect([
      ctx.stopThread.mock.calls.length,
      ctx.findInThread.mock.calls.length,
      ctx.toggleDictation.mock.calls.length,
    ]).toEqual([1, 0, 0]);
    ctx.setHolding(false);

    ctx.setCanDictate(false);
    press(OPT_SPACE);
    ctx.setCanDictate(true);
    ctx.main.inert = true;
    press(OPT_SPACE);
    expect(ctx.toggleDictation).not.toHaveBeenCalled();
    ctx.main.inert = false;
    press(OPT_SPACE);
    expect(ctx.toggleDictation).toHaveBeenCalledTimes(1);

    press(CMD_B);
    press({ ...CMD_B, repeat: true });
    expect(ctx.toggleLeftSidebar).toHaveBeenCalledTimes(1);
    press(CMD_F);
    expect(press({ ...CMD_F, repeat: true }).defaultPrevented).toBe(true);
    expect(ctx.findInThread).toHaveBeenCalledTimes(1);
    expect(overlays.dismissTransientPopovers).toHaveBeenCalledTimes(2);
    press(CMD_K);
    expect(ctx.switcherOpen()).toBe(true);
    expect(ctx.setQuickSwitcherOpen).toHaveBeenCalledWith(true, true);
    ctx.dispose();
  });

  it("blocks background shortcuts behind modals and checks topmost modal for Settings and Terminals", () => {
    const ctx = setup();
    overlays.modal = true;
    expect(press(CMD_N).defaultPrevented).toBe(false);
    expect(press(CMD_B).defaultPrevented).toBe(false);
    expect(press(CMD_COMMA).defaultPrevented).toBe(false);
    expect(ctx.newThread).not.toHaveBeenCalled();
    expect(ctx.toggleLeftSidebar).not.toHaveBeenCalled();
    expect(ctx.settings.open()).toBe(false);

    ctx.setTerminalOpen(true);
    ctx.setTerminalTopModal(false);
    expect(press(CTRL_BACKQUOTE).defaultPrevented).toBe(false);
    expect(ctx.closeTerminal).not.toHaveBeenCalled();

    ctx.setTerminalTopModal(true);
    expect(press(CTRL_BACKQUOTE).defaultPrevented).toBe(true);
    expect(ctx.closeTerminal).toHaveBeenCalledTimes(1);

    overlays.modal = false;
    press(CMD_COMMA);
    expect(ctx.settings.open()).toBe(true);
    overlays.modal = true;
    ctx.setSettingsTopModal(false);
    expect(press(CMD_COMMA).defaultPrevented).toBe(false);
    expect(ctx.settings.open()).toBe(true);
    ctx.setSettingsTopModal(true);
    expect(press(CMD_COMMA).defaultPrevented).toBe(true);
    expect(ctx.settings.open()).toBe(false);
    ctx.dispose();
  });

  it("handles non-Mac Ctrl shortcuts and Alt+Arrow history navigation", () => {
    vi.stubGlobal("navigator", {
      platform: "Linux x86_64",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    });
    const ctx = setup();
    expect(press(CMD_B).defaultPrevented).toBe(false);
    expect(press({ key: "b", code: "KeyB", ctrlKey: true }).defaultPrevented).toBe(true);
    expect(ctx.toggleLeftSidebar).toHaveBeenCalledTimes(1);
    expect(press({ key: "ArrowLeft", code: "ArrowLeft", altKey: true }).defaultPrevented).toBe(
      true,
    );
    expect(win.history.back).toHaveBeenCalledTimes(1);
    expect(press({ key: "ArrowRight", code: "ArrowRight", altKey: true }).defaultPrevented).toBe(
      true,
    );
    expect(win.history.forward).toHaveBeenCalledTimes(1);
    ctx.dispose();
  });

  it("archives an idle thread on mod+shift+E, confirms running turns, and leaves blocked events untouched", () => {
    const ctx = setup();
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    expect(ctx.archiveThread).not.toHaveBeenCalled();

    ctx.setReady(thread("idle"));
    ctx.setHolding(true);
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    ctx.setHolding(false);
    ctx.setConnected(false);
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    ctx.setConnected(true);
    expect(press({ ...CMD_SHIFT_E, repeat: true }).defaultPrevented).toBe(false);
    overlays.modal = true;
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    overlays.modal = false;
    ctx.setSwitcherOpen(true);
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    ctx.setSwitcherOpen(false);
    ctx.setIsMobile(true);
    ctx.setMobileLeftSidebarOpen(true);
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    ctx.setMobileLeftSidebarOpen(false);
    ctx.setIsMobile(false);
    ctx.main.inert = true;
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    ctx.main.inert = false;
    expect(ctx.archiveThread).not.toHaveBeenCalled();
    expect(ctx.confirmArchiveRunningThread).not.toHaveBeenCalled();

    overlays.open = true;
    const composerEvent = press(CMD_SHIFT_E, (e) => {
      Object.defineProperty(e, "target", { value: { tagName: "TEXTAREA" } });
    });
    overlays.open = false;
    expect(composerEvent.defaultPrevented).toBe(true);
    expect(ctx.archiveThread).toHaveBeenCalledWith("a");
    expect(overlays.dismissTransientPopovers).toHaveBeenCalledTimes(1);

    const running = thread("running");
    ctx.setReady(running);
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(true);
    expect(ctx.archiveThread).toHaveBeenCalledTimes(1);
    expect(ctx.confirmArchiveRunningThread).toHaveBeenCalledWith(running, expect.any(Function));
    expect(overlays.dismissTransientPopovers).toHaveBeenCalledTimes(2);

    const initializing = thread("initializing");
    ctx.setReady(initializing);
    expect(press({ ...CMD_SHIFT_E, metaKey: false, ctrlKey: true }).defaultPrevented).toBe(false);
    vi.stubGlobal("navigator", {
      platform: "Linux x86_64",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    });
    expect(press({ ...CMD_SHIFT_E, metaKey: false, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(ctx.confirmArchiveRunningThread).toHaveBeenCalledWith(
      initializing,
      expect.any(Function),
    );
    ctx.dispose();
  });

  it("returns archive confirmation focus to the opener once the originating popover exits", () => {
    class Target {
      isConnected = true;
      exiting = false;
      closest() {
        return this.exiting ? this : null;
      }
    }
    vi.stubGlobal("HTMLElement", Target);
    const button = new Target();
    const opener = new Target();
    vi.stubGlobal("document", { activeElement: button, querySelector: () => null });
    overlays.popoverOpenerEl = opener as unknown as HTMLElement;
    const ctx = setup();
    ctx.setReady(thread("running"));
    press(CMD_SHIFT_E);
    const focus = ctx.confirmArchiveRunningThread.mock.calls[0]?.[1];
    expect(focus?.()).toBe(button);
    button.exiting = true;
    expect(focus?.()).toBe(opener);
    button.exiting = false;
    button.isConnected = false;
    expect(focus?.()).toBe(opener);
    ctx.dispose();
  });

  it("prefers [data-composer-input] over other textareas in main for Cmd+/", () => {
    const promptTextarea = { focus: vi.fn() };
    const composerTextarea = { focus: vi.fn() };
    const doc = { body: {}, activeElement: {} };
    vi.stubGlobal("document", doc);
    const ctx = setup();
    Object.assign(ctx.main, {
      querySelector: (selector: string) =>
        (selector.includes("data-composer-input") ? composerTextarea : promptTextarea) as never,
    });
    press(CMD_SLASH);
    expect(composerTextarea.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(promptTextarea.focus).not.toHaveBeenCalled();
    ctx.dispose();
  });

  it("allows Option+Shift+Up/Down to step when a harness sheet is the top modal and blocks it under a popover", () => {
    const ctx = setup();
    const optShiftUp: Key = { key: "ArrowUp", code: "ArrowUp", altKey: true, shiftKey: true };
    const optShiftDown: Key = { key: "ArrowDown", code: "ArrowDown", altKey: true, shiftKey: true };

    overlays.modal = true;
    ctx.setSubagentPeekTopModal(true);
    expect(press(optShiftDown).defaultPrevented).toBe(true);
    expect(press(optShiftUp).defaultPrevented).toBe(true);
    expect(ctx.stepSubagent.mock.calls).toEqual([["next"], ["previous"]]);

    overlays.popover = true;
    expect(press(optShiftDown).defaultPrevented).toBe(false);
    expect(ctx.stepSubagent).toHaveBeenCalledTimes(2);
    ctx.dispose();
  });

  it("dismisses transient popovers on focusComposer, stopTurn, historyBack/Forward, and blocks them inside QuickSwitcher", () => {
    const doc = { body: {}, activeElement: {} };
    vi.stubGlobal("document", doc);
    const ctx = setup();
    const input = { focus: vi.fn() };
    ctx.field.current = input;
    ctx.setReady(thread("running"));
    overlays.open = true;

    expect(press(CMD_SLASH).defaultPrevented).toBe(true);
    expect(input.focus).toHaveBeenCalledTimes(1);
    expect(press(CMD_PERIOD).defaultPrevented).toBe(true);
    expect(ctx.stopThread).toHaveBeenCalledWith("a");
    expect(press(CMD_LB).defaultPrevented).toBe(true);
    expect(win.history.back).toHaveBeenCalledTimes(1);
    expect(press(CMD_RB).defaultPrevented).toBe(true);
    expect(win.history.forward).toHaveBeenCalledTimes(1);
    expect(overlays.dismissTransientPopovers).toHaveBeenCalledTimes(4);

    ctx.setSwitcherOpen(true);
    for (const chord of [CMD_SHIFT_E, CMD_SLASH, CMD_PERIOD, CMD_LB, CMD_RB]) {
      expect(press(chord).defaultPrevented).toBe(false);
    }
    expect(overlays.dismissTransientPopovers).toHaveBeenCalledTimes(4);
    ctx.dispose();
  });

  it("dismisses selected failed pending threads on mod+shift+E even offline and restores post-archive focus", async () => {
    const body = {};
    const makeEl = (extra: Record<string, unknown> = {}) => {
      const node: Record<string, unknown> = {
        isConnected: true,
        contains: (target: unknown) => target === node,
        ...extra,
      };
      node.focus = vi.fn(() => {
        doc.activeElement = node;
      });
      return node;
    };
    const composer = makeEl();
    const rowBtn = makeEl();
    const neighborBtn = makeEl();
    const archivedRow = makeEl({
      contains: (target: unknown) => target === archivedRow || target === rowBtn,
      querySelector: () => rowBtn,
      closest: () => null,
    });
    const sidebarMenu = makeEl({
      contains: (target: unknown) => target === sidebarMenu,
    });
    const sidebarEl = {
      querySelector: (selector: string) =>
        selector.includes("thread:a") || selector.includes("thread:failed-1") ? archivedRow : null,
      querySelectorAll: (selector: string) =>
        selector.includes("data-thread-row") ? [rowBtn, neighborBtn] : [],
    } as unknown as HTMLElement;
    const titleBtn = makeEl();
    const doc: {
      body: object;
      activeElement: object;
      querySelector: (selector: string) => unknown;
    } = {
      body,
      activeElement: body,
      querySelector: (selector: string) => {
        if (selector === "[data-sidebar-menu]") return sidebarMenu;
        if (selector.includes("thread-title")) return titleBtn;
        return null;
      },
    };
    vi.stubGlobal("document", doc);

    let archiveResult = true;
    const ctx = setup({
      sidebarEl: () => sidebarEl,
      archiveThread: async () => {
        doc.activeElement = body;
        return archiveResult;
      },
      dismissFailedThread: () => {
        ctx.setFailedPendingId(null);
        ctx.setDraftOpen(true);
        doc.activeElement = body;
      },
    });
    ctx.field.current = composer as unknown as { focus: () => void };

    ctx.setConnected(false);
    ctx.setFailedPendingId("failed-1");
    doc.activeElement = sidebarMenu;
    overlays.popoverOpenerEl = rowBtn as unknown as HTMLElement;
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(true);
    expect(ctx.dismissFailedThread).toHaveBeenCalledWith("failed-1");
    expect(overlays.dismissTransientPopovers).toHaveBeenCalledTimes(1);
    frames.flush();
    expect(doc.activeElement).toBe(neighborBtn);

    overlays.popoverOpenerEl = undefined;
    ctx.setConnected(true);
    ctx.setReady(thread("idle"));
    ctx.setDraftOpen(true);
    doc.activeElement = body;
    press(CMD_SHIFT_E);
    await Promise.resolve();
    frames.flush();
    expect(doc.activeElement).toBe(composer);

    ctx.setDraftOpen(false);
    doc.activeElement = body;
    press(CMD_SHIFT_E);
    await Promise.resolve();
    frames.flush();
    expect(doc.activeElement).toBe(titleBtn);

    const userMoved = makeEl();
    ctx.setDraftOpen(true);
    doc.activeElement = body;
    press(CMD_SHIFT_E);
    await Promise.resolve();
    doc.activeElement = userMoved;
    frames.flush();
    expect(doc.activeElement).toBe(userMoved);

    archiveResult = false;
    doc.activeElement = body;
    press(CMD_SHIFT_E);
    await Promise.resolve();
    frames.flush();
    expect(doc.activeElement).toBe(body);

    ctx.dispose();
  });
});
