import type { HostId } from "../../lib/daemon/hostRef";
import { createContext, createMemo, Show } from "solid-js";
import Server from "@lucide/solid/icons/server";
import type { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { IconBadge } from "./IconBadge";
import { tooltipFocusRef } from "../../lib/interaction/tooltip";
import { Pill } from "./Pill";
import { StatusDot } from "./StatusDot";
import styles from "./HostTag.module.css";

export const HostLabelContext = createContext<(id: HostId | null) => string | null>(() => null);

interface HostTagProps {
  label: string | null | undefined;
  status?: ReturnType<typeof describeHostStatus> | undefined;
  tooltip?: string;
  compact?: boolean;
  muted?: boolean;
  class?: string | undefined;
}

export function HostTag(props: HostTagProps) {
  const label = createMemo(() => props.label?.trim());
  const degraded = createMemo(() => (props.status?.tone === "online" ? undefined : props.status));
  const tone = createMemo(() => degraded()?.tone);
  const showDot = createMemo(() => Boolean(tone() && tone() !== "disabled"));
  const hasDetails = createMemo(() => Boolean(props.tooltip || degraded()));

  return (
    <Show when={label()}>
      {(text) => (
        <Pill
          ref={tooltipFocusRef(hasDetails)}
          size="xs"
          tone="muted"
          class={`${styles.tag} ${props.class ?? ""}`}
          data-host-tag=""
          data-compact={props.compact ? "" : undefined}
          data-muted={props.muted ? "" : undefined}
          data-tooltip={props.tooltip || text()}
          data-tooltip-detail={degraded()?.label}
          data-tooltip-overflow={hasDetails() ? undefined : "true"}
        >
          <IconBadge
            badge={
              showDot() ? (
                <StatusDot
                  tone={
                    tone() === "connecting" ? "accent" : tone() === "retrying" ? "warn" : "danger"
                  }
                />
              ) : null
            }
          >
            <Server size={10} strokeWidth={2} aria-hidden="true" />
          </IconBadge>
          <span class={styles.text} translate="no">
            {text()}
          </span>
        </Pill>
      )}
    </Show>
  );
}
