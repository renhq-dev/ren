import { createMemo, For, Show, splitProps, type JSX } from "solid-js";
import styles from "./Kbd.module.css";

export type KbdSize = "sm" | "md";

interface KbdProps extends Omit<JSX.HTMLAttributes<HTMLElement>, "title"> {
  size?: KbdSize;
}

export function Kbd(props: KbdProps) {
  const [local, rest] = splitProps(props, ["size", "class", "children"]);
  const classes = () =>
    [styles.kbd, styles[local.size ?? "md"], local.class ?? ""].filter(Boolean).join(" ");

  return (
    <kbd class={classes()} {...rest}>
      {local.children}
    </kbd>
  );
}

type ShortcutHintBaseProps = Omit<JSX.HTMLAttributes<HTMLSpanElement>, "title" | "children">;

type ShortcutHintProps =
  | (ShortcutHintBaseProps & {
      variant: "caps";
      keys: readonly string[];
      size?: KbdSize;
    })
  | (ShortcutHintBaseProps & {
      variant: "plain";
      children: JSX.Element;
    });

export function ShortcutHint(props: ShortcutHintProps) {
  const [local, rest] = splitProps(
    props as ShortcutHintBaseProps & {
      variant: "caps" | "plain";
      keys?: readonly string[];
      size?: KbdSize;
      children?: JSX.Element;
    },
    ["variant", "keys", "size", "children", "class"],
  );
  const size = createMemo<KbdSize>(() => local.size ?? "sm");
  const keys = createMemo(() => local.keys ?? []);
  const classes = () =>
    [local.variant === "plain" ? styles.plain : styles.caps, local.class ?? ""]
      .filter(Boolean)
      .join(" ");

  return (
    <span class={classes()} {...rest}>
      <Show when={local.variant === "caps"} fallback={local.children}>
        <For each={keys()}>{(token) => <Kbd size={size()}>{token}</Kbd>}</For>
      </Show>
    </span>
  );
}
