import { Show } from "solid-js";
import Terminal from "lucide-solid/icons/terminal";
import { TerminalDot } from "./TerminalDot";
import styles from "./TerminalGlyph.module.css";

export function TerminalGlyph(props: { badge: boolean; size: number }) {
  return (
    <span class={styles.glyph} aria-hidden="true">
      <Terminal size={props.size} strokeWidth={1.85} />
      <Show when={props.badge}>
        <span class={styles.badge}>
          <TerminalDot />
        </span>
      </Show>
    </span>
  );
}
