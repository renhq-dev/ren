import { createRoot, createSignal } from "solid-js";
import type { RenAgent } from "@ren/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppShortcuts } from "./appShortcuts";
import { createSettingsController } from "../settings/settingsController";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { stubFrames } from "../../test/domStubs";
import { fakeDaemon } from "../../test/fakeDaemon";

const overlays = vi.hoisted(() => ({ open: false, modal: false }));
vi.mock("./overlay", () => ({
  isModalOpen: () => overlays.modal,
  isOverlayOpen: () => overlays.open || overlays.modal,
}));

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
    return e;
  };

  beforeEach(() => {
    win = Object.assign(new EventTarget(), { history: { back: vi.fn(), forward: vi.fn() } });
    frames = stubFrames();
    vi.stubGlobal("window", win);
  });
  afterEach(() => {
    overlays.open = false;
    overlays.modal = false;
    vi.unstubAllGlobals();
  });

  function setup() {
    return createRoot((dispose) => {
      const [booted, setBooted] = createSignal(true);
      const [isMobile, setIsMobile] = createSignal(false);
      const [mobileLeftSidebarOpen, setMobileLeftSidebarOpen] = createSignal(false);
      const [switcherOpen, setSwitcherOpen] = createSignal(false);
      const [newThreadOpen, setDraftOpen] = createSignal(false);
      const [draftHasContent, setDraftHasContent] = createSignal(false);
      const [ready, setReady] = createSignal<RenAgent | null>(null);
      const [connected, setConnected] = createSignal(true);
      const [holding, setHolding] = createSignal(false);
      const [terminalOpen, setTerminalOpen] = createSignal(false);
      const [canDictate, setCanDictate] = createSignal(true);
      const queued: (() => void)[] = [];
      const field: { current: { focus: () => void } | null } = { current: null };
      const main = { inert: false, querySelector: () => field.current } as unknown as HTMLElement;
      const spies = {
        closeDraft: vi.fn(() => setDraftOpen(false)),
        stopThread: vi.fn(),
        archiveThread: vi.fn(),
        confirmArchiveRunningThread: vi.fn(),
        findInThread: vi.fn(),
        toggleDictation: vi.fn(),
        openTerminal: vi.fn(() => setTerminalOpen(true)),
        closeTerminal: vi.fn(() => setTerminalOpen(false)),
        newThread: vi.fn(),
        toggleRightSidebar: vi.fn(),
        toggleLeftSidebar: vi.fn(),
        selectThread: vi.fn(),
        focusDraftComposer: vi.fn(),
        beforeOpen: vi.fn(),
      };
      const settings = createSettingsController({
        daemon: fakeDaemon(),
        sidebar: { state: () => DEFAULT_SIDEBAR_STATE, mutate: () => {} },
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
        setQuickSwitcherOpen: setSwitcherOpen,
        newThreadOpen,
        draftHasContent,
        hasThreads: () => true,
        closeDraft: spies.closeDraft,
        readyThread: ready,
        holding,
        afterSwitch: (run) => void (holding() ? queued.push(run) : run()),
        connected,
        stopThread: spies.stopThread,
        archiveThread: spies.archiveThread,
        confirmArchiveRunningThread: spies.confirmArchiveRunningThread,
        findInThread: spies.findInThread,
        canDictate,
        toggleDictation: spies.toggleDictation,
        mainEl: () => main,
        focusDraftComposer: spies.focusDraftComposer,
        terminalOpen,
        closeTerminal: spies.closeTerminal,
        openTerminal: spies.openTerminal,
        newThread: spies.newThread,
        toggleRightSidebar: spies.toggleRightSidebar,
        toggleLeftSidebar: spies.toggleLeftSidebar,
        toggleSettings: settings.toggle,
        nextAttentionThreadId: () => null,
        adjacentThreadId: () => null,
        selectThread: spies.selectThread,
      });
      return {
        ...spies,
        settings,
        main,
        queued,
        field,
        setBooted,
        setIsMobile,
        mobileLeftSidebarOpen,
        setMobileLeftSidebarOpen,
        switcherOpen,
        setSwitcherOpen,
        newThreadOpen,
        setDraftOpen,
        setDraftHasContent,
        setReady,
        setConnected,
        setHolding,
        setCanDictate,
        dispose,
      };
    });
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
    press(ESCAPE);
    expect(ctx.closeDraft).toHaveBeenCalledTimes(1);

    press(CMD_COMMA);
    expect(ctx.settings.motion()).toBe("fade");
    overlays.modal = true;
    ctx.settings.registerCloseGuard(() => true);
    press(CMD_COMMA);
    expect(ctx.settings.open()).toBe(true);
    ctx.settings.completeDiscard();
    expect(ctx.settings.open()).toBe(false);
    expect(ctx.settings.motion()).toBe("fade");
    ctx.settings.openSettings();
    expect(ctx.settings.motion()).toBeUndefined();
    ctx.settings.close();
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

  it("handles Ctrl+` terminal, Cmd+K -> Cmd+N handoff, Cmd+. stop, Opt+Space dictation, and repeat suppression", () => {
    const ctx = setup();
    ctx.setSwitcherOpen(true);
    press(CMD_N);
    expect([ctx.newThread.mock.calls.length, ctx.switcherOpen()]).toEqual([1, true]);
    frames.flush();
    frames.flush();
    expect([ctx.switcherOpen(), ctx.focusDraftComposer.mock.calls.length]).toEqual([false, 1]);

    ctx.setSwitcherOpen(true);
    press(CTRL_BACKQUOTE);
    frames.flush();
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
    press({ ...CMD_F, repeat: true });
    expect(ctx.findInThread).toHaveBeenCalledTimes(2);
    press(CMD_K);
    expect(ctx.switcherOpen()).toBe(true);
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
    overlays.open = true;
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    overlays.open = false;
    overlays.modal = true;
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(false);
    overlays.modal = false;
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

    const composerEvent = press(CMD_SHIFT_E, (e) => {
      Object.defineProperty(e, "target", { value: { tagName: "TEXTAREA" } });
    });
    expect(composerEvent.defaultPrevented).toBe(true);
    expect(ctx.archiveThread).toHaveBeenCalledWith("a");

    const running = thread("running");
    ctx.setReady(running);
    expect(press(CMD_SHIFT_E).defaultPrevented).toBe(true);
    expect(ctx.archiveThread).toHaveBeenCalledTimes(1);
    expect(ctx.confirmArchiveRunningThread).toHaveBeenCalledWith(running);

    const initializing = thread("initializing");
    ctx.setReady(initializing);
    expect(press({ ...CMD_SHIFT_E, metaKey: false, ctrlKey: true }).defaultPrevented).toBe(true);
    expect(ctx.confirmArchiveRunningThread).toHaveBeenCalledWith(initializing);
    ctx.dispose();
  });
});
