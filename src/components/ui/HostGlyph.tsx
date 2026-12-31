import { createMemo } from "solid-js";
import Server from "@lucide/solid/icons/server";
import type { HostStatusTone } from "../../lib/daemon/hostsAdmin";
import { IconBadge } from "./IconBadge";
import { LiveDot } from "./LiveDot";
import { FailedGlyph, WaitingGlyph } from "./StateGlyph";
import styles from "./HostGlyph.module.css";

export function HostGlyph(props: { tone: HostStatusTone; size: number }) {
  const tone = createMemo(() => props.tone);
  const mark = createMemo(() => tone() === "retrying" || tone() === "error");
  const badge = createMemo(() => {
    if (tone() === "connecting") return <LiveDot />;
    if (tone() === "retrying") return <WaitingGlyph size={10} />;
    if (tone() === "error") return <FailedGlyph size={10} />;
    return null;
  });

  return (
    <IconBadge badge={badge()} mark={mark()} class={styles.glyph}>
      <Server size={props.size} strokeWidth={1.85} />
    </IconBadge>
  );
}
