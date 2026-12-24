import { splitProps, type JSX } from "solid-js";
import styles from "./Pill.module.css";

type PillSize = "xs" | "sm";
export type PillTone = "neutral" | "accent" | "success" | "warn" | "danger" | "muted";

interface PillProps extends Omit<JSX.HTMLAttributes<HTMLSpanElement>, "title"> {
  size?: PillSize;
  tone?: PillTone;
}

export function Pill(props: PillProps) {
  const [local, rest] = splitProps(props, ["size", "tone", "class", "children"]);
  const classes = () =>
    [styles.pill, styles[local.size ?? "sm"], styles[local.tone ?? "neutral"], local.class ?? ""]
      .filter(Boolean)
      .join(" ");

  return (
    <span class={classes()} {...rest}>
      {local.children}
    </span>
  );
}
