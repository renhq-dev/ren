import type { RenAgent } from "@ren/client";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import { ThreadActions, type ThreadActionHandlers } from "../thread/ThreadActions";
import { NewThreadFolderPill } from "./NewThreadFolderPill";
import { stubMatchMedia } from "../../test/domStubs";

const folders = [
  { id: "f1", name: "Work" },
  { id: "f2", name: "Personal" },
];

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const rowLabels = (scope: ParentNode) =>
  [...scope.querySelectorAll<HTMLElement>("button, [role='separator']")].map((el) =>
    el.getAttribute("role") === "separator" ? "—" : el.textContent?.trim(),
  );

let disposers: (() => void)[] = [];

beforeEach(() => {
  stubMatchMedia((query) => query === "(any-hover: hover)");
  Element.prototype.animate = function () {
    return {
      finished: Promise.resolve(),
      cancel() {},
      finish() {},
      addEventListener() {},
    } as unknown as Animation;
  };
});

afterEach(() => {
  for (const dispose of disposers) dispose();
  disposers = [];
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "animate");
});

const mount = (view: () => ReturnType<typeof NewThreadFolderPill>) => {
  const root = document.createElement("div");
  document.body.append(root);
  disposers.push(render(view, root));
  return root;
};

describe("NewThreadFolderPill", () => {
  it("stays a quiet Inbox icon until a folder is chosen, then names it, and falls back when it is gone", () => {
    const [folderId, setFolderId] = createSignal<string | null>(null);
    const [list, setList] = createSignal(folders);
    const root = mount(() => (
      <NewThreadFolderPill
        folders={list()}
        folderId={folderId()}
        onPick={() => {}}
        onCreateFolder={() => {}}
      />
    ));
    const trigger = () => root.querySelector("button")!;
    expect(trigger().getAttribute("aria-label")).toBe("Folder: Inbox");
    expect([
      trigger().getAttribute("data-tooltip"),
      trigger().getAttribute("data-tooltip-detail"),
    ]).toEqual(["Folder", "Inbox"]);
    expect(trigger().textContent).toBe("");
    setFolderId("f1");
    expect(trigger().getAttribute("aria-label")).toBe("Folder: Work");
    expect([
      trigger().getAttribute("data-tooltip"),
      trigger().getAttribute("data-tooltip-detail"),
    ]).toEqual(["Work", null]);
    expect(trigger().textContent).toBe("Work");
    setList([folders[1]]);
    expect(trigger().getAttribute("aria-label")).toBe("Folder: Inbox");
    expect(trigger().textContent).toBe("");
  });

  it("lists the same rows as Move to, checks the chosen one, and picks a folder", async () => {
    const onPick = vi.fn();
    const root = mount(() => (
      <NewThreadFolderPill
        folders={folders}
        folderId="f1"
        onPick={onPick}
        onCreateFolder={() => {}}
      />
    ));
    root.querySelector("button")!.click();
    await flush();
    const menu = document.querySelector<HTMLElement>("[role='menu'][aria-label='Choose folder']")!;
    expect(menu).not.toBeNull();
    const pillRows = rowLabels(menu);
    expect(pillRows).toEqual(["Inbox", "Work", "Personal", "—", "New folder…"]);
    expect(
      [...menu.querySelectorAll("[role='menuitemradio'][aria-checked='true']")].map(
        (el) => el.textContent,
      ),
    ).toEqual(["Work"]);

    const sidebarState: SidebarState = {
      ...DEFAULT_SIDEBAR_STATE,
      folders,
      agentFolders: { t1: "f1" },
    };
    const actions = {
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
    } as unknown as ThreadActionHandlers;
    const actionsRoot = mount(() => (
      <ThreadActions
        thread={{ id: "t1", status: "idle" } as RenAgent}
        sidebarState={sidebarState}
        actions={actions}
        onClose={() => {}}
      />
    ));
    [...actionsRoot.querySelectorAll("button")]
      .find((b) => b.textContent?.startsWith("Move to"))!
      .click();
    await flush();
    const moveRows = rowLabels(actionsRoot).filter((label) => label !== "Move to");
    expect(moveRows).toEqual(pillRows);

    [...menu.querySelectorAll("button")].find((b) => b.textContent === "Personal")!.click();
    expect(onPick).toHaveBeenCalledWith("f2");
    expect(root.querySelector("button")!.getAttribute("aria-expanded")).toBe("false");
  });

  it.each([
    ["keyboard", 0, "Inbox"],
    ["pointer", 1, "Folder: Inbox"],
  ] as const)("opened by %s, focuses %s", async (_how, detail, expected) => {
    const root = mount(() => (
      <NewThreadFolderPill
        folders={folders}
        folderId={null}
        onPick={() => {}}
        onCreateFolder={() => {}}
      />
    ));
    const trigger = root.querySelector("button")!;
    trigger.focus();
    trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const active = document.activeElement as HTMLElement;
    expect(active.getAttribute("aria-label") ?? active.textContent?.trim()).toBe(expected);
  });

  it("moves through the folder rows with arrows, Home, End, and typeahead", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      const root = mount(() => (
        <NewThreadFolderPill
          folders={folders}
          folderId={null}
          onPick={() => {}}
          onCreateFolder={() => {}}
        />
      ));
      root.querySelector("button")!.click();
      await flush();
      const menu = document.querySelector<HTMLElement>(
        "[role='menu'][aria-label='Choose folder']",
      )!;
      const press = (key: string) =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      const focused = () => document.activeElement?.textContent?.trim();
      menu.querySelector<HTMLElement>("[role='menuitemradio']")!.focus();

      press("ArrowDown");
      expect(focused()).toBe("Work");
      press("End");
      expect(focused()).toBe("New folder…");
      press("ArrowDown");
      expect(focused()).toBe("Inbox");
      press("ArrowUp");
      expect(focused()).toBe("New folder…");
      press("Home");
      expect(focused()).toBe("Inbox");
      press("p");
      expect(focused()).toBe("Personal");
      expect(scrolled).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });
});
