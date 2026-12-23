import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { Dynamic } from "solid-js/web";
import styles from "./DisclosureChevron.module.css";

interface DisclosureChevronProps {
  open: boolean;
  down?: boolean;
  rest?: "open" | "hidden";
  class?: string;
}

export function DisclosureChevron(props: DisclosureChevronProps) {
  return (
    <Dynamic
      component={props.down ? ChevronDown : ChevronRight}
      size={props.down ? 14 : 13}
      strokeWidth={1.85}
      class={`${styles.chevron} ${props.down ? styles.down : ""} ${props.class ?? ""}`}
      aria-hidden="true"
      data-disclosure-chevron=""
      data-open={props.open ? "true" : undefined}
      data-rest={props.rest}
    />
  );
}
