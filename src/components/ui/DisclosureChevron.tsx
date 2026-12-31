import ChevronDown from "@lucide/solid/icons/chevron-down";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import { dynamic } from "@solidjs/web";
import styles from "./DisclosureChevron.module.css";

interface DisclosureChevronProps {
  open: boolean;
  down?: boolean;
  rest?: "open" | "hidden" | undefined;
  size?: number;
  class?: string | undefined;
}

export function DisclosureChevron(props: DisclosureChevronProps) {
  const size = () => props.size ?? (props.down ? 14 : 13);
  const Icon = dynamic(() => (props.down ? ChevronDown : ChevronRight));
  return (
    <Icon
      size={size()}
      strokeWidth={size() <= 12 ? 2 : 1.85}
      class={`${styles.chevron} ${props.down ? styles.down : ""} ${props.class ?? ""}`}
      aria-hidden="true"
      data-disclosure-chevron=""
      data-open={props.open ? "true" : undefined}
      data-rest={props.rest}
    />
  );
}
