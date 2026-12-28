import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { actionFailure, clearActionFailures } from "../../lib/actionFailure";
import { bindContextMenus } from "../../lib/interaction/contextMenu";
import { MENU_SELECTION_BLINK_MS } from "../../lib/interaction/menuBlink";
import * as clipboard from "../../lib/platform/clipboard";
import { ContextMenuHost, provideContextMenu } from "./ContextMenu";
import { stubMatchMedia } from "../../test/domStubs";

let cleanup: (() => void)[] = [];

afterEach(() => {
  for (const stop of cleanup) stop();
  cleanup = [];
  document.body.replaceChildren();
});

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

async function openThreadMenu() {
  cleanup.push(render(() => <ContextMenuHost />, document.body));
  cleanup.push(bindContextMenus(window, document));
  const scope = document.createElement("div");
  scope.setAttribute("data-context-scope", "");
  const link = document.createElement("button");
  link.type = "button";
  link.dataset.threadId = "thread-1";
  link.textContent = "Beta";
  scope.append(link);
  document.body.append(scope);
  link.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
  );
  await frame();
  await frame();
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const press = (key: string) =>
    (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  const focused = () => document.activeElement?.textContent?.trim();
  return { items, press, focused };
}

describe("ContextMenu keyboard", () => {
  it("returns keyboard focus to main if the context target disappears", async () => {
    cleanup.push(render(() => <ContextMenuHost />, document.body));
    cleanup.push(bindContextMenus(window, document));
    const main = document.createElement("main");
    main.id = "main-content";
    main.tabIndex = -1;
    main.dataset.contextScope = "";
    const link = document.createElement("button");
    link.dataset.threadId = "thread-1";
    main.append(link);
    document.body.append(main);
    link.focus();
    link.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
    );
    await frame();
    await frame();
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
    const row = document.createElement("div");
    main.append(row);
    const group = document.createElement("div");
    row.append(group);
    group.append(link);
    await Promise.resolve();
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
    group.remove();
    await vi.waitFor(() => expect(document.activeElement).toBe(main));
  });

  it("focuses the first item and moves with wrapping arrows, Home, and End", async () => {
    const { items, press, focused } = await openThreadMenu();
    expect(items.map((item) => item.textContent?.trim())).toEqual([
      "Peek thread",
      "Open thread",
      "Copy thread ID",
    ]);
    expect(focused()).toBe("Peek thread");
    press("ArrowUp");
    expect(focused()).toBe("Copy thread ID");
    press("ArrowDown");
    expect(focused()).toBe("Peek thread");
    press("End");
    expect(focused()).toBe("Copy thread ID");
    press("Home");
    expect(focused()).toBe("Peek thread");
  });

  it("focuses the first item even while a field elsewhere held focus at the right click", async () => {
    const composer = document.createElement("textarea");
    document.body.append(composer);
    composer.focus();
    const { focused } = await openThreadMenu();
    expect(focused()).toBe("Peek thread");
  });

  it("jumps to an item by its first letters", async () => {
    const { press, focused } = await openThreadMenu();
    press("c");
    expect(focused()).toBe("Copy thread ID");
    press("o");
    expect(focused()).toBe("Copy thread ID");
  });
});

