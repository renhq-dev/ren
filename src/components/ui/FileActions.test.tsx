import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { LOCAL_FILE_ORIGIN } from "../../lib/media/filePreview";
import { FileActionsMenu } from "./FileActions";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("FileActionsMenu", () => {
  it("opens on closed ArrowDown/ArrowUp, focuses first/last menuitem, and maintains roving tabIndex", async () => {
    dispose = render(
      () => (
        <FileActionsMenu
          file={{ path: "/tmp/readme.md", origin: LOCAL_FILE_ORIGIN }}
          onError={() => {}}
        />
      ),
      document.body,
    );
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')!;
    trigger.focus();

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    await new Promise((r) => requestAnimationFrame(r));
    const items = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    ];
    expect(items).toHaveLength(3);
    expect(document.activeElement).toBe(items[0]);
    expect(items.map((el) => el.tabIndex)).toEqual([0, -1, -1]);

    must(items[0], "first file action").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(items[1]);
    expect(items.map((el) => el.tabIndex)).toEqual([-1, 0, -1]);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(trigger);

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
    await new Promise((r) => requestAnimationFrame(r));
    const reopened = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    ];
    expect(document.activeElement).toBe(reopened.at(-1));
    expect(reopened.map((el) => el.tabIndex)).toEqual([-1, -1, 0]);
  });
});
