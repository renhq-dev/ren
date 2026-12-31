import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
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
  const rest = omit(props, "tone", "pulse", "class", "aria-hidden");

  return (
    <span
      data-status-dot=""
      class={[
        styles.dot,
        styles[props.tone ?? "neutral"],
        props.pulse && styles.pulse,
        props.class,
      ]}
      aria-hidden={
        props["aria-hidden"] === false || props["aria-hidden"] === "false" ? "false" : "true"
      }
      {...rest}
    />
  );
}
