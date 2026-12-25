import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { placeMenu } from "../../lib/interaction/placement";
import { BaseButton } from "./BaseButton";
import { MenuPopover } from "./MenuPopover";
import rows from "./MenuRows.module.css";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

describe("MenuPopover", () => {
  it("renders role=menu with instantOpen and wires roving focus across menu items", () => {
    const [open, setOpen] = createSignal(true);
    let anchorEl: HTMLButtonElement | undefined;
    const onClose = vi.fn(() => setOpen(false));

    dispose = render(
      () => (
        <div>
          <button ref={(el) => (anchorEl = el)} type="button">
            Open
          </button>
          <MenuPopover
            when={open()}
            anchor={() => anchorEl}
            place={placeMenu}
            aria-label="Test menu"
            onClose={onClose}
          >
            {() => (
              <>
                <BaseButton role="menuitem" class={rows.row}>
                  First
                </BaseButton>
                <BaseButton role="menuitem" class={rows.row}>
                  Second
                </BaseButton>
              </>
            )}
          </MenuPopover>
        </div>
      ),
      document.body,
    );

    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="Test menu"]')!;
    expect(menu).not.toBeNull();
    expect(menu.hasAttribute("data-instant-open")).toBe(true);

    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items).toHaveLength(2);
    const first = must(items[0], "first menuitem");
    const second = must(items[1], "second menuitem");
    expect(first.tabIndex).toBe(0);
    expect(second.tabIndex).toBe(-1);

    first.focus();
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(second);
    expect(second.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
  });
});
