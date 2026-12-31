import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, omit, untrack } from "solid-js";
import { attachHoverGlide, type HoverGlideOptions } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { ownedRef } from "../../lib/ownedRef";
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
  listRef?: ((el: HTMLDivElement) => (() => void) | void) | undefined;
}

export function MenuPopover<T>(props: MenuPopoverProps<T>) {
  const popoverProps = omit(
    props,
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
  );
  const [listEl, setListEl] = createSignal<HTMLDivElement>();
  const rovingItems = untrack(() => props.items ?? MENU_ITEMS);
  const rovingPreferred = untrack(() => props.preferred);
  const moveInMenu = createRovingFocus({
    items: rovingItems,
    reveal: untrack(() => props.reveal),
  });

  createEffect(listEl, (el) => {
    if (!el) return undefined;
    return attachRovingTabIndex(el, {
      items: rovingItems,
      preferred: rovingPreferred,
    });
  });

  const handleKeyDown: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (e) => {
    const handler = props.onKeyDown;
    if (typeof handler === "function") handler(e);
    else if (Array.isArray(handler)) handler[0](handler[1], e);
    if (!e.defaultPrevented) moveInMenu(e);
  };

  return (
    <Popover
      {...popoverProps}
      role="menu"
      aria-label={props["aria-label"]}
      aria-labelledby={props["aria-labelledby"]}
      instantOpen
      onKeyDown={handleKeyDown}
    >
      {(value) => {
        const listRef = props.listRef;
        const listMountRef = ownedRef<HTMLDivElement>((el) => {
          setListEl(el);
          const fade = untrack(() => props.scrollFade) ? attachScrollFade(el) : null;
          const glideOpt = untrack(() => props.glide);
          const glide =
            glideOpt !== false
              ? typeof glideOpt === "object"
                ? attachHoverGlide(el, glideOpt)
                : attachMenuGlide(el)
              : null;
          const refCleanup = listRef?.(el);
          return () => {
            if (typeof refCleanup === "function") refCleanup();
            fade?.stop();
            glide?.stop();
            if (untrack(listEl) === el) setListEl(undefined);
          };
        });
        return (
          <div ref={listMountRef} class={props.listClass ?? rows.scroll} role={props.listRole}>
            {props.children(value)}
          </div>
        );
      }}
    </Popover>
  );
}