describe("ContextMenu blocked items", () => {
  it("lets arrows reach a blocked item and its reason without running it", async () => {
    cleanup.push(render(() => <ContextMenuHost />, document.body));
    cleanup.push(bindContextMenus(window, document));
    const run = vi.fn();
    const scope = document.createElement("div");
    scope.setAttribute("data-context-scope", "");
    const row = document.createElement("div");
    provideContextMenu(row, () => [
      { action: "copy-message", run },
      { action: "fork", run, blocked: "Reconnect before forking" },
    ]);
    scope.append(row);
    document.body.append(scope);
    row.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );
    await frame();
    await frame();
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    const fork = document.activeElement as HTMLElement;
    expect([fork.textContent?.trim(), fork.dataset.tooltip]).toEqual([
      "Fork from here",
      "Reconnect before forking",
    ]);
    fork.click();
    expect(run).not.toHaveBeenCalled();
    expect(document.querySelector("[data-context-menu]")).not.toBeNull();
  });

  it("focuses the first blocked item when every menu item is blocked so ArrowDown still navigates", async () => {
    cleanup.push(render(() => <ContextMenuHost />, document.body));
    cleanup.push(bindContextMenus(window, document));
    const run = vi.fn();
    const scope = document.createElement("div");
    scope.setAttribute("data-context-scope", "");
    const opener = document.createElement("button");
    opener.type = "button";
    opener.textContent = "Message";
    provideContextMenu(opener, () => [
      { action: "fork", run, blocked: "Reconnect before forking" },
      { action: "rewind", run, blocked: "Reconnect before rewinding" },
    ]);
    scope.append(opener);
    document.body.append(scope);
    opener.focus();
    opener.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );
    await frame();
    await frame();
    const first = document.activeElement as HTMLElement;
    expect([first.textContent?.trim(), first.dataset.tooltip]).toEqual([
      "Fork from here",
      "Reconnect before forking",
    ]);
    first.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    const second = document.activeElement as HTMLElement;
    expect([second.textContent?.trim(), second.dataset.tooltip]).toEqual([
      "Rewind to here",
      "Reconnect before rewinding",
    ]);
    second.click();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("ContextMenu focus return", () => {
  it("returns Escape to the nearest control around a message opened with nothing focused", async () => {
    const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get(this: HTMLElement) {
        return this.isConnected ? this.parentElement : null;
      },
    });
    try {
      cleanup.push(render(() => <ContextMenuHost />, document.body));
      cleanup.push(bindContextMenus(window, document));
      const scope = document.createElement("div");
      scope.setAttribute("data-context-scope", "");
      const row = document.createElement("div");
      const text = document.createElement("p");
      text.textContent = "Tighten the radius ladder";
      const copyMessage = document.createElement("button");
      copyMessage.type = "button";
      copyMessage.setAttribute("aria-label", "Copy message");
      const code = document.createElement("pre");
      code.textContent = "const radius = 8;";
      row.append(text, code, copyMessage);
      scope.append(row);
      document.body.append(scope);
      code.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
      await frame();
      await frame();
      expect(document.activeElement?.textContent?.trim()).toBe("Copy code");
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
      expect(document.activeElement).toBe(copyMessage);
    } finally {
      if (offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", offsetParent);
    }
  });
});

describe("File chip context menu", () => {
  async function menuFor(scopeHostId: string | null): Promise<string[]> {
    Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 0, configurable: true });
    cleanup.push(render(() => <ContextMenuHost />, document.body));
    cleanup.push(bindContextMenus(window, document));
    const scope = document.createElement("div");
    scope.setAttribute("data-context-scope", "");
    const owner = document.createElement("div");
    if (scopeHostId !== null) owner.setAttribute("data-host-id", scopeHostId);
    const chip = document.createElement("button");
    chip.type = "button";
    chip.dataset.filePath = "/Users/me/here.ts";
    chip.textContent = "here.ts";
    owner.append(chip);
    scope.append(owner);
    document.body.append(scope);
    chip.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );
    await frame();
    await frame();
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
      (item) => item.textContent?.trim() ?? "",
    );
  }

  it("offers Reveal in Finder for a chip scoped to this host", async () => {
    expect(await menuFor("")).toContain("Reveal in Finder");
  });

  it("offers no Reveal in Finder for a peer's chip or a chip whose host is unresolved", async () => {
    expect(await menuFor("srv_gpu")).toEqual(["Open preview", "Copy path"]);
    for (const stop of cleanup) stop();
    cleanup = [];
    document.body.replaceChildren();
    expect(await menuFor(null)).toEqual(["Open preview", "Copy path"]);
  });
});

