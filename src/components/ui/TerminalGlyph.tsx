import { createMemo } from "solid-js";
import Terminal from "lucide-solid/icons/terminal";
import { IconBadge } from "./IconBadge";
import { StatusDot } from "./StatusDot";

export function TerminalGlyph(props: { badge: boolean; size: number; class?: string }) {
  const stroke = () => (props.size >= 20 ? 1.75 : props.size <= 12 || props.size >= 17 ? 2 : 1.85);
  const badged = createMemo(() => props.badge);
  const badge = createMemo(() => (badged() ? <StatusDot tone="accent" /> : null));
  return (
    <IconBadge badge={badge()} class={props.class}>
      <Terminal size={props.size} strokeWidth={stroke()} />
    </IconBadge>
  );
}
