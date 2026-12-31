import type { JSX } from "@solidjs/web";
import { createMemo, For, omit, Show } from "solid-js";
import styles from "./Kbd.module.css";

type KbdSize = "sm" | "md";

interface KbdProps extends Omit<JSX.HTMLAttributes<HTMLElement>, "title"> {
  size?: KbdSize;
}

export function Kbd(props: KbdProps) {
  const rest = omit(props, "size", "class", "children");

  return (
    <kbd class={[styles.kbd, styles[props.size ?? "md"], props.class]} translate="no" {...rest}>
      {props.children}
    </kbd>
  );
}

type ShortcutHintBaseProps = Omit<JSX.HTMLAttributes<HTMLSpanElement>, "title" | "children">;

type ShortcutHintProps =
  | (ShortcutHintBaseProps & {
      variant: "caps";
      keys: readonly string[];
    })
  | (ShortcutHintBaseProps & {
      variant: "plain";
      children: JSX.Element;
    });

export function ShortcutHint(props: ShortcutHintProps) {
  const local = props as ShortcutHintBaseProps & {
    variant: "caps" | "plain";
    keys?: readonly string[];
    children?: JSX.Element;
  };
  const rest = omit(local, "variant", "keys", "children", "class");
  const keys = createMemo(() => local.keys ?? []);

  return (
    <span class={[local.variant === "plain" ? styles.plain : styles.caps, local.class]} {...rest}>
      <Show when={local.variant === "caps"} fallback={local.children}>
        <For keyed={false} each={keys()}>
          {(token) => <Kbd size="sm">{token()}</Kbd>}
        </For>
      </Show>
    </span>
  );
}
