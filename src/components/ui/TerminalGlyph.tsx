import { Show } from "solid-js";
import Terminal from "lucide-solid/icons/terminal";
import { StatusDot } from "./StatusDot";
import styles from "./TerminalGlyph.module.css";

export function TerminalGlyph(props: { badge: boolean; size: number }) {
  const stroke = () => (props.size >= 20 ? 1.75 : props.size <= 12 || props.size >= 17 ? 2 : 1.85);
  return (
    <span class={styles.glyph} aria-hidden="true">
      <Terminal size={props.size} strokeWidth={stroke()} />
      <Show when={props.badge}>
        <span class={styles.badge}>
          <StatusDot tone="neutral" />
        </span>
      </Show>
    </span>
  );
}
