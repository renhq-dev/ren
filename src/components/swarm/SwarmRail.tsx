import type { SwarmRun } from "@ren/protocol/ren/swarm";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Check from "@lucide/solid/icons/check";
import GitBranch from "@lucide/solid/icons/git-branch";
import GitCommitHorizontal from "@lucide/solid/icons/git-commit-horizontal";
import GitCompareArrows from "@lucide/solid/icons/git-compare-arrows";
import {
  createDiffComparison,
  formatGitCount,
  summarizeDiffFiles,
} from "../../lib/git/locationDiff";
import { resolveModelIconLabel } from "../../lib/harnesses/models";
import { PeerLink } from "./PeerLink";
import { createMemo, Show, untrack } from "solid-js";
import { toHostKey, type HostId } from "../../lib/daemon/hostRef";
import { formatThreadStatusLabel } from "../../lib/daemon/threads";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { peerState } from "../../lib/swarm/board";
import type { createSwarmGit } from "../../lib/swarm/swarmGit";
import type { SwarmEnvironment } from "./environment";
import { DiffCounts } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { SectionHeader } from "../ui/SectionHeader";
import { StateGlyph } from "../shared/StateGlyph";
import styles from "./SwarmDialog.module.css";

export function SwarmRail(props: {
  env: SwarmEnvironment;
  run: SwarmRun;
  hostId: HostId | null;
  online: boolean;
  openGit: ReturnType<typeof createSwarmGit>["open"];
}) {
  const app = untrack(() => props.env);
  const inactive = "idle";
  const host = createMemo(() => props.hostId);
  const blocked = useBlockedAction(host, () => props.online);
  const peers = createMemo(() =>
    props.run.peers.map((peer) => ({
      peer,
      state: peerState(peer, host(), app.daemon.threads()),
    })),
  );
  const diff = createDiffComparison({
    hostId: host,
    cwd: () => props.run.worktree,
    compareRef: () => props.run.baseCommit,
    client: () => app.daemon.getClientForHost(host()),
    clientEpoch: () => app.daemon.epochForHost(host()),
    connState: app.daemon.connState,
    enabled: () => props.online,
  });
  const counts = createMemo(() => summarizeDiffFiles(diff.files()));
  const openGit = createMemo(() => props.openGit);
  const fadeRef = scrollFadeRef({ observeMutations: true });
  return (
    <div ref={fadeRef} class={styles.rail} data-host-id={host() ?? ""}>
      <SectionHeader as="h3" class={styles.section}>
        {t("timeline.swarm.peers")}
      </SectionHeader>
      <Keyed each={peers()} by={(item) => item.peer.agentId}>
        {(item) => {
          const peer = createMemo(() => item().peer);
          const model = createMemo(() =>
            resolveModelIconLabel(app.catalog(host()), peer().provider, peer().model),
          );
          const signed = createMemo(() => item().state === "signed_off");
          const kind = createMemo(() => {
            const state = item().state;
            return state === "stopped" || state === "signed_off" ? inactive : state;
          });
          const exception = createMemo(() => kind() === "needs_input" || kind() === "failed");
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
                <Check class={styles.success ?? ""} size={18} strokeWidth={2} aria-hidden="true" />
              </Show>
              <span class={styles.identity} translate="no">
                <span class={styles.clip} data-tooltip={peer().name} data-tooltip-overflow="true">
                  <bdi>{peer().name}</bdi>
                </span>
                <span
                  class={[styles.meta, styles.clip]}
                  data-tooltip={model()}
                  data-tooltip-overflow="true"
                >
                  {model()}
                </span>
              </span>
              <span class={exception() ? styles.status : styles.srOnly}>{label()}</span>
            </BaseButton>
          );
        }}
      </Keyed>
      <SectionHeader as="h3" class={styles.section}>
        {t("rightSidebar.section.git")}
      </SectionHeader>
      <div class={styles.claim}>
        <GitBranch size={14} strokeWidth={1.85} aria-hidden="true" />
        <MiddleTruncate text={props.run.branch} tooltip class={styles.path} />
      </div>
      <BaseButton
        class={styles.row}
        data-host-id={host() ?? ""}
        disabled={Boolean(blocked())}
        data-tooltip={blocked()}
        onClick={(event) => openGit()("changes", event.currentTarget)}
      >
        <GitCompareArrows size={15} strokeWidth={1.85} aria-hidden="true" />
        <span class={styles.grow}>{t("rightSidebar.git.changes")}</span>
        <DiffCounts
          added={counts().additions}
          removed={counts().deletions}
          hideZero
          format={formatGitCount}
        />
        <ChevronRight size={14} strokeWidth={1.85} aria-hidden="true" />
      </BaseButton>
      <BaseButton
        class={styles.row}
        data-host-id={host() ?? ""}
        disabled={Boolean(blocked())}
        data-tooltip={blocked()}
        onClick={(event) => openGit()("commits", event.currentTarget)}
      >
        <GitCommitHorizontal size={15} strokeWidth={1.85} aria-hidden="true" />
        <span class={styles.grow}>{t("rightSidebar.git.commits")}</span>
        <span class={styles.meta}>{props.run.commitCount}</span>
        <ChevronRight size={14} strokeWidth={1.85} aria-hidden="true" />
      </BaseButton>
      <Show when={props.run.claims.length}>
        <SectionHeader as="h3" class={styles.section}>
          {t("timeline.swarm.claims")}
        </SectionHeader>
        <Keyed each={props.run.claims} by={(c) => JSON.stringify([c.peer, c.path])}>
          {(claim) => (
            <div class={styles.claim} data-host-id={host() ?? ""}>
              <MiddleTruncate text={claim().path} tooltip class={styles.path} />
              <PeerLink
                name={claim().peer}
                peers={props.run.peers}
                hostId={host()}
                peek={app.peek}
              />
            </div>
          )}
        </Keyed>
      </Show>
    </div>
  );
}
