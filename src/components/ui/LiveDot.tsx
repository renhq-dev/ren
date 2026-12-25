import styles from "./LiveDot.module.css";

interface LiveDotProps {
  label?: string;
  class?: string | undefined;
}

export function LiveDot(props: LiveDotProps) {
  return (
    <span
      class={`${styles.dot} ${props.class ?? ""}`}
      data-live-dot=""
      role={props.label ? "status" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
    />
  );
}
