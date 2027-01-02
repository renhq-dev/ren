import { flush as flushSync, createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildHostOptions, type HostOption } from "../../lib/daemon/hostOptions";
import { setLocale, t } from "../../lib/i18n/runtime";
import { clearNameRequest } from "../../lib/interaction/namePrompt";
import { PRESENCE_EXIT_MS } from "../../lib/motion/presence";
import type {
  TerminalLocation,
  TerminalLocationSections,
  TerminalScope,
} from "../../lib/terminals/terminalLocations";
import type { TerminalInfo, TerminalPaneNotice } from "../../lib/terminals/terminalProtocol";
import * as terminals from "../../lib/terminals/terminalsStore";
import type { TerminalsStore } from "../../lib/terminals/terminalsStore";
import { NameDialogHost } from "../shell/NameDialog";
import { createKeybarState } from "../../lib/terminals/terminalKeybar";
import { preloadTerminalCanvas } from "./terminalPaneLoader";
import { TerminalKeybar } from "./TerminalKeybar";
import { TerminalDialog } from "./TerminalDialog";
import { must } from "../../test/assert";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";

const paneAutofocusCalls: Array<{ terminalId: string; autofocus: boolean }> = [];
const paneMounts: string[] = [];
const paneUnmounts: string[] = [];
const paneProps: Array<{
  terminalId: string;
  active?: boolean;
  client: unknown;
  autofocusOrigin?: Element | null;
  onExitFocus?: () => void;
  onFocusChange?: (focused: boolean) => void;
  onPaneNotice?: (notice: TerminalPaneNotice | null) => void;
}> = [];

vi.mock("./terminalPaneLoader", () => ({
  preloadTerminalCanvas: vi.fn(async () => {}),
  TerminalCanvas: (props: {
    terminalId: string;
    active?: boolean;
    autofocus: boolean;
    autofocusOrigin?: Element | null;
    client: unknown;
    onExitFocus?: () => void;
    onFocusChange?: (focused: boolean) => void;
    onPaneNotice?: (notice: TerminalPaneNotice | null) => void;
  }) => {
    const id = untrack(() => props.terminalId);
    paneMounts.push(id);
    onCleanup(() => {
      paneUnmounts.push(id);
    });
    createEffect(
      () => props.active ?? true,
      (active) => {
        if (active) {
          paneAutofocusCalls.push({
            terminalId: id,
            autofocus: untrack(() => props.autofocus),
          });
        }
      },
    );
    paneProps.push(props);
    return null;
  },
}));

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
const SCOPE: TerminalScope = { locationId: "wks_1", cwd: "/repo/worktree" };
const OWL_SCOPE: TerminalScope = { locationId: "wks_owl", cwd: "/repo/calm-owl" };
const place = (
  scope: TerminalScope,
  label: string,
  over: Partial<TerminalLocation> = {},
): TerminalLocation => ({
  key: scope.cwd,
  scope,
  kind: "worktree",
  label,
  detail: null,
  path: scope.cwd,
  ...over,
});
const HERE = place(SCOPE, "lawful-liger", { detail: "ren" });
const HOME = place({ locationId: null, cwd: "/Users/me" }, "Home", {
  kind: "directory",
  detail: "~",
  path: "~",
});
const term = (id: string, over: Partial<TerminalInfo> = {}): TerminalInfo => ({
  id,
  name: "Terminal",
  cwd: SCOPE.cwd,
  ...over,
});

let frames: ReturnType<typeof stubFrames>;

beforeEach(() => {
  frames = stubFrames();
  paneAutofocusCalls.length = 0;
  paneMounts.length = 0;
  paneUnmounts.length = 0;
  paneProps.length = 0;
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  clearNameRequest();
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

function openDialog(
  signIn: boolean,
  activeId: string | null,
  extra?: {
    closed?: boolean;
    isOpen?: () => boolean;
    motion?: "none";
    isMobile?: boolean;
    local?: TerminalInfo[];
    other?: TerminalInfo[];
    keyHostLabelFor?: (terminalId: string) => string | null;
    onlineHosts?: HostOption[];
    locationsFor?: (serverId?: string | null) => TerminalLocationSections;
    actionError?: string;
    connected?: () => boolean;
    isTerminalOnline?: (id: string) => boolean;
    suppressLocalNotices?: () => boolean;
    scope?: TerminalScope;
    rename?: (
      id: string,
      title: string,
      setError: (message: string | null) => void,
    ) => Promise<boolean>;
  },
) {
  const [actionError, setActionError] = createSignal<string | null>(extra?.actionError ?? null);
  const [local, setLocal] = createSignal<TerminalInfo[]>(extra?.local ?? []);
  const [other, setOther] = createSignal<TerminalInfo[]>(extra?.other ?? []);
  const [active, setActive] = createSignal<string | null>(activeId);
  const [onlineHosts, setOnlineHosts] = createSignal<HostOption[]>(extra?.onlineHosts ?? []);
  const all = () => [...local(), ...other()];
  const create = vi.fn(async () => {});
  const stop = vi.fn(async (id: string) => {
    const order = untrack(all);
    const idx = order.findIndex((t) => t.id === id);
    const next = idx >= 0 ? (order[idx - 1]?.id ?? order[idx + 1]?.id ?? null) : null;
    setLocal((prev) => prev.filter((t) => t.id !== id));
    setOther((prev) => prev.filter((t) => t.id !== id));
    if (untrack(active) === id) setActive(next);
  });
  const rename = vi.fn(async (id: string, title: string) =>
    extra?.rename ? extra.rename(id, title, setActionError) : true,
  );
  const locations: TerminalLocationSections = {
    current: HERE,
    worktrees: [place(OWL_SCOPE, "calm-owl", { detail: "atlas" })],
    home: HOME,
  };
  const store = {
    isOpen: extra?.isOpen ?? (() => !extra?.closed),
    client: () => null,
    clientForTerminal: () => null,
    isTerminalOnline: (id: string) => extra?.isTerminalOnline?.(id) ?? true,
    keyHostLabelFor: (id: string) => extra?.keyHostLabelFor?.(id) ?? null,
    onlineHosts,
    connected: extra?.connected ?? (() => true),
    creating: () => false,
    groups: () => ({ local: local(), other: other() }),
    ordered: all,
    active: () => all().find((t) => t.id === active()) ?? null,
    activeId: active,
    actionError,
    listState: () => "ready",
    listError: () => null,
    isStopping: () => false,
    isRenaming: () => false,
    quickCreateScope: () => extra?.scope ?? SCOPE,
    locations: (serverId?: string | null) => extra?.locationsFor?.(serverId) ?? locations,
    select: (id: string) => setActive(id),
    create,
    stop,
    rename,
    clearError: () => setActionError(null),
    retryList() {},
  } as unknown as TerminalsStore;
  const onClose = vi.fn();
  const onRetrySignIn = vi.fn();
  dispose = render(
    () => (
      <>
        <TerminalDialog
          store={store}
          suppressLocalNotices={extra?.suppressLocalNotices}
          isMobile={extra?.isMobile ?? false}
          motion={extra?.motion}
          signInSession={
            signIn ? { parentHarnessId: "claude", accountId: "claude-work", label: "Work" } : null
          }
          onRetrySignIn={onRetrySignIn}
          onClose={onClose}
        />
        <NameDialogHost sheet={extra?.isMobile ?? false} />
      </>
    ),
    host,
  );
  return {
    store,
    dialog: document.querySelector<HTMLElement>('[role="dialog"]')!,
    create,
    stop,
    rename,
    activeId: active,
    actionError,
    setLocal,
    setOther,
    setActive,
    setOnlineHosts,
    onClose,
    onRetrySignIn,
  };
}

async function loadPanel() {
  host = document.createElement("div");
  document.body.append(host);
  const { dialog } = openDialog(false, null);
  await vi.waitFor(() => expect(dialog.textContent).toContain("No terminals"));
  dispose?.();
  dispose = null;
  host.remove();
}

const createButtons = (dialog: HTMLElement) => [
  ...dialog.querySelectorAll<HTMLButtonElement>('button[aria-label="New terminal"]'),
];
const createButton = (dialog: HTMLElement) => must(createButtons(dialog)[0], "create button");
const emptyCreate = (dialog: HTMLElement) =>
  dialog.querySelector<HTMLButtonElement>("[data-terminal-create]")!;
const picker = () =>
  document.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="New terminal in"][data-state="open"]',
  );
