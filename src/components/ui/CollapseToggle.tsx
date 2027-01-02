import type { JSX } from "@solidjs/web";

import { DisclosureChevron } from "./DisclosureChevron";
import styles from "./CollapseToggle.module.css";

interface CollapseToggleProps {
  open: boolean;
  controlsId?: string;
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
      data-collapse-toggle=""
      aria-expanded={props.open ? "true" : "false"}
      aria-controls={props.open ? props.controlsId : undefined}
      onClick={() => props.onToggle()}
    >
      <span class={styles.label}>{props.children}</span>
      <DisclosureChevron open={props.open} />
    </button>
  );
}
