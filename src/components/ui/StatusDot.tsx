import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import styles from "./StatusDot.module.css";

export type StatusDotTone = "neutral" | "accent" | "success" | "warn" | "danger";

interface StatusDotProps extends Omit<
  JSX.HTMLAttributes<HTMLSpanElement>,
  "title" | "aria-hidden"
> {
  tone?: StatusDotTone;
  hollow?: boolean | undefined;
  pulse?: boolean | "live";
  class?: string | undefined;
  "aria-hidden"?: boolean | "true" | "false";
}

export function StatusDot(props: StatusDotProps) {
  const rest = omit(props, "tone", "hollow", "pulse", "class", "aria-hidden");

  const live = () => props.pulse === "live";
  return (
    <span
      data-status-dot={live() ? undefined : ""}
      data-live-dot={live() ? "" : undefined}
      class={[
        live() ? styles.live : styles.dot,
        !live() && (props.hollow ? styles.hollow : styles[props.tone ?? "neutral"]),
        props.pulse === true && styles.pulse,
        props.class,
      ]}
      aria-hidden={
        props["aria-hidden"] === false || props["aria-hidden"] === "false" ? "false" : "true"
      }
      {...rest}
    />
  );
}
