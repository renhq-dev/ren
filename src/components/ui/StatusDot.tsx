import { createMemo, splitProps, type JSX } from "solid-js";
import styles from "./StatusDot.module.css";

export type StatusDotTone = "neutral" | "accent" | "success" | "warn" | "danger";

interface StatusDotProps extends Omit<
  JSX.HTMLAttributes<HTMLSpanElement>,
  "title" | "aria-hidden"
> {
  tone?: StatusDotTone;
  pulse?: boolean;
  class?: string | undefined;
  "aria-hidden"?: boolean | "true" | "false";
}

export function StatusDot(props: StatusDotProps) {
  const [local, rest] = splitProps(props, ["tone", "pulse", "class", "aria-hidden"]);
  const classes = createMemo(() =>
    [
      styles.dot,
      styles[local.tone ?? "neutral"],
      local.pulse ? styles.pulse : "",
      local.class ?? "",
    ]
      .filter(Boolean)
      .join(" "),
  );

  return (
    <span
      data-status-dot=""
      class={classes()}
      aria-hidden={local["aria-hidden"] ?? true}
      {...rest}
    />
  );
}
