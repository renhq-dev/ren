import type { RenAgent } from "@ren/client";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import { ThreadActions, type ThreadActionHandlers } from "./ThreadActions";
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
    options: { status?: RenAgent["status"]; isCreating?: boolean } = {},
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
    const actions = {
      moveToFolder,
      isConnected: () => true,
      powerState: () => null,
      registerPowerMenu: () => () => {},
      runPower: vi.fn(async () => true),
      dismissFailed: vi.fn(),
    } as unknown as ThreadActionHandlers;
    dispose = render(
      () => (
        <ThreadActions
          thread={{ id: "t1", status: options.status ?? "idle" } as RenAgent}
          sidebarState={state()}
          isCreating={options.isCreating}
          actions={actions}
          onClose={() => {}}
        />
      ),
      root,
    );
    return setState;
  };

  it("shows a pinned thread in Pinned, with no folder checked, until it is unpinned", () => {
    const setState = mount(["t1"]);
    expect(button("Move to").textContent).toBe("Move toPinned");
    button("Move to").click();
    expect(checked()).toEqual([]);
    setState((prev) => ({ ...prev, pinnedIds: [] }));
    expect(checked()).toEqual(["Work"]);
  });

  it.each([
    ["Work", "f1"],
    ["Personal", "f2"],
    ["Inbox", null],
  ])("moves a pinned thread to %s with a haptic tick", (label, folderId) => {
    mount(["t1"]);
    button("Move to").click();
    button(label).click();
    expect(moveToFolder.mock.calls).toEqual([["t1", folderId]]);
    expect(invoke.mock.calls).toEqual([["haptic_tap", { style: "selection" }]]);
  });

  it("stays silent when an unpinned thread picks the folder it is already in", () => {
    mount([]);
    expect(button("Move to").textContent).toBe("Move toWork");
    button("Move to").click();
    button("Work").click();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("shows the archive shortcut hint on ready threads and hides it when armed or creating", () => {
    mount([], { status: "running" });
    const archive = () => root.querySelector<HTMLButtonElement>('[data-arm="archive"]')!;
    const caps = () => [...archive().querySelectorAll("kbd")].map((el) => el.textContent);
    expect(caps()).toEqual(["⇧", "⌘", "E"]);
    archive().click();
    expect(archive().textContent).toContain("Confirm archive (running)");
    expect(caps()).toEqual([]);

    dispose();
    mount([], { isCreating: true });
    expect(caps()).toEqual([]);
  });
});
