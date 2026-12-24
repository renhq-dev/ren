import { createMemo, splitProps, type JSX } from "solid-js";
import styles from "./StatusDot.module.css";

type StatusDotSize = "sm" | "md";
export type StatusDotTone = "neutral" | "accent" | "success" | "warn" | "danger";

interface StatusDotProps extends Omit<
  JSX.HTMLAttributes<HTMLSpanElement>,
  "title" | "aria-hidden"
> {
  size?: StatusDotSize;
  tone?: StatusDotTone;
  pulse?: boolean;
  class?: string;
  "aria-hidden"?: boolean | "true" | "false";
}

export function StatusDot(props: StatusDotProps) {
  const [local, rest] = splitProps(props, ["size", "tone", "pulse", "class", "aria-hidden"]);
  const classes = createMemo(() =>
    [
      styles.dot,
      styles[local.size ?? "md"],
      styles[local.tone ?? "neutral"],
      local.pulse ? styles.pulse : "",
      local.class ?? "",
    ]
      .filter(Boolean)
      .join(" "),
  );

  return <span class={classes()} aria-hidden={local["aria-hidden"] ?? true} {...rest} />;
}