const pickerRows = () => [
  ...(picker()?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
];
const press = (key: string) =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
const frame = async () => {
  await Promise.resolve();
  frames.flush();
};

describe("TerminalDialog behavior", () => {
  beforeAll(loadPanel);

  it("leaves the renderer unloaded while a closed dialog has running terminals", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(preloadTerminalCanvas).mockClear();
      const { setLocal } = openDialog(false, null, { closed: true });
      setLocal([term("t1")]);
      flushSync();
      await vi.advanceTimersByTimeAsync(3000);
      expect(preloadTerminalCanvas).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides rail controls in sign-in mode, retries failed sign-in terminal, and dismisses action errors via ×", () => {
    const signIn = openDialog(true, "t1");
    expect(signIn.dialog.querySelector('[data-tooltip="Toggle terminal list"]')).toBeNull();
    signIn.dialog.querySelector<HTMLButtonElement>('button[aria-label="Close sign-in"]')!.click();
    flushSync();
    expect(signIn.onClose).toHaveBeenCalledTimes(1);
    dispose?.();

    const failedSignIn = openDialog(true, null, {
      actionError: "Couldn't find a directory to start sign-in.",
    });
    const failureCard = failedSignIn.dialog.querySelector("[data-sign-in-failure]")!;
    expect(failureCard.textContent).toContain("Couldn't start sign-in for Work");
    expect(failureCard.textContent).toContain("Couldn't find a directory to start sign-in.");
    const retryBtn = [...failureCard.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Retry",
    )!;
    retryBtn.click();
    flushSync();
    expect(failedSignIn.onRetrySignIn).toHaveBeenCalledTimes(1);
    const closeBtn = [...failureCard.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Close",
    )!;
    closeBtn.click();
    flushSync();
    expect(failedSignIn.onClose).toHaveBeenCalledTimes(1);
    dispose?.();

    vi.useFakeTimers();
    try {
      const errored = openDialog(false, null, { actionError: "Couldn't stop the terminal." });
      const alert = errored.dialog.querySelector<HTMLElement>('[role="alert"]')!;
      expect(alert).not.toBeNull();
      errored.dialog
        .querySelector<HTMLButtonElement>('button[aria-label="Dismiss error"]')!
        .click();
      flushSync();
      expect(alert.getAttribute("data-state")).toBe("closed");
      expect(alert.hasAttribute("inert")).toBe(true);
      vi.advanceTimersByTime(PRESENCE_EXIT_MS);
      flushSync();
      expect(errored.dialog.querySelector('[role="alert"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("glides and reverses the collapsing rail, setting inert on departure and moving focus to toggle", () => {
    const anims: Array<{
      currentTime: number;
      onfinish: (() => void) | null;
      cancelled: boolean;
      cancel: () => void;
    }> = [];
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value() {
        const anim = {
          currentTime: 0,
          onfinish: null as (() => void) | null,
          cancelled: false,
          cancel() {
            anim.cancelled = true;
          },
        };
        anims.push(anim);
        return anim;
      },
    });
    try {
      const { dialog } = openDialog(false, "t1", { local: [term("t1", { title: "dev" })] });
      const toggle = dialog.querySelector<HTMLButtonElement>('[aria-label="Hide terminal list"]')!;
      const railRow = dialog.querySelector<HTMLButtonElement>(
        '[data-terminal-row="t1"] > button[aria-keyshortcuts="F2"]',
      )!;
      railRow.focus();
      toggle.click();
      flushSync();
      expect(document.activeElement).toBe(toggle);
      expect(toggle.getAttribute("aria-label")).toBe("Show terminal list");
      expect(dialog.getAttribute("data-rail-collapsed")).toBe("true");
      const departing = dialog.querySelector<HTMLElement>(
        '[role="group"][aria-label="Terminals"]',
      )?.parentElement;
      expect(departing?.hasAttribute("inert")).toBe(true);

      anims.forEach((a) => (a.currentTime = 80));
      toggle.click();
      flushSync();
      expect(departing?.hasAttribute("inert")).toBe(false);
      expect(anims.slice(0, 4).every((a) => a.cancelled)).toBe(true);
      must(anims[4], "reversal animation").onfinish?.();
      flushSync();
      expect(dialog.getAttribute("data-rail-gliding")).toBeNull();
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

  it("requires two-step confirm to stop", async () => {
    const scoped = openDialog(false, "t1", {
      local: [term("t1", { title: "idle" }), term("t2", { title: "build" })],
    });
    const stopBtn = scoped.dialog.querySelector<HTMLButtonElement>('[aria-label="Stop idle"]')!;
    stopBtn.click();
    expect(scoped.stop).not.toHaveBeenCalled();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    expect(stopBtn.textContent).not.toBe("Confirm stop");
    stopBtn.click();
    flushSync();
    stopBtn.click();
    await Promise.resolve();
    expect(scoped.stop).toHaveBeenCalledExactlyOnceWith("t1");
    expect(scoped.activeId()).toBe("t2");
  });

  it("lists this thread's terminals first by short live title and keeps the full title in the pane header", () => {
    const { dialog } = openDialog(false, "t1", {
      local: [term("t1", { title: "~/Code/horizon/stream-cache" })],
      other: [
        term("t2", { title: "sleep 20", cwd: "/elsewhere" }),
        term("srv_gpu:t3", { title: "~", cwd: "/srv" }),
      ],
      keyHostLabelFor: (id) => (id.startsWith("srv_gpu:") ? "GPU Box" : null),
    });
    const list = dialog.querySelector<HTMLElement>('[role="group"][aria-label="Terminals"]')!;
    const buttons = [...list.querySelectorAll<HTMLButtonElement>('button[aria-keyshortcuts="F2"]')];
    expect(buttons.map((row) => row.textContent)).toEqual(["stream-cache", "sleep 20", "~"]);
    const remoteRow = list.querySelector('[data-terminal-row="srv_gpu:t3"]')!;
    expect(remoteRow.querySelector("[data-terminal-host]")?.textContent).toBe("GPU Box");
    const remoteMetaId = buttons[2]?.getAttribute("aria-describedby");
    expect(remoteMetaId && document.getElementById(remoteMetaId)?.textContent).toContain("GPU Box");
    expect(list.textContent).not.toContain("Other");
    expect(dialog.textContent).toContain("~/Code/horizon/stream-cache");
    expect(dialog.textContent).not.toContain(SCOPE.cwd);
  });

  it.each([false, true])(
    "renders quiet line-2 remote host with alias and avoids rail pills while keeping host visible when armed (phone: %s)",
    (mobile) => {
      const id = "srv_gpu:one";
      const { dialog } = openDialog(false, id, {
        isMobile: mobile,
        local: [term(id, { title: "zsh", name: "~/worker-service" })],
        keyHostLabelFor: () => "GPU Box",
      });
      if (mobile)
        dialog
          .querySelector<HTMLButtonElement>('[aria-haspopup="menu"][aria-keyshortcuts="F2"]')!
          .click();
      flushSync();
      const row = dialog.querySelector("[data-terminal-row]")!;
      expect(row.textContent).toContain("~/worker-service");
      expect(row.querySelector("[data-terminal-host]")?.textContent).toBe("GPU Box");
      expect(row.querySelector("[data-host-tag]")).toBeNull();
      expect(dialog.querySelectorAll("[data-host-tag]")).toHaveLength(mobile ? 1 : 0);

      const stopBtn = row.querySelector<HTMLButtonElement>(`[data-arm="${id}"]`)!;
      stopBtn.click();
      flushSync();
      expect(stopBtn.textContent).toBe("Confirm stop");
      expect(row.querySelector("[data-terminal-host]")?.textContent).toBe("GPU Box");
    },
  );

  it("shows the remote HostTag in the desktop pane header once the rail is collapsed", () => {
    const id = "srv_gpu:one";
    const { dialog } = openDialog(false, id, {
      isMobile: false,
      local: [term(id, { title: "zsh", name: "~/worker-service" })],
      keyHostLabelFor: () => "GPU Box",
    });
    expect(dialog.querySelectorAll("[data-host-tag]")).toHaveLength(0);
    expect(dialog.querySelector("[data-terminal-host]")?.textContent).toBe("GPU Box");
    dialog.querySelector<HTMLButtonElement>('button[aria-label="Hide terminal list"]')!.click();
    flushSync();
    expect(dialog.querySelectorAll("[data-host-tag]")).toHaveLength(1);
    expect(dialog.querySelector("[data-host-tag]")?.textContent).toBe("GPU Box");
  });

  it("navigates context menu with keyboard, returns focus on Escape, renames via NameDialog, and retains focus on arrow nav", async () => {
    const { dialog, rename, onClose } = openDialog(false, "t1", {
      local: [term("t1", { title: "one" }), term("t2", { title: "two" })],
    });
    const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('button[aria-keyshortcuts="F2"]')];
    const firstTab = must(tabs[0], "first tab");
    firstTab.focus();
    paneAutofocusCalls.length = 0;
    firstTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    flushSync();
    expect(document.activeElement).toBe(tabs[1]);
    expect(paneAutofocusCalls).toEqual([{ terminalId: "t2", autofocus: false }]);

    firstTab.focus();
    firstTab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    flushSync();
    await frame();
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    press("ArrowDown");
    flushSync();
    press("Escape");
    flushSync();
    expect(document.activeElement).toBe(firstTab);

    firstTab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    flushSync();
    await frame();
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((el) => el.textContent?.includes("Rename"))!
      .click();
    flushSync();
    const nameDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Rename terminal"]',
    )!;
    expect(nameDialog).not.toBeNull();
    expect(dialog.querySelector("input")).toBeNull();
    expect(nameDialog.querySelector<HTMLInputElement>("input")!.value).toBe("one");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="Rename terminal"]')).toBeNull(),
    );
    expect(onClose).not.toHaveBeenCalled();

    firstTab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    flushSync();
    const renameDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Rename terminal"]',
    )!;
    const input = renameDialog.querySelector<HTMLInputElement>("input")!;
    input.value = "server";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    renameDialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="Rename terminal"]')).toBeNull(),
    );
    expect(rename).toHaveBeenCalledExactlyOnceWith("t1", "server");
  });

  it("opens terminal context menus with instantOpen and closes on confirmed stop even on immediate removal", () => {
    vi.useFakeTimers();
    try {
      const { dialog } = openDialog(false, "t1", {
        local: [term("t1", { title: "one" }), term("t2", { title: "two" })],
      });
      const row = dialog.querySelector<HTMLElement>('[data-terminal-row="t1"]')!;
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 40,
          clientY: 40,
        }),
      );
      flushSync();
      const pop = document.querySelector<HTMLElement>(
        '[data-popover][aria-label="Terminal actions"]',
      )!;
      expect(pop.hasAttribute("data-instant-open")).toBe(true);

      const stopBtn = [...pop.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) =>
        el.textContent?.includes("Stop terminal"),
      )!;
      stopBtn.click();
      flushSync();
      expect(stopBtn.textContent).toContain("Confirm stop");
      stopBtn.click();
      flushSync();
      expect(pop.dataset.state).toBe("closed");
    } finally {
      dispose?.();
      dispose = null;
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
  });

  it("keeps NameDialog open and surfaces store.rename errors inside the dialog banner", async () => {
    const { dialog, actionError } = openDialog(false, "t1", {
      local: [term("t1", { title: "one" })],
      rename: async (_id, _title, setError) => {
        setError("Terminal not found");
        return false;
      },
    });
    const tab = dialog.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="F2"]')!;
    tab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    flushSync();
    const renameDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Rename terminal"]',
    )!;
    const input = renameDialog.querySelector<HTMLInputElement>("input")!;
    input.value = "logs";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    renameDialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await vi.waitFor(() => expect(renameDialog.textContent).toContain("Terminal not found"));
    expect(document.querySelector('[role="dialog"][aria-label="Rename terminal"]')).not.toBeNull();
    expect(actionError()).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    [...renameDialog.querySelectorAll<HTMLButtonElement>("button")]
      .find((el) => el.textContent === "Discard")!
      .click();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="Rename terminal"]')).toBeNull(),
    );
  });

  it("restores focus to the terminal textarea or row instead of document.body after double-click rename", async () => {
    const { dialog } = openDialog(false, "t1", { local: [term("t1", { title: "one" })] });
    const row = dialog.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="F2"]')!;
    const paneBody = dialog.querySelector<HTMLElement>('[role="group"][aria-label="Terminals"]')
      ?.parentElement?.nextElementSibling?.lastElementChild as HTMLElement;
    const shadowHost = document.createElement("div");
    shadowHost.setAttribute("data-shadow-focus", "");
    shadowHost.tabIndex = -1;
    const root = shadowHost.attachShadow({ mode: "open" });
    const textarea = document.createElement("textarea");
    textarea.className = "xterm-helper-textarea";
    root.append(textarea);
    const offsetDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? (this.parentElement ?? shadowHost) : null;
      },
    });
    try {
      paneBody.append(shadowHost);
      textarea.focus();
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      flushSync();
      const renameDialog = document.querySelector<HTMLElement>(
        '[role="dialog"][aria-label="Rename terminal"]',
      )!;
      const input = renameDialog.querySelector<HTMLInputElement>("input")!;
      await frame();
      expect(document.activeElement).toBe(input);
      renameDialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
      await vi.waitFor(() =>
        expect(document.querySelector('[role="dialog"][aria-label="Rename terminal"]')).toBeNull(),
      );
      await frame();
      expect(root.activeElement).toBe(textarea);
    } finally {
      shadowHost.remove();
      if (offsetDesc) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetDesc);
    }
  });

  it("keeps focus on a row when other terminals join the list and falls back to a usable terminal control when deleted", async () => {
    const offsetDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? this.parentElement : null;
      },
    });
    try {
      const { dialog, setLocal, setOther, setActive } = openDialog(false, "t1", {
        local: [term("t1", { title: "one" })],
      });
      const initialBtn = dialog.querySelector<HTMLButtonElement>('[data-focus-key="terminal:t1"]')!;
      initialBtn.focus();
      initialBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
      flushSync();
      const renameDialog = () =>
        document.querySelector<HTMLElement>('[role="dialog"][aria-label="Rename terminal"]');
      await frame();
      expect(document.activeElement).toBe(renameDialog()!.querySelector("input"));
      setOther([term("t_other", { title: "other", cwd: "/other/dir" })]);
      flushSync();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await vi.waitFor(() => expect(renameDialog()).toBeNull());
      await frame();
      expect(document.activeElement).toBe(initialBtn);

      initialBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
      flushSync();
      await frame();
      expect(document.activeElement).toBe(renameDialog()!.querySelector("input"));
      setLocal([]);
      setOther([]);
      setActive(null);
      flushSync();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await vi.waitFor(() => expect(renameDialog()).toBeNull());
      await frame();
      await vi.waitFor(() => {
        expect(document.activeElement).not.toBe(document.body);
        expect(dialog.contains(document.activeElement)).toBe(true);
      });
    } finally {
      if (offsetDesc) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetDesc);
    }
  });

  it("opens the picker from + with this thread first, starts there on Enter, and closes on a second press or Escape", async () => {
    const { dialog, create } = openDialog(false, "t1", { local: [term("t1", { title: "dev" })] });
    const plus = createButton(dialog);
    plus.focus();
    plus.click();
    flushSync();
    await frame();
    expect(plus.getAttribute("aria-expanded")).toBe("true");
    expect(pickerRows().map((row) => row.textContent)).toEqual([
      "lawful-ligerren",
      "calm-owlatlas",
      "Home~",
    ]);
    expect(document.activeElement).toBe(pickerRows()[0]);
    press("Escape");
    flushSync();
    expect(document.activeElement).toBe(plus);
    expect(plus.getAttribute("aria-expanded")).toBe("false");

    plus.click();
    flushSync();
    plus.click();
    flushSync();
    expect(picker()).toBeNull();
    expect(create).not.toHaveBeenCalled();
    plus.click();
    flushSync();
    must(pickerRows()[0], "first picker row").click();
    flushSync();
    expect(create).toHaveBeenCalledExactlyOnceWith(SCOPE);
    expect(picker()).toBeNull();
  });

  it("closes the picker when pressing + first moves focus out of it", async () => {
    const { dialog } = openDialog(false, "t1", { local: [term("t1", { title: "dev" })] });
    const plus = createButton(dialog);
    const click = () => plus.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    click();
    flushSync();
    await frame();
    expect(document.activeElement).toBe(pickerRows()[0]);
    plus.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    flushSync();
    dialog.focus();
    flushSync();
    expect(picker()).toBeNull();
    click();
    flushSync();
    expect(picker()).toBeNull();
    plus.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    flushSync();
    click();
    flushSync();
    expect(picker()).not.toBeNull();
  });

  it("keeps one + when the list is hidden, and closes the picker when the list toggles", () => {
    const { dialog } = openDialog(false, "t1", { local: [term("t1", { title: "dev" })] });
    createButton(dialog).click();
    flushSync();
    expect(picker()).not.toBeNull();
    dialog.querySelector<HTMLButtonElement>('[aria-label="Hide terminal list"]')!.click();
    flushSync();
    expect(picker()).toBeNull();
    expect(createButtons(dialog)).toHaveLength(1);
    createButton(dialog).click();
    flushSync();
    expect(createButton(dialog).getAttribute("aria-expanded")).toBe("true");
    expect(pickerRows()[0]?.textContent).toContain("lawful-liger");
  });

  it("names the thread's location in the empty state and starts there in one press", () => {
    const { dialog, create } = openDialog(false, null);
    expect(create).not.toHaveBeenCalled();
    expect(emptyCreate(dialog).textContent).toBe("New terminal in lawful-liger");
    emptyCreate(dialog).click();
    flushSync();
    expect(create).toHaveBeenCalledExactlyOnceWith(SCOPE);
    expect(picker()).toBeNull();
  });

  it("opens the picker from the empty state when the thread's host is offline, without marking + as open", () => {
    const { dialog, create } = openDialog(false, null, {
      scope: { ...SCOPE, hostId: "srv_gpu" },
      locationsFor: (serverId) => ({
        current: serverId ? HERE : null,
        worktrees: [place(OWL_SCOPE, "calm-owl")],
        home: HOME,
      }),
    });
    expect(emptyCreate(dialog).textContent).toBe("New terminal");
    emptyCreate(dialog).click();
    flushSync();
    expect(create).not.toHaveBeenCalled();
    expect(emptyCreate(dialog).getAttribute("aria-expanded")).toBe("true");
    expect(createButton(dialog).getAttribute("aria-expanded")).toBe("false");
    expect(pickerRows().map((row) => row.textContent)).toEqual(["calm-owl", "Home~"]);
  });

  it("starts in the only location without a picker, unless another host is online", () => {
    const only = () => ({ current: null, worktrees: [], home: HOME });
    const single = openDialog(false, null, { locationsFor: only });
    createButton(single.dialog).click();
    flushSync();
    emptyCreate(single.dialog).click();
    flushSync();
    expect(single.create.mock.calls).toEqual([[HOME.scope], [HOME.scope]]);
    expect(picker()).toBeNull();
    dispose?.();

    const multi = openDialog(false, null, {
      locationsFor: only,
      onlineHosts: buildHostOptions({
        primaryLabel: "Mac Studio",
        remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
      }),
    });
    createButton(multi.dialog).click();
    flushSync();
    expect(multi.create).not.toHaveBeenCalled();
    expect(picker()).not.toBeNull();
  });

  it("hides This thread on another host without closing the picker, and starts the terminal on that host", () => {
    const gpuScope: TerminalScope = {
      locationId: "srv_gpu:wks_app",
      cwd: "/srv/app",
      hostId: "srv_gpu",
    };
    const { dialog, create } = openDialog(false, "t1", {
      local: [term("t1", { title: "dev" })],
      onlineHosts: buildHostOptions({
        primaryLabel: "Mac Studio",
        remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
      }),
      locationsFor: (serverId) => ({
        current: serverId ? null : HERE,
        worktrees: serverId ? [place(gpuScope, "gpu-app")] : [],
        home: null,
      }),
    });
    createButton(dialog).click();
    flushSync();
    const radio = (name: string) =>
      [
        ...(picker()?.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]') ??
          []),
      ].find((el) => el.textContent?.includes(name))!;
    expect(picker()!.textContent).toContain("This thread");
    radio("GPU Box").click();
    flushSync();
    expect(radio("GPU Box").getAttribute("aria-checked")).toBe("true");
    expect(picker()!.textContent).not.toContain("This thread");
    pickerRows()
      .find((el) => el.textContent?.includes("gpu-app"))!
      .click();
    flushSync();
    expect(create).toHaveBeenCalledWith(gpuScope);
  });

  it("closes the picker and returns focus to + when the picked host goes offline or the dialog background is pressed", async () => {
    const gpuScope: TerminalScope = {
      locationId: "srv_gpu:wks_app",
      cwd: "/srv/app",
      hostId: "srv_gpu",
    };
    const { dialog, create, setOnlineHosts } = openDialog(false, "t1", {
      local: [term("t1", { title: "dev" })],
      scope: gpuScope,
      onlineHosts: buildHostOptions({
        primaryLabel: "Mac Studio",
        remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
      }),
      locationsFor: (serverId) => ({
        current: serverId ? place(gpuScope, "gpu-app") : null,
        worktrees: [],
        home: HOME,
      }),
    });
    expect(dialog.getAttribute("data-host-id")).toBe("");
    const plus = createButton(dialog);
    const openPicker = async () => {
      plus.focus();
      plus.click();
      await frame();
      expect(document.activeElement).toBe(pickerRows()[0]);
    };
    await openPicker();
    dialog.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    flushSync();
    dialog.focus();
    flushSync();
    expect(picker()).toBeNull();
    await frame();
    expect(document.activeElement).toBe(plus);

    await openPicker();
    setOnlineHosts([]);
    flushSync();
    expect(picker()).toBeNull();
    await frame();
    expect(document.activeElement).toBe(plus);
    expect(create).not.toHaveBeenCalled();
  });

  it("focuses the host switch when the picked host has no locations", async () => {
    const { dialog } = openDialog(false, "t1", {
      local: [term("t1", { title: "dev" })],
      onlineHosts: buildHostOptions({
        primaryLabel: "Mac Studio",
        remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
      }),
      locationsFor: () => ({ current: null, worktrees: [], home: null }),
    });
    createButton(dialog).click();
    flushSync();
    await frame();
    expect(picker()?.textContent).toContain("No locations");
    expect(document.activeElement?.getAttribute("role")).toBe("radio");
    expect(document.activeElement?.textContent).toContain("Mac Studio");
  });

  it("moves focus into the picker for a keyboard on a touch tablet but not for a tap", async () => {
    stubMatchMedia((query) => query === "(pointer: coarse)");
    const { dialog } = openDialog(false, "t1", { local: [term("t1", { title: "dev" })] });
    const trigger = createButton(dialog);
    const activate = async (detail: number) => {
      trigger.focus();
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
      await frame();
    };
    await activate(1);
    expect(picker()).not.toBeNull();
    expect(document.activeElement).toBe(trigger);
    await activate(1);
    await activate(0);
    expect(document.activeElement).toBe(pickerRows()[0]);
  });

  it("reads client after await without creating computations outside a root", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    openDialog(false, "t1", { local: [term("t1")] });
    await Promise.resolve();
    expect(paneProps.at(-1)?.client).toBeNull();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("createRoot");
    warn.mockRestore();
  });
});

