import { createMemo, Index, Show, splitProps, type JSX } from "solid-js";
import styles from "./Kbd.module.css";

type KbdSize = "sm" | "md";

interface KbdProps extends Omit<JSX.HTMLAttributes<HTMLElement>, "title"> {
  size?: KbdSize;
}

export function Kbd(props: KbdProps) {
  const [local, rest] = splitProps(props, ["size", "class", "children"]);
  const classes = () =>
    [styles.kbd, styles[local.size ?? "md"], local.class ?? ""].filter(Boolean).join(" ");

  return (
    <kbd class={classes()} translate="no" {...rest}>
      {local.children}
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
  const [local, rest] = splitProps(
    props as ShortcutHintBaseProps & {
      variant: "caps" | "plain";
      keys?: readonly string[];
      children?: JSX.Element;
    },
    ["variant", "keys", "children", "class"],
  );
  const keys = createMemo(() => local.keys ?? []);
  const classes = () =>
    [local.variant === "plain" ? styles.plain : styles.caps, local.class ?? ""]
      .filter(Boolean)
      .join(" ");

  return (
    <span class={classes()} {...rest}>
      <Show when={local.variant === "caps"} fallback={local.children}>
        <Index each={keys()}>{(token) => <Kbd size="sm">{token()}</Kbd>}</Index>
      </Show>
    </span>
  );
}