describe("Native macOS context menu inside shadow DOM", () => {
  it("preserves the native menu on light and shadow-hosted .xterm elements while suppressing plain areas", () => {
    document.documentElement.dataset.shell = "macos";
    cleanup.push(() => {
      delete document.documentElement.dataset.shell;
    });
    cleanup.push(bindContextMenus(window, document));

    const plain = document.createElement("div");
    const lightXterm = document.createElement("div");
    lightXterm.className = "xterm";
    const lightCell = document.createElement("span");
    lightXterm.append(lightCell);

    const shadowHost = document.createElement("div");
    shadowHost.className = "_xterm_hashed";
    const shadow = shadowHost.attachShadow({ mode: "open" });
    const shadowXterm = document.createElement("div");
    shadowXterm.className = "xterm";
    const shadowCell = document.createElement("span");
    shadowXterm.append(shadowCell);
    shadow.append(shadowXterm);

    document.body.append(plain, lightXterm, shadowHost);

    const plainEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    plain.dispatchEvent(plainEvent);
    expect(plainEvent.defaultPrevented).toBe(true);

    const lightEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    lightCell.dispatchEvent(lightEvent);
    expect(lightEvent.defaultPrevented).toBe(false);

    const shadowEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    shadowCell.dispatchEvent(shadowEvent);
    expect(shadowEvent.defaultPrevented).toBe(false);
  });
});

