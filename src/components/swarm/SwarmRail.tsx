import type { SwarmRun } from "@ren/protocol/ren/swarm";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Check from "@lucide/solid/icons/check";
import GitBranch from "@lucide/solid/icons/git-branch";
import GitCommitHorizontal from "@lucide/solid/icons/git-commit-horizontal";
import Repeat from "@lucide/solid/icons/repeat";
import { createMemo, Show, untrack } from "solid-js";
import { toHostKey, type HostId } from "../../lib/daemon/hostRef";
import { formatThreadStatusLabel } from "../../lib/daemon/threads";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { peerState } from "../../lib/swarm/board";
import type { createSwarmGit } from "../../lib/swarm/swarmGit";
import type { SwarmEnvironment } from "./environment";
import { BaseButton } from "../ui/BaseButton";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { StateGlyph } from "../ui/StateGlyph";
import styles from "./SwarmDialog.module.css";

export function SwarmRail(props: {
  env: SwarmEnvironment;
  run: SwarmRun;
  progress: string;
  hostId: HostId | null;
  online: boolean;
  openGit: ReturnType<typeof createSwarmGit>["open"];
}) {
  const app = untrack(() => props.env);
  const inactive = "idle";
  const host = createMemo(() => props.hostId);
  const peers = createMemo(() =>
    props.run.peers.map((peer) => ({
      peer,
      state: peerState(peer, host(), app.daemon.threads()),
      claim: props.run.claims.find((c) => c.peer === peer.name)?.path,
    })),
  );
  const attention = createMemo(() => peers().filter((item) => item.state === "needs_input").length);
  return (
    <div class={styles.rail} data-host-id={host() ?? ""}>
      <h3 class={styles.section}>
        {t("timeline.swarm.peers")}
        <span class={attention() ? styles.warn : undefined}>
          {attention() ? t("timeline.swarm.needsInput", { count: attention() }) : props.progress}
        </span>
      </h3>
      <Keyed each={peers()} by={(item) => item.peer.agentId}>
        {(item) => {
          const peer = createMemo(() => item().peer);
          const signed = createMemo(() => item().state === "signed_off");
          const kind = createMemo(() => {
            const state = item().state;
            return state === "stopped" || state === "signed_off" ? inactive : state;
          });
          const label = createMemo(() =>
            signed()
              ? t("timeline.swarm.signedOff")
              : item().state === "stopped"
                ? t("timeline.swarm.stopped")
                : formatThreadStatusLabel(kind()),
          );
          return (
            <BaseButton
              class={styles.row}
              data-peer-state={item().state}
              data-host-id={host() ?? ""}
              onClick={(event) =>
                app.peek(
                  toHostKey(host(), peer().agentId),
                  isKeyboardActivation(event),
                  event.currentTarget,
                )
              }
            >
              <Show
                when={signed()}
                fallback={
                  <StateGlyph kind={kind()} model={peer().model} harness={peer().provider} />
                }
              >
                <Check class={styles.success ?? ""} size={18} aria-hidden="true" />
              </Show>
              <span class={styles.identity} translate="no">
                <span class={styles.clip} data-tooltip={peer().name} data-tooltip-overflow="true">
                  {peer().name}
                </span>
                <Show
                  when={item().claim}
                  fallback={<span class={[styles.meta, styles.clip]}>{peer().model}</span>}
                >
                  {(path) => <MiddleTruncate class={styles.path} text={path()} tooltip />}
                </Show>
              </span>
              <span class={styles.status}>{label()}</span>
            </BaseButton>
          );
        }}
      </Keyed>
      <Show when={props.run.claims.length}>
        <h3 class={styles.section}>
          {t("timeline.swarm.claims")}
          <span>{props.run.claims.length}</span>
        </h3>
        <Keyed each={props.run.claims} by={(c) => JSON.stringify([c.peer, c.path])}>
          {(claim) => (
            <div class={styles.claim} data-host-id={host() ?? ""}>
              <MiddleTruncate text={claim().path} tooltip class={styles.path} />
              <span class={styles.clip} translate="no">
                {claim().peer}
              </span>
            </div>
          )}
        </Keyed>
      </Show>
      <h3 class={styles.section}>{t("rightSidebar.section.git")}</h3>
      <div class={styles.claim}>
        <GitBranch size={14} aria-hidden="true" />
        <MiddleTruncate text={props.run.branch} tooltip class={styles.path} />
      </div>
      <BaseButton
        class={styles.row}
        data-host-id={host() ?? ""}
        disabled={!props.online}
        onClick={(event) => props.openGit("changes", event.currentTarget)}
      >
        <Repeat size={15} aria-hidden="true" />
        <span class={styles.grow}>{t("rightSidebar.git.changes")}</span>
        <ArrowUpRight size={14} aria-hidden="true" />
      </BaseButton>
      <BaseButton
        class={styles.row}
        data-host-id={host() ?? ""}
        disabled={!props.online}
        onClick={(event) => props.openGit("commits", event.currentTarget)}
      >
        <GitCommitHorizontal size={15} aria-hidden="true" />
        <span class={styles.grow}>{t("rightSidebar.git.commits")}</span>
        {props.run.commitCount}
        <ArrowUpRight size={14} aria-hidden="true" />
      </BaseButton>
    </div>
  );
}
