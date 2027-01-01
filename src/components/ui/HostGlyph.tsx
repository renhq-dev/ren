import { createMemo, Match, Switch } from "solid-js";
import Server from "@lucide/solid/icons/server";
import type { HostStatusTone } from "../../lib/daemon/hostsAdmin";
import { IconBadge } from "./IconBadge";
import { LiveDot } from "./LiveDot";
import { FailedGlyph, WaitingGlyph } from "./StateGlyph";
import styles from "./HostGlyph.module.css";

export function HostGlyph(props: { tone: HostStatusTone; size: number }) {
  const tone = createMemo(() => props.tone);
  const mark = createMemo(() => tone() === "retrying" || tone() === "error");
  const hasBadge = createMemo(() => mark() || tone() === "connecting");

  return (
    <IconBadge
      badge={
        hasBadge() ? (
          <Switch fallback={<LiveDot />}>
            <Match when={tone() === "retrying"}>
              <WaitingGlyph size={10} />
            </Match>
            <Match when={tone() === "error"}>
              <FailedGlyph size={10} />
            </Match>
          </Switch>
        ) : null
      }
      mark={mark()}
      class={styles.glyph}
    >
      <Server size={props.size} strokeWidth={1.85} />
    </IconBadge>
  );
}
