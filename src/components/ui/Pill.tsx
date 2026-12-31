import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import styles from "./Pill.module.css";

type PillSize = "xs" | "sm";
export type PillTone = "neutral" | "accent" | "success" | "warn" | "danger" | "muted";

interface PillProps extends Omit<JSX.HTMLAttributes<HTMLSpanElement>, "title"> {
  size?: PillSize;
  tone?: PillTone;
}

export function Pill(props: PillProps) {
  const rest = omit(props, "size", "tone", "class", "children");

  return (
    <span
      class={[
        styles.pill,
        styles[props.size ?? "sm"],
        styles[props.tone ?? "neutral"],
        props.class,
      ]}
      {...rest}
    >
      {props.children}
    </span>
  );
}
