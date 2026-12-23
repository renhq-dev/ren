import type { JSX } from "solid-js";
import styles from "./LiveDot.module.css";

interface LiveDotProps {
  size?: number;
  label?: string;
  class?: string;
}

export function LiveDot(props: LiveDotProps) {
  const style = (): JSX.CSSProperties | undefined =>
    props.size === undefined ? undefined : { "--live-dot-size": `${props.size}px` };
  return (
    <span
      class={`${styles.dot} ${props.class ?? ""}`}
      style={style()}
      role={props.label ? "status" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
    />
  );
}
