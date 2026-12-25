import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    expect(items[0]?.tabIndex).toBe(0);
    expect(items[1]?.tabIndex).toBe(-1);

    items[0]?.focus();
    items[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
    expect(items[1]?.tabIndex).toBe(0);
    expect(items[0]?.tabIndex).toBe(-1);
  });
});
