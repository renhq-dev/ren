import type { JSX } from "solid-js";
import { DisclosureChevron } from "./DisclosureChevron";
import styles from "./CollapseToggle.module.css";

interface CollapseToggleProps {
  open: boolean;
  onToggle: () => void;
  bleed?: boolean;
  class?: string | undefined;
  children: JSX.Element;
}

export function CollapseToggle(props: CollapseToggleProps) {
  return (
    <button
      type="button"
      class={`${styles.toggle} ${props.bleed ? styles.bleed : ""} ${props.class ?? ""}`}
      aria-expanded={props.open}
      onClick={() => props.onToggle()}
    >
      <span class={styles.label}>{props.children}</span>
      <DisclosureChevron open={props.open} />
    </button>
  );
}
