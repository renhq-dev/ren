import { createEffect, createSignal, onCleanup, splitProps, untrack, type JSX } from "solid-js";
import { attachHoverGlide, type HoverGlideOptions } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import rows from "./MenuRows.module.css";
import { attachMenuGlide } from "./menuGlide";
import { Popover, type PopoverProps } from "./Popover";

export interface MenuPopoverProps<T> extends Omit<PopoverProps<T>, "role" | "instantOpen"> {
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  items?: string | undefined;
  preferred?: string | undefined;
  reveal?: boolean | undefined;
  scrollFade?: boolean | undefined;
  glide?: boolean | HoverGlideOptions | undefined;
  listClass?: string | undefined;
  listRole?: JSX.AriaAttributes["role"] | undefined;
  listRef?: ((el: HTMLDivElement) => void) | undefined;
}

export function MenuPopover<T>(props: MenuPopoverProps<T>) {
  const [local, popoverProps] = splitProps(props, [
    "aria-label",
    "aria-labelledby",
    "items",
    "preferred",
    "reveal",
    "scrollFade",
    "glide",
    "listClass",
    "listRole",
    "listRef",
    "onKeyDown",
    "children",
  ]);
  const [listEl, setListEl] = createSignal<HTMLDivElement>();
  const rovingItems = untrack(() => local.items ?? MENU_ITEMS);
  const rovingPreferred = untrack(() => local.preferred);
  const moveInMenu = createRovingFocus({
    items: rovingItems,
    reveal: untrack(() => local.reveal),
  });

  createEffect(() => {
    const el = listEl();
    if (!el) return;
    attachRovingTabIndex(el, {
      items: rovingItems,
      preferred: rovingPreferred,
    });
  });

  const handleKeyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (e) => {
    const handler = local.onKeyDown;
    if (typeof handler === "function") handler(e);
    else if (Array.isArray(handler)) handler[0](handler[1], e);
    if (!e.defaultPrevented) moveInMenu(e);
  };

  return (
    <Popover
      {...popoverProps}
      role="menu"
      aria-label={local["aria-label"]}
      aria-labelledby={local["aria-labelledby"]}
      instantOpen
      onKeyDown={handleKeyDown}
    >
      {(value) => (
        <div
          ref={(el) => {
            setListEl(el);
            onCleanup(() => {
              if (untrack(listEl) === el) setListEl(undefined);
            });
            if (local.scrollFade) attachScrollFade(el);
            if (local.glide !== false) {
              if (typeof local.glide === "object") attachHoverGlide(el, local.glide);
              else attachMenuGlide(el);
            }
            local.listRef?.(el);
          }}
          class={local.listClass ?? rows.scroll}
          role={local.listRole}
        >
          {local.children(value)}
        </div>
      )}
    </Popover>
  );
}