describe("ContextMenu instant open and selection blink", () => {
  it("opens with instantOpen, blinks on immediate action while executing right away, and skips blink under reduced motion or surface-opening actions", () => {
    vi.useFakeTimers();
    stubMatchMedia();
    try {
      cleanup.push(render(() => <ContextMenuHost />, document.body));
      cleanup.push(bindContextMenus(window, document));
      const copyRun = vi.fn();
      const rewindRun = vi.fn();
      const scope = document.createElement("div");
      scope.setAttribute("data-context-scope", "");
      const row = document.createElement("div");
      provideContextMenu(row, () => [
        { action: "copy-message", run: copyRun },
        { action: "rewind", run: rewindRun },
      ]);
      scope.append(row);
      document.body.append(scope);

      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
      const menuEl = document.querySelector<HTMLElement>("[data-context-menu]")!;
      expect(menuEl.hasAttribute("data-instant-open")).toBe(true);

      const copyItem = must(
        document.querySelectorAll<HTMLElement>('[role="menuitem"]')[0],
        "copyItem",
      );
      copyItem.click();
      expect(copyRun).toHaveBeenCalledTimes(1);
      expect(menuEl.dataset.blinking).toBe("true");
      expect(copyItem.dataset.selectedBlink).toBe("true");
      copyItem.click();
      expect(copyRun).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(MENU_SELECTION_BLINK_MS);
      expect(menuEl.dataset.state).toBe("closed");

      vi.advanceTimersByTime(250);
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
      const rewindItem = must(
        document.querySelectorAll<HTMLElement>('[role="menuitem"]')[1],
        "rewindItem",
      );
      rewindItem.click();
      expect(rewindRun).toHaveBeenCalledTimes(1);
      expect(
        document.querySelector<HTMLElement>("[data-context-menu]")?.dataset.blinking,
      ).toBeUndefined();

      vi.advanceTimersByTime(250);
      stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 10,
          clientY: 10,
        }),
      );
      const reducedMenu = document.querySelector<HTMLElement>("[data-context-menu]")!;
      const reducedCopy = must(
        document.querySelectorAll<HTMLElement>('[role="menuitem"]')[0],
        "reducedCopy",
      );
      reducedCopy.click();
      expect(copyRun).toHaveBeenCalledTimes(2);
      expect(reducedMenu.dataset.blinking).toBeUndefined();
      expect(document.querySelector("[data-context-menu]")).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("ContextMenu keyboard Shift+F10 and Copy thread ID", () => {
  it("opens on Shift+F10 anchored to a focused thread reference with motion=none, deduplicates native contextmenu, preserves inputs, and restores focus on Escape", async () => {
    stubMatchMedia();
    cleanup.push(render(() => <ContextMenuHost />, document.body));
    cleanup.push(bindContextMenus(window, document));

    const scope = document.createElement("div");
    scope.setAttribute("data-context-scope", "");
    scope.setAttribute("data-host-id", "");
    const linkBtn = document.createElement("button");
    linkBtn.type = "button";
    linkBtn.setAttribute("data-thread-id", "th-copy-1");
    linkBtn.textContent = "@Worker";
    vi.spyOn(linkBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(80, 120, 90, 24));
    const input = document.createElement("input");
    scope.append(linkBtn, input);
    document.body.append(scope);

    input.focus();
    const inputKey = new KeyboardEvent("keydown", {
      key: "F10",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(inputKey);
    expect(inputKey.defaultPrevented).toBe(false);
    expect(document.querySelector("[data-context-menu]")).toBeNull();

    linkBtn.focus();
    const kbdEvent = new KeyboardEvent("keydown", {
      key: "F10",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    linkBtn.dispatchEvent(kbdEvent);
    expect(kbdEvent.defaultPrevented).toBe(true);

    const nativeDup = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 0,
      clientY: 0,
    });
    linkBtn.dispatchEvent(nativeDup);
    expect(nativeDup.defaultPrevented).toBe(true);

    const menuEl = document.querySelector<HTMLElement>("[data-context-menu]")!;
    expect(menuEl).not.toBeNull();
    expect(menuEl.getAttribute("data-motion")).toBe("none");
    const labels = [...menuEl.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
      (el) => el.textContent?.trim() ?? "",
    );
    expect(labels).toEqual(["Peek thread", "Open thread", "Copy thread ID"]);

    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(menuEl.querySelector('[role="menuitem"]'));

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector("[data-context-menu]")).toBeNull();
    expect(document.activeElement).toBe(linkBtn);
  });

  it("portals inside an enclosing aria-modal dialog via portal='dialog' while preserving focus return", async () => {
    stubMatchMedia();
    cleanup.push(render(() => <ContextMenuHost />, document.body));
    cleanup.push(bindContextMenus(window, document));

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("data-context-scope", "");
    dialog.setAttribute("data-host-id", "srv_gpu");
    const linkBtn = document.createElement("button");
    linkBtn.type = "button";
    linkBtn.setAttribute("data-thread-id", "th-dialog-1");
    linkBtn.textContent = "@Nested";
    vi.spyOn(linkBtn, "getBoundingClientRect").mockReturnValue(new DOMRect(60, 80, 70, 24));
    dialog.append(linkBtn);
    document.body.append(dialog);

    linkBtn.focus();
    linkBtn.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "F10",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );

    const menuEl = document.querySelector<HTMLElement>("[data-context-menu]")!;
    expect(menuEl).not.toBeNull();
    expect(dialog.contains(menuEl)).toBe(true);

    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(menuEl.querySelector('[role="menuitem"]'));

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector("[data-context-menu]")).toBeNull();
    expect(document.activeElement).toBe(linkBtn);
  });

  it("announces copy success politely and reports clipboard failures", async () => {
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    clearActionFailures();
    const copySpy = vi.spyOn(clipboard, "copyText");
    try {
      copySpy.mockResolvedValueOnce(true);
      const { items } = await openThreadMenu();
      must(items[2], "copy thread ID item").click();
      await vi.waitFor(() => {
        expect(document.querySelector("[data-live-announce]")?.textContent?.trim()).toBe(
          "Copied thread ID",
        );
      });
      expect(actionFailure()).toBeNull();

      for (const stop of cleanup) stop();
      cleanup = [];
      document.body.replaceChildren();

      copySpy.mockResolvedValueOnce(false);
      const next = await openThreadMenu();
      must(next.items[2], "next copy thread ID item").click();
      await vi.waitFor(() => {
        expect(actionFailure()).toBe("Couldn't copy");
      });
    } finally {
      clearActionFailures();
      copySpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
