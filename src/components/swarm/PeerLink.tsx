import type { SwarmPeer } from "@ren/protocol/ren/swarm";
import { createMemo, Show } from "solid-js";
import { toHostKey, type HostId } from "../../lib/daemon/hostRef";
import { formatThreadLinkLabel } from "../../lib/daemon/threadLinks";
import { resolveModelBrand } from "../../lib/harnesses/models";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { ModelIcon } from "../shared/BrandIcons";
import { BaseButton } from "../ui/BaseButton";
import type { SwarmEnvironment } from "./environment";
import styles from "./SwarmDialog.module.css";

export function PeerLink(props: {
  name: string;
  peers: readonly SwarmPeer[];
  hostId: HostId | null;
  peek: SwarmEnvironment["peek"];
  icon?: boolean;
}) {
  const peer = createMemo(() => props.peers.find((item) => item.name === props.name));
  const mention = createMemo(() => formatThreadLinkLabel(props.name));
  const host = createMemo(() => props.hostId);
  const peek = createMemo(() => props.peek);
  return (
    <Show
      when={peer()}
      fallback={
        <span translate="no">
          <bdi>{props.name}</bdi>
        </span>
      }
    >
      {(target) => (
        <BaseButton
          class={styles.peerLink}
          data-host-id={host() ?? ""}
          aria-label={t("timeline.card.peekTarget", { label: mention() })}
          data-tooltip={target().name}
          data-tooltip-overflow="true"
          onClick={(event) =>
            peek()(
              toHostKey(host(), target().agentId),
              isKeyboardActivation(event),
              event.currentTarget,
            )
          }
        >
          <Show when={props.icon}>
            <ModelIcon
              brand={resolveModelBrand(target().model, target().provider)}
              label={target().model}
              size={16}
            />
          </Show>
          <span class={styles.clip} translate="no">
            <bdi>{mention()}</bdi>
          </span>
        </BaseButton>
      )}
    </Show>
  );
}
