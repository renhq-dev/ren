import { Match, Switch } from "solid-js";
import Server from "lucide-solid/icons/server";
import type { HostStatusTone } from "../../lib/daemon/hostsAdmin";
import { LiveDot } from "./LiveDot";
import { FailedGlyph, WaitingGlyph } from "./StateGlyph";
import styles from "./HostGlyph.module.css";

export function HostGlyph(props: { tone: HostStatusTone; size: number }) {
  return (
    <span class={styles.glyph} aria-hidden="true">
      <Server size={props.size} strokeWidth={1.85} class={styles.icon} />
      <Switch>
        <Match when={props.tone === "connecting"}>
          <span class={`${styles.badge} ${styles.dot}`}>
            <LiveDot size={6} />
          </span>
        </Match>
        <Match when={props.tone === "retrying"}>
          <span class={`${styles.badge} ${styles.mark}`}>
            <WaitingGlyph size={10} />
          </span>
        </Match>
        <Match when={props.tone === "error"}>
          <span class={`${styles.badge} ${styles.mark}`}>
            <FailedGlyph size={10} />
          </span>
        </Match>
      </Switch>
    </span>
  );
}