describe("TerminalDialog phone switcher", () => {
  beforeAll(loadPanel);

  const three = () => [
    term("t1", { title: "one" }),
    term("t2", { title: "two" }),
    term("t3", { title: "three" }),
  ];
  const switcherButton = (dialog: HTMLElement) =>
    dialog.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  const menu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="Terminals"]');

  it("moves through terminals with arrow keys, returns focus on Escape, and focuses the picked terminal", async () => {
    const { dialog, activeId } = openDialog(false, "t1", { isMobile: true, local: three() });
    expect(dialog.querySelector('[role="group"][aria-label="Terminals"]')).toBeNull();
    const trigger = switcherButton(dialog);
    expect(trigger.textContent).toContain("3");
    expect(trigger.dataset.tooltip).toBe("one");
    expect(trigger.dataset.tooltipOverflow).toBe("true");
    trigger.focus();
    trigger.click();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await frame();
    const current = menu()!.querySelector<HTMLElement>(
      '[role="menuitemradio"][aria-checked="true"]',
    )!;
    expect(current.textContent).toContain("one");
    expect(document.activeElement).toBe(current);

    press("ArrowDown");
    flushSync();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Stop one");
    press("ArrowDown");
    flushSync();
    expect(document.activeElement?.textContent).toContain("two");
    press("Escape");
    flushSync();
    expect(menu()?.getAttribute("data-state")).not.toBe("open");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    flushSync();
    await frame();
    press("ArrowUp");
    flushSync();
    expect(document.activeElement?.textContent).toContain("three");
    paneAutofocusCalls.length = 0;
    (document.activeElement as HTMLButtonElement).click();
    flushSync();
    expect(activeId()).toBe("t3");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(paneAutofocusCalls).toEqual([{ terminalId: "t3", autofocus: true }]);
  });

  it("renames when the current row is tapped and stops it after a two-tap confirm", async () => {
    const { dialog, store, stop, activeId, setActive, setLocal } = openDialog(false, "t1", {
      isMobile: true,
      local: three(),
    });
    const trigger = switcherButton(dialog);
    trigger.click();
    flushSync();
    await frame();
    const row = menu()!.querySelector<HTMLElement>('[data-focus-key="terminal:t2"]')!;
    const rename = vi.fn(async () => true);
    store.rename = rename;
    setActive("t2");
    setLocal([term("t1"), term("t2", { title: "updated" }), term("t3")]);
    flushSync();
    expect(row.isConnected).toBe(true);
    expect(menu()!.querySelectorAll("[data-arm]")).toHaveLength(1);
    const tap = (el: HTMLElement) => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      el.dispatchEvent(down);
      el.click();
    };
    tap(row);
    flushSync();
    const renameDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Rename terminal"]',
    )!;
    expect(renameDialog.querySelector<HTMLInputElement>("input")!.value).toBe("updated");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const input = renameDialog.querySelector<HTMLInputElement>("input")!;
    input.value = "server";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    renameDialog.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="Rename terminal"]')).toBeNull(),
    );
    expect(rename).toHaveBeenCalledExactlyOnceWith("t2", "server");

    trigger.click();
    flushSync();
    await frame();
    const stopButton = () => menu()!.querySelector<HTMLButtonElement>("[data-arm]")!;
    stopButton().focus();
    stopButton().click();
    flushSync();
    expect(stop).not.toHaveBeenCalled();
    expect(stopButton().getAttribute("aria-label")).toBe(
      "Confirm stop updated, ends running processes",
    );
    stopButton().click();
    flushSync();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledExactlyOnceWith("t2"));
    expect(activeId()).toBe("t1");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(trigger.textContent).toContain("2");
  });

  it("snaps only the changed terminal menu rows for two frames", async () => {
    const { dialog, setActive } = openDialog(false, "t1", { isMobile: true, local: three() });
    switcherButton(dialog).click();
    flushSync();
    await frame();
    const snapped = () =>
      [...menu()!.querySelectorAll<HTMLElement>("[data-selection-snap]")].map(
        (row) => row.dataset.terminalRow,
      );
    expect(snapped()).toEqual([]);
    setActive("t2");
    flushSync();
    expect(snapped()).toEqual(["t1", "t2"]);
    await frame();
    expect(snapped()).toEqual(["t1", "t2"]);
    await frame();
    expect(snapped()).toEqual([]);
  });

  it("selects with the current action after a retained row loses selection", async () => {
    const { dialog, store, setActive } = openDialog(false, "t1", {
      isMobile: true,
      local: three(),
    });
    switcherButton(dialog).click();
    flushSync();
    await frame();
    const row = menu()!.querySelector<HTMLElement>('[data-focus-key="terminal:t1"]')!;
    const select = vi.fn();
    store.select = select;
    setActive("t2");
    flushSync();
    expect(row.isConnected).toBe(true);
    row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    flushSync();
    row.click();
    flushSync();
    expect(select).toHaveBeenCalledExactlyOnceWith("t1");
  });

  it("keeps focus on a mouse-opened switcher until arrows enter the list", async () => {
    const { dialog } = openDialog(false, "t2", { isMobile: true, local: three() });
    const trigger = switcherButton(dialog);
    const pointerClick = () =>
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    trigger.focus();
    pointerClick();
    await frame();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(trigger);
    expect(menu()?.closest("[data-popover]")?.getAttribute("data-pointer-open")).toBe("true");
    pointerClick();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    pointerClick();
    await frame();
    press("ArrowDown");
    flushSync();
    expect(menu()?.closest("[data-popover]")?.getAttribute("data-pointer-open")).toBeNull();
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement?.textContent).toContain("two");

    trigger.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    flushSync();
    trigger.focus();
    pointerClick();
    flushSync();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    await frame();
    expect(menu()?.closest("[data-popover]")?.getAttribute("data-pointer-open")).toBeNull();
  });

  it("focuses a keyboard-picked terminal on touch phones but not a tapped one", async () => {
    stubMatchMedia((query) => query === "(pointer: coarse)");
    const { dialog, activeId } = openDialog(false, "t1", { isMobile: true, local: three() });
    const trigger = switcherButton(dialog);
    const pick = async (title: string, detail: number) => {
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
      await frame();
      [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
        .find((el) => el.textContent?.includes(title))!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    };
    paneAutofocusCalls.length = 0;
    await pick("three", 0);
    expect(activeId()).toBe("t3");
    expect(paneAutofocusCalls).toEqual([{ terminalId: "t3", autofocus: true }]);
    paneAutofocusCalls.length = 0;
    await pick("one", 1);
    expect(activeId()).toBe("t1");
    expect(paneAutofocusCalls).toEqual([{ terminalId: "t1", autofocus: false }]);
  });

  it("creates from the + beside the switcher or the empty title, and never from the switcher or sign-in", () => {
    const empty = openDialog(false, null, { isMobile: true });
    expect(createButtons(empty.dialog)).toHaveLength(1);
    createButton(empty.dialog).click();
    flushSync();
    expect(picker()!.textContent).toContain("This thread");
    empty.setLocal(three());
    flushSync();
    expect(createButton(empty.dialog).getAttribute("aria-expanded")).toBe("true");
    must(pickerRows()[1], "second picker row").click();
    flushSync();
    expect(empty.create).toHaveBeenCalledExactlyOnceWith(OWL_SCOPE);
    dispose?.();

    const listed = openDialog(false, "t1", { isMobile: true, local: three() });
    expect(createButtons(listed.dialog)).toHaveLength(1);
    switcherButton(listed.dialog).click();
    flushSync();
    expect(menu()!.querySelectorAll('[role="menuitemradio"]')).toHaveLength(3);
    expect(menu()!.textContent).not.toContain("New terminal");
    dispose?.();

    expect(createButtons(openDialog(true, "t1", { isMobile: true }).dialog)).toHaveLength(0);
  });

  it("drops the count for a single terminal and guards F2 rename against modifiers, repeat, IME, and defaultPrevented", () => {
    const dispatchGuarded = (target: HTMLElement) => {
      for (const init of [
        { key: "F2", metaKey: true },
        { key: "F2", ctrlKey: true },
        { key: "F2", altKey: true },
        { key: "F2", shiftKey: true },
        { key: "F2", repeat: true },
        { key: "F2", isComposing: true },
      ]) {
        const ev = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
        target.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(false);
      }
      const ime = new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true });
      Object.defineProperty(ime, "keyCode", { value: 229 });
      target.dispatchEvent(ime);
      expect(ime.defaultPrevented).toBe(false);

      const prevented = new KeyboardEvent("keydown", {
        key: "F2",
        bubbles: true,
        cancelable: true,
      });
      prevented.preventDefault();
      target.dispatchEvent(prevented);
      expect(document.querySelector('[role="dialog"][aria-label="Rename terminal"]')).toBeNull();
    };

    const desktop = openDialog(false, "t1", {
      isMobile: false,
      local: [term("t1", { title: "solo" })],
    });
    const railRow = desktop.dialog.querySelector<HTMLButtonElement>(
      '[data-terminal-row="t1"] > button[aria-keyshortcuts="F2"]',
    )!;
    dispatchGuarded(railRow);
    dispose?.();
    dispose = null;

    const { dialog } = openDialog(false, "t1", {
      isMobile: true,
      local: [term("t1", { title: "solo" })],
    });
    const trigger = switcherButton(dialog);
    expect(trigger.getAttribute("aria-label")).toBe("solo, terminal menu");
    dispatchGuarded(trigger);
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }),
    );
    flushSync();
    const renameDialog = document.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Rename terminal"]',
    )!;
    expect(renameDialog.querySelector<HTMLInputElement>("input")!.value).toBe("solo");
  });

  it("moves focus to active rail row, + button when collapsed, switcher on mobile, or close in sign-in without closing on Ctrl+Shift+Escape, and preserves switcher autofocusOrigin + stop arm announcement", async () => {
    const split = openDialog(false, "t2", { local: three() });
    const activeRow = split.dialog.querySelector<HTMLButtonElement>(
      '[data-terminal-row="t2"] > button[aria-keyshortcuts="F2"]',
    )!;
    paneProps.at(-1)!.onExitFocus?.();
    expect(document.activeElement).toBe(activeRow);
    expect(split.onClose).not.toHaveBeenCalled();

    const stopBtn = split.dialog.querySelector<HTMLButtonElement>('[aria-label="Stop two"]')!;
    stopBtn.click();
    flushSync();
    expect(document.body.querySelector("[data-live-announce]")?.textContent).toBe("Confirm stop");
    expect(press("Escape")).toBe(false);
    flushSync();
    expect(document.body.querySelector("[data-live-announce]")?.textContent).toBe("");

    split.dialog.querySelector<HTMLButtonElement>('[aria-label="Hide terminal list"]')!.click();
    flushSync();
    paneProps.at(-1)!.onExitFocus?.();
    expect(document.activeElement).toBe(createButton(split.dialog));
    expect(split.onClose).not.toHaveBeenCalled();
    dispose?.();

    const mobile = openDialog(false, "t1", { isMobile: true, local: three() });
    const trigger = switcherButton(mobile.dialog);
    paneProps.at(-1)!.onExitFocus?.();
    expect(document.activeElement).toBe(trigger);
    expect(mobile.onClose).not.toHaveBeenCalled();

    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flushSync();
    await frame();
    press("ArrowDown");
    flushSync();
    const targetOption = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (el) => el.textContent?.includes("two"),
    )!;
    targetOption.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    expect(paneProps.at(-1)!.autofocusOrigin).toBe(trigger);
    dispose?.();

    const signIn = openDialog(true, "t1");
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(signIn.onClose).not.toHaveBeenCalled();
    paneProps.at(-1)!.onExitFocus?.();
    expect(document.activeElement).toBe(
      signIn.dialog.querySelector<HTMLButtonElement>('button[aria-label="Close sign-in"]'),
    );
  });

  it("anchors keyboard contextmenu on a terminal rail row to the row rect and restores focus on Escape", async () => {
    const { dialog } = openDialog(false, "t1", { local: three() });
    const rowBtn = dialog.querySelector<HTMLButtonElement>(
      '[data-terminal-row="t2"] > button[aria-keyshortcuts="F2"]',
    )!;
    const rectSpy = vi.spyOn(rowBtn, "getBoundingClientRect").mockReturnValue({
      left: 120,
      top: 240,
      right: 320,
      bottom: 276,
      width: 200,
      height: 36,
      x: 120,
      y: 240,
      toJSON: () => {},
    });
    rowBtn.focus();

    rowBtn.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 0,
        clientY: 0,
        button: 0,
      }),
    );
    flushSync();
    await frame();

    const actionsMenu = document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Terminal actions"]',
    )!;
    expect(actionsMenu).not.toBeNull();
    expect(rectSpy).toHaveBeenCalled();
    expect(Number.parseFloat(actionsMenu.style.left)).toBeGreaterThanOrEqual(120);
    expect(Number.parseFloat(actionsMenu.style.top)).toBeGreaterThanOrEqual(240);
    expect(document.activeElement).toBe(actionsMenu.querySelector('[role="menuitem"]'));

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(
      document.querySelector<HTMLElement>('[role="menu"][aria-label="Terminal actions"]'),
    ).toBeNull();
    expect(document.activeElement).toBe(rowBtn);
  });

  it("falls back to first rail row when activeId is null, keeps StopButtons out of Tab order with ArrowRight/ArrowLeft roving, and navigates from activeElement", () => {
    const { dialog, activeId } = openDialog(false, null, { local: three() });
    const rows = [
      ...dialog.querySelectorAll<HTMLButtonElement>(
        '[data-terminal-row] > button[aria-keyshortcuts="F2"]',
      ),
    ];
    const stops = [...dialog.querySelectorAll<HTMLButtonElement>("[data-terminal-row] [data-arm]")];
    expect(rows.map((el) => el.tabIndex)).toEqual([0, -1, -1]);
    expect(stops.every((el) => el.tabIndex === -1)).toBe(true);

    const row1 = must(rows[1], "row 1");
    const row2 = must(rows[2], "row 2");
    const stop2 = must(stops[2], "stop 2");
    const tip = vi.spyOn(terminals, "terminalTooltipParts");
    const untouched = vi.spyOn(row1, "nodeName", "get");
    row1.focus();
    row1.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(activeId()).toBe("t3");
    expect(document.activeElement).toBe(row2);
    expect(tip).not.toHaveBeenCalled();
    tip.mockRestore();
    expect(untouched).not.toHaveBeenCalled();
    untouched.mockRestore();

    row2.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(stop2);

    stop2.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(row2);
  });

  it("roves TerminalKeybar horizontally with ArrowRight/ArrowLeft/Home/End while preserving PasteField text-editing keys", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const keybarState = createKeybarState();
    const unmount = render(
      () => (
        <TerminalKeybar
          state={keybarState}
          disabled={false}
          onKey={() => {}}
          onPaste={() => {}}
          onDone={() => {}}
        />
      ),
      host,
    );
    await Promise.resolve();
    const toolbar = host.querySelector<HTMLElement>('[role="toolbar"]')!;
    const buttons = [...toolbar.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    const firstBtn = must(buttons[0], "first keybar button");
    const secondBtn = must(buttons[1], "second keybar button");
    expect(firstBtn.tabIndex).toBe(0);

    firstBtn.focus();
    firstBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(secondBtn);
    expect(buttons.map((b) => b.tabIndex)).toEqual(buttons.map((_, i) => (i === 1 ? 0 : -1)));

    secondBtn.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(buttons.at(-1));

    buttons.at(-1)!.click();
    flushSync();
    const pasteArea = host.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Text to paste"]',
    )!;
    expect(pasteArea).not.toBeNull();
    pasteArea.focus();
    const arrowLeft = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      bubbles: true,
      cancelable: true,
    });
    pasteArea.dispatchEvent(arrowLeft);
    expect(arrowLeft.defaultPrevented).toBe(false);
    unmount();
    host.remove();
  });

  it("ignores IME keyCode 229 arrow keys in the terminal rail", () => {
    const { dialog, activeId } = openDialog(false, "t1", {
      local: [term("t1", { title: "one" }), term("t2", { title: "two" })],
    });
    const firstTab = dialog.querySelector<HTMLButtonElement>(
      '[data-terminal-row="t1"] > button[aria-keyshortcuts]',
    )!;
    firstTab.focus();
    const imeDown = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeDown, "keyCode", { value: 229 });
    firstTab.dispatchEvent(imeDown);
    expect(imeDown.defaultPrevented).toBe(false);
    expect(activeId()).toBe("t1");
  });

  it("latches held Enter across New terminal opener, location pick, and Stop-last-terminal focus transfer", async () => {
    const { dialog, create, stop } = openDialog(false, "t1", {
      local: [term("t1", { title: "solo" })],
    });
    const plus = createButton(dialog);
    plus.focus();
    plus.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    await frame();

    const firstRow = must(pickerRows()[0], "first picker row");
    expect(document.activeElement).toBe(firstRow);
    const repeatOnLocation = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    firstRow.dispatchEvent(repeatOnLocation);
    expect(repeatOnLocation.defaultPrevented).toBe(true);
    expect(create).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    flushSync();
    firstRow.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    expect(create).toHaveBeenCalledExactlyOnceWith(SCOPE);

    const repeatAfterPick = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    dialog.dispatchEvent(repeatAfterPick);
    expect(repeatAfterPick.defaultPrevented).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    flushSync();

    const stopBtn = dialog.querySelector<HTMLButtonElement>('[aria-label="Stop solo"]')!;
    stopBtn.focus();
    stopBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();
    stopBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    await Promise.resolve();
    await Promise.resolve();
    expect(stop).toHaveBeenCalledExactlyOnceWith("t1");
    expect(document.activeElement).toBe(createButton(dialog));

    const repeatOnCreate = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    createButton(dialog).dispatchEvent(repeatOnCreate);
    expect(repeatOnCreate.defaultPrevented).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });

  it.each([true, false])(
    "keeps the mobile exit hint unmounted during keyboard focus (coarse pointer: %s)",
    (coarse) => {
      stubMatchMedia((query) => coarse && query === "(pointer: coarse)");
      const { dialog } = openDialog(false, "t1", { isMobile: true, local: [term("t1")] });
      const cue = () => dialog.querySelector("[data-terminal-exit-hint]");
      expect(cue()).toBeNull();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      flushSync();
      paneProps.at(-1)!.onFocusChange?.(true);
      flushSync();
      expect(cue()).toBeNull();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
      flushSync();
      expect(cue()).toBeNull();
    },
  );

  it.each([false, true])(
    "shows the coarse-pointer exit cue outside sheets (sign-in: %s)",
    (signIn) => {
      stubMatchMedia((query) => query === "(pointer: coarse)");
      const { dialog } = openDialog(signIn, "t1", { local: [term("t1")] });
      const cue = () => dialog.querySelector<HTMLElement>("[data-terminal-exit-hint]");

      document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      flushSync();
      paneProps.at(-1)!.onFocusChange?.(true);
      flushSync();
      expect(cue()).toBeNull();

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
      flushSync();
      expect(cue()?.getAttribute("data-visible")).toBe("true");
      expect(cue()?.getAttribute("data-always-visible")).toBe("true");

      paneProps.at(-1)!.onFocusChange?.(false);
      flushSync();
      expect(cue()).toBeNull();

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      flushSync();
      paneProps.at(-1)!.onFocusChange?.(true);
      flushSync();
      expect(cue()?.getAttribute("data-visible")).toBe("true");
    },
  );

  it("hands focus to terminal controls and exits via presence when NoticeDismiss closes a focused action error notice", async () => {
    vi.useFakeTimers();
    try {
      const { dialog } = openDialog(false, "t1", {
        local: [term("t1", { title: "dev" })],
        actionError: "Couldn't stop the terminal.",
      });
      const alert = dialog.querySelector<HTMLElement>('[role="alert"]')!;
      const dismissBtn = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss error"]',
      )!;
      dismissBtn.focus();
      dismissBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      await Promise.resolve();

      expect(alert.getAttribute("data-state")).toBe("closed");
      expect(alert.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(
        dialog.querySelector('[data-terminal-row="t1"] > button[aria-keyshortcuts="F2"]'),
      );
      vi.advanceTimersByTime(PRESENCE_EXIT_MS);
      flushSync();
      expect(dialog.querySelector('[role="alert"]')).toBeNull();
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("stacks view and pane notices in one top container without overlap and hands focus across dismissals", async () => {
    vi.useFakeTimers();
    try {
      const { dialog } = openDialog(false, "t1", {
        local: [term("t1", { title: "dev" })],
        actionError: "Couldn't rename this terminal.",
      });
      const dismissExited = vi.fn(() => paneProps.at(-1)!.onPaneNotice?.(null));
      paneProps.at(-1)!.onPaneNotice?.({
        kind: "exited",
        message: "Process exited",
        dismiss: dismissExited,
      });
      flushSync();

      const notices = [...dialog.querySelectorAll<HTMLElement>("[data-floating-notice]")];
      expect(notices).toHaveLength(2);
      expect(notices[0]?.parentElement).toBe(notices[1]?.parentElement);
      expect(notices.map((el) => el.textContent)).toEqual([
        "Couldn't rename this terminal.",
        "Process exited",
      ]);

      const dismissErrorBtn = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss error"]',
      )!;
      const dismissNoticeBtn = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss notice"]',
      )!;
      dismissErrorBtn.focus();
      dismissErrorBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      await Promise.resolve();

      expect(notices[0]?.getAttribute("data-state")).toBe("closed");
      expect(notices[0]?.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(dismissNoticeBtn);

      dismissNoticeBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      await Promise.resolve();
      expect(dismissExited).toHaveBeenCalledTimes(1);
      expect(notices[1]?.getAttribute("data-state")).toBe("closed");
      expect(notices[1]?.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(
        dialog.querySelector('[data-terminal-row="t1"] > button[aria-keyshortcuts="F2"]'),
      );

      vi.advanceTimersByTime(PRESENCE_EXIT_MS);
      flushSync();
      expect(dialog.querySelectorAll("[data-floating-notice]")).toHaveLength(0);
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses local pane and action notices while global connectivity notices hold", () => {
    vi.useFakeTimers();
    try {
      const [suppressed, setSuppressed] = createSignal(false);

      const { dialog } = openDialog(false, "srv_gpu:t1", {
        local: [term("srv_gpu:t1", { title: "train" })],
        actionError: "Transient error",
        suppressLocalNotices: suppressed,
      });

      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("Transient error");

      setSuppressed(true);
      flushSync();
      vi.advanceTimersByTime(PRESENCE_EXIT_MS);
      flushSync();
      expect(dialog.querySelectorAll("[data-floating-notice]")).toHaveLength(0);

      paneProps.at(-1)!.onPaneNotice?.({ kind: "error", message: "Pane unavailable" });
      flushSync();
      expect(dialog.textContent).not.toContain("Pane unavailable");

      setSuppressed(false);
      flushSync();
      expect(dialog.textContent).toContain("Pane unavailable");
      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("Transient error");
    } finally {
      vi.useRealTimers();
    }
  });

  it("swipes actionError and Process exited cleanly without unowned-memo throws and preserves focus handoff", async () => {
    vi.useFakeTimers();
    try {
      const { dialog } = openDialog(false, "t1", {
        local: [term("t1", { title: "dev" })],
        actionError: "Couldn't stop this terminal.",
      });
      const dismissExited = vi.fn(() => paneProps.at(-1)!.onPaneNotice?.(null));
      paneProps.at(-1)!.onPaneNotice?.({
        kind: "exited",
        message: "Process exited",
        dismiss: dismissExited,
      });
      flushSync();

      const swipeUp = (el: HTMLElement) => {
        const down = new Event("pointerdown", { bubbles: true, cancelable: true });
        Object.defineProperties(down, {
          button: { value: 0 },
          pointerId: { value: 1 },
          pointerType: { value: "touch" },
          clientX: { value: 120 },
          clientY: { value: 100 },
        });
        const move = new Event("pointermove", { bubbles: true, cancelable: true });
        Object.defineProperties(move, {
          pointerId: { value: 1 },
          clientX: { value: 120 },
          clientY: { value: 40 },
        });
        const up = new Event("pointerup", { bubbles: true, cancelable: true });
        Object.defineProperties(up, {
          pointerId: { value: 1 },
          clientX: { value: 120 },
          clientY: { value: 40 },
        });
        el.dispatchEvent(down);
        window.dispatchEvent(move);
        window.dispatchEvent(up);
      };

      const notices = [...dialog.querySelectorAll<HTMLElement>("[data-floating-notice]")];
      const errorNotice = must(notices[0], "error notice");
      const exitedNotice = must(notices[1], "exited notice");
      const dismissErrorBtn = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss error"]',
      )!;
      const dismissExitedBtn = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss notice"]',
      )!;

      dismissExitedBtn.focus();
      swipeUp(exitedNotice);
      await Promise.resolve();
      expect(dismissExited).toHaveBeenCalledTimes(1);
      expect(exitedNotice.getAttribute("data-state")).toBe("closed");
      expect(exitedNotice.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(dismissErrorBtn);

      swipeUp(errorNotice);
      await Promise.resolve();
      expect(errorNotice.getAttribute("data-state")).toBe("closed");
      expect(errorNotice.hasAttribute("inert")).toBe(true);
      expect(document.activeElement).toBe(
        dialog.querySelector('[data-terminal-row="t1"] > button[aria-keyshortcuts="F2"]'),
      );

      expect(() => vi.advanceTimersByTime(PRESENCE_EXIT_MS)).not.toThrow();
      flushSync();
      expect(dialog.querySelectorAll("[data-floating-notice]")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains and guards terminal actions when the primary disconnects with the menu open", () => {
    const [connected, setConnected] = createSignal(true);
    const { dialog, create, stop, rename } = openDialog(false, "t1", {
      local: [term("t1", { title: "one" })],
      connected,
      isTerminalOnline: connected,
    });
    const row = dialog.querySelector('[data-terminal-row="t1"]')!;
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    flushSync();
    const actions = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Terminal actions"] [role="menuitem"]',
      ),
    ];
    expect(actions).toHaveLength(2);
    setConnected(false);
    flushSync();
    for (const button of [...actions, createButton(dialog)]) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.dataset.tooltip).toBe(t("errors.common.notConnected"));
      expect(button.disabled).toBe(false);
      button.click();
    }
    expect(create).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    setConnected(true);
    flushSync();
    expect(actions.every((el) => !el.dataset.tooltip && !el.hasAttribute("aria-disabled"))).toBe(
      true,
    );
  });

  it("disables Stop and Rename for a retained offline remote terminal while keeping online terminals actionable", () => {
    const { dialog, stop } = openDialog(false, "srv_gpu:t1", {
      local: [term("local-1", { title: "local" }), term("srv_gpu:t1", { title: "remote" })],
      isTerminalOnline: (id) => !id.startsWith("srv_gpu:"),
    });
    const remoteStop = dialog.querySelector<HTMLButtonElement>('[aria-label="Stop remote"]')!;
    const localStop = dialog.querySelector<HTMLButtonElement>('[aria-label="Stop local"]')!;
    expect(remoteStop.getAttribute("aria-disabled")).toBe("true");
    expect(remoteStop.dataset.tooltip).toBe(t("timeline.workflow.offline"));
    expect(remoteStop.dataset.tooltipDetail).toBeUndefined();
    expect(localStop.getAttribute("aria-disabled")).toBeNull();
    remoteStop.click();
    flushSync();
    remoteStop.click();
    expect(stop).not.toHaveBeenCalled();

    const remoteRow = dialog.querySelector<HTMLElement>('[data-terminal-row="srv_gpu:t1"]')!;
    remoteRow.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    flushSync();
    expect(document.querySelector('[role="menu"][aria-label="Terminal actions"]')).toBeNull();

    remoteRow
      .querySelector<HTMLButtonElement>('button[aria-keyshortcuts="F2"]')!
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    flushSync();
    expect(document.querySelector('[role="dialog"][aria-label="Rename terminal"]')).toBeNull();
    expect(stop).not.toHaveBeenCalled();
  });

  it("restores keyboard exit focus to the header New terminal button after a rail collapse glide", async () => {
    const animations: Array<{
      cancel: () => void;
      finish: () => void;
      onfinish: (() => void) | null;
    }> = [];
    const origAnimate = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = vi.fn(() => {
      const anim = {
        cancel: vi.fn(),
        finish: vi.fn(() => anim.onfinish?.()),
        onfinish: null as (() => void) | null,
      };
      animations.push(anim);
      return anim as unknown as Animation;
    });
    try {
      const { dialog } = openDialog(false, "t1", {
        local: [term("t1", { title: "dev" })],
      });
      const toggleBtn = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Hide terminal list"]',
      )!;
      toggleBtn.click();
      flushSync();
      expect(dialog.querySelectorAll('button[aria-label="New terminal"]').length).toBe(2);
      for (const anim of animations) anim.onfinish?.();
      await Promise.resolve();
      const remaining = dialog.querySelectorAll<HTMLButtonElement>(
        'button[aria-label="New terminal"]',
      );
      expect(remaining.length).toBe(1);
      paneProps.at(-1)!.onExitFocus?.();
      expect(document.activeElement).toBe(remaining[0]);
    } finally {
      HTMLElement.prototype.animate = origAnimate;
    }
  });

  it("moves focus to the localized close button when exiting a sign-in terminal under en-XA", async () => {
    await setLocale("en-XA", "en");
    try {
      const signIn = openDialog(true, "t1");
      paneProps.at(-1)!.onExitFocus?.();
      expect(document.activeElement).toBe(
        signIn.dialog.querySelector<HTMLButtonElement>(
          `button[aria-label="${t("terminals.signIn.close")}"]`,
        ),
      );
    } finally {
      await setLocale("en", "en");
    }
  });

  it("freezes TerminalLocationMenu worktree order while open and refreshes immediately on host tab switch or reopen", () => {
    const wtOne = place({ locationId: "wks_one", cwd: "/repo/wt-one" }, "wt-one", {
      detail: "ren",
    });
    const wtTwo = place({ locationId: "wks_two", cwd: "/repo/wt-two" }, "wt-two", {
      detail: "ren",
    });
    const wtThree = place({ locationId: "wks_three", cwd: "/repo/wt-three" }, "wt-three", {
      detail: "ren",
    });
    const remoteWt = place(
      { locationId: "wks_gpu", cwd: "/srv/gpu-wt", hostId: "srv_gpu" },
      "gpu-wt",
      { detail: "gpu" },
    );
    const [primaryWorktrees, setPrimaryWorktrees] = createSignal([wtOne, wtTwo]);
    const onlineHosts = buildHostOptions({
      primaryLabel: "Mac Studio",
      remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
    });
    const { dialog } = openDialog(false, "t1", {
      local: [term("t1", { title: "dev" })],
      onlineHosts,
      locationsFor: (serverId) =>
        serverId === "srv_gpu"
          ? { current: null, worktrees: [remoteWt], home: HOME }
          : { current: HERE, worktrees: primaryWorktrees(), home: HOME },
    });

    const createBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!;
    const menuLabels = () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')].map(
        (el) => el.textContent ?? "",
      );

    createBtn.click();
    flushSync();
    expect(menuLabels()).toEqual(["lawful-ligerren", "wt-oneren", "wt-tworen", "Home~"]);

    setPrimaryWorktrees([wtThree, wtTwo, wtOne]);
    flushSync();
    expect(menuLabels()).toEqual(["lawful-ligerren", "wt-oneren", "wt-tworen", "Home~"]);

    const gpuTab = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-terminal-host-picker] [role="radio"]'),
    ].find((el) => el.textContent?.includes("GPU Box"));
    must(gpuTab, "GPU Box tab").click();
    flushSync();
    expect(menuLabels()).toEqual(["gpu-wtgpu", "Home~"]);

    const primaryTab = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-terminal-host-picker] [role="radio"]'),
    ].find((el) => el.textContent?.includes("Mac Studio"));
    must(primaryTab, "Mac Studio tab").click();
    flushSync();
    expect(menuLabels()).toEqual([
      "lawful-ligerren",
      "wt-threeren",
      "wt-tworen",
      "wt-oneren",
      "Home~",
    ]);
  });

  it("keeps the TerminalLocationMenu host rail presence and slots stable while open", () => {
    const { dialog, setOnlineHosts } = openDialog(false, "t1", {
      local: [term("t1", { title: "dev" })],
      onlineHosts: [],
    });
    const createBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!;
    const hostRail = () => document.querySelector("[data-terminal-host-picker]");
    const hostTabs = () => [
      ...document.querySelectorAll<HTMLButtonElement>('[data-terminal-host-picker] [role="radio"]'),
    ];

    createBtn.click();
    flushSync();
    expect(hostRail()).toBeNull();

    const twoHosts = buildHostOptions({
      primaryLabel: "Mac Studio",
      remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
    });
    setOnlineHosts(twoHosts);
    flushSync();
    expect(hostRail()).toBeNull();

    createBtn.click();
    flushSync();
    createBtn.click();
    flushSync();
    expect(hostTabs().map((el) => el.textContent)).toEqual(["Mac Studio", "GPU Box"]);
    expect(hostTabs()[1]?.disabled).toBe(false);

    setOnlineHosts([]);
    flushSync();
    expect(hostTabs().map((el) => el.textContent)).toEqual(["Mac Studio", "GPU Box"]);
    expect(hostTabs()[0]?.disabled).toBe(false);
    expect(hostTabs()[1]?.getAttribute("aria-disabled")).toBe("true");
    expect(hostTabs()[1]?.dataset.tooltip).toBe("Offline");
  });

  it("portals TerminalView popovers directly into the dialog root and mirrors PasteField text in its sizer", () => {
    const { dialog } = openDialog(false, "t1", {
      local: [term("t1", { title: "one" }), term("t2", { title: "two" })],
    });
    const row = dialog.querySelector<HTMLElement>('[data-terminal-row="t1"]')!;
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }),
    );
    flushSync();
    const contextMenu = document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Terminal actions"]',
    )!;
    expect(contextMenu.parentElement).toBe(dialog);

    const createBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!;
    createBtn.click();
    flushSync();
    const locationDialog = document.querySelector<HTMLElement>(
      '[data-popover][role="dialog"][aria-label="New terminal in"]',
    )!;
    expect(locationDialog.parentElement).toBe(dialog);

    dispose?.();
    dispose = null;

    const mobile = openDialog(false, "t1", {
      isMobile: true,
      local: [term("t1", { title: "one" }), term("t2", { title: "two" })],
    });
    const switcher = mobile.dialog.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]',
    )!;
    switcher.click();
    flushSync();
    const switcherMenu = document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Terminals"]',
    )!;
    expect(switcherMenu.parentElement).toBe(mobile.dialog);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const state = createKeybarState();
    const unmount = render(
      () => (
        <TerminalKeybar
          state={state}
          disabled={false}
          onKey={() => {}}
          onPaste={() => {}}
          onDone={() => {}}
        />
      ),
      host,
    );
    const pasteBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Paste",
    )!;
    pasteBtn.click();
    flushSync();
    const area = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text to paste"]')!;
    const sizer = host.querySelector<HTMLElement>("[data-paste-sizer]")!;
    expect(sizer.textContent).toBe("");

    area.value = "line 1\nline 2";
    area.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(sizer.textContent).toBe("line 1\nline 2");

    area.value = "line 1\nline 2漢";
    area.dispatchEvent(new Event("compositionupdate", { bubbles: true }));
    flushSync();
    expect(sizer.textContent).toBe("line 1\nline 2漢");
    area.dispatchEvent(new Event("compositionend", { bubbles: true }));
    flushSync();
    expect(sizer.textContent).toBe("line 1\nline 2");

    unmount();
    host.remove();
  });

  it("omits the remote empty-state HostTag when the peer is offline and only shows it for a resolved remote location", () => {
    const remoteScope: TerminalScope = {
      locationId: "srv_gpu:loc-1",
      cwd: "/srv/worker",
      hostId: "srv_gpu",
    };
    const remotePlace = place(remoteScope, "worker-service");
    const primaryOnly: TerminalLocationSections = { current: null, worktrees: [], home: HOME };
    const { dialog, create, setOnlineHosts } = openDialog(false, null, {
      local: [],
      other: [],
      scope: remoteScope,
      onlineHosts: [],
      keyHostLabelFor: (id) => (id.startsWith("srv_gpu:") ? "GPU Box" : null),
      locationsFor: (hostId) =>
        hostId === "srv_gpu" ? { current: remotePlace, worktrees: [], home: null } : primaryOnly,
    });
    flushSync();

    expect(dialog.querySelector("[data-host-tag]")).toBeNull();
    const createBtn = dialog.querySelector<HTMLButtonElement>("[data-terminal-create]")!;
    expect(createBtn.textContent).toBe("New terminal");
    createBtn.click();
    flushSync();
    expect(create).toHaveBeenCalledWith(HOME.scope);

    setOnlineHosts(
      buildHostOptions({
        primaryLabel: "Mac Studio",
        remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
      }),
    );
    flushSync();
    expect(dialog.querySelector("[data-host-tag]")?.textContent).toBe("GPU Box");
    expect(createBtn.textContent).toBe("New terminal in worker-service");
  });

  it("pools visited terminal canvases without remounting on tab switch, scopes notices/focus to active, and disposes on stop, offline, or dialog close", async () => {
    const [isOpen, setIsOpen] = createSignal(true);
    const [remoteOnline, setRemoteOnline] = createSignal(true);
    const { dialog, setActive, setLocal } = openDialog(false, "t1", {
      isOpen,
      motion: "none",
      local: [
        term("t1", { title: "one" }),
        term("t2", { title: "two" }),
        term("srv_gpu:t3", { title: "gpu" }),
      ],
      isTerminalOnline: (id) => (id.startsWith("srv_gpu:") ? remoteOnline() : true),
    });

    expect(paneMounts).toEqual(["t1"]);
    expect(paneProps.find((p) => p.terminalId === "t1")?.active).toBe(true);

    setActive("t2");
    flushSync();
    expect(paneMounts).toEqual(["t1", "t2"]);
    expect(paneUnmounts).toEqual([]);
    expect(paneProps.find((p) => p.terminalId === "t1")?.active).toBe(false);
    expect(paneProps.find((p) => p.terminalId === "t2")?.active).toBe(true);

    setActive("t1");
    flushSync();
    expect(paneMounts).toEqual(["t1", "t2"]);
    expect(paneUnmounts).toEqual([]);
    expect(paneProps.find((p) => p.terminalId === "t1")?.active).toBe(true);
    expect(paneProps.find((p) => p.terminalId === "t2")?.active).toBe(false);

    const inactivePane = paneProps.find((p) => p.terminalId === "t2")!;
    inactivePane.onPaneNotice?.({ kind: "exited", message: "Background exited" });
    flushSync();
    expect(dialog.textContent).not.toContain("Background exited");

    setActive("srv_gpu:t3");
    flushSync();
    expect(paneMounts).toEqual(["t1", "t2", "t3"]);
    setActive("t1");
    flushSync();

    setRemoteOnline(false);
    flushSync();
    expect(paneUnmounts).toEqual(["t3"]);

    setLocal([term("t1", { title: "one" })]);
    flushSync();
    expect(paneUnmounts).toEqual(["t3", "t2"]);

    setIsOpen(false);
    flushSync();
    expect(paneUnmounts).toEqual(["t3", "t2", "t1"]);
  });
});
