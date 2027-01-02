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
import { formatThreadStatusLabel, type ThreadStatusKind } from "../../lib/daemon/threads";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { i18n, t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { peerState, type SwarmWorktreeState } from "../../lib/swarm/board";
import type { createSwarmGit } from "../../lib/swarm/swarmGit";
import { formatDuration } from "../../lib/timeFormat";
import type { SwarmEnvironment } from "./environment";
import { DiffCounts } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { ErrorBanner } from "../ui/Notice";
import { SectionHeader } from "../ui/SectionHeader";
import { StateGlyph } from "../shared/StateGlyph";
import styles from "./SwarmDialog.module.css";

const LAG_UNREAD_THRESHOLD = 3;
const LAG_SILENT_MS = 2 * 60_000;

export function SwarmRail(props: {
  env: SwarmEnvironment;
  run: SwarmRun;
  hostId: HostId | null;
  online: boolean;
  worktreeState: SwarmWorktreeState;
  retryWorktree: () => void;
  now: number;
  openGit: ReturnType<typeof createSwarmGit>["open"];
}) {
  const app = untrack(() => props.env);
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
    enabled: () => props.online && props.worktreeState === "available",
    includeBodies: () => false,
  });
  const effectiveWorktreeState = createMemo<SwarmWorktreeState>(() =>
    props.worktreeState === "available" && props.run.status !== "active" && Boolean(diff.error())
      ? "unavailable"
      : props.worktreeState,
  );
  const gitBlocked = createMemo(() => {
    const offline = blocked();
    if (offline) return offline;
    const state = effectiveWorktreeState();
    if (state === "checking") return t("timeline.swarm.checkingWorktree");
    if (state === "unavailable" || state === "error")
      return t("timeline.swarm.worktreeUnavailable");
    return undefined;
  });
  const counts = createMemo(() =>
    effectiveWorktreeState() === "available"
      ? summarizeDiffFiles(diff.files())
      : { additions: 0, deletions: 0 },
  );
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
          const state = createMemo(() => item().state);
          const model = createMemo(() =>
            resolveModelIconLabel(app.catalog(host()), peer().provider, peer().model),
          );
          const signed = createMemo(() => state() === "signed_off");
          const kind = createMemo<ThreadStatusKind>(() => {
            const current = state();
            if (current === "stopped" || current === "signed_off") return "idle";
            if (current === "stalled") return "needs_input";
            return current;
          });
          const escalated = createMemo(
            () => state() === "idle" && Boolean(peer().idleNudgedAt || peer().cancelledAt),
          );
          const showStatus = createMemo(() => {
            const current = state();
            return (
              current === "needs_input" ||
              current === "failed" ||
              current === "stalled" ||
              current === "idle"
            );
          });
          const label = createMemo(() => {
            const current = state();
            if (current === "signed_off") return t("timeline.swarm.signedOff");
            if (current === "stopped") return t("timeline.swarm.stopped");
            if (current === "stalled") return t("timeline.swarm.stalled");
            return formatThreadStatusLabel(kind());
          });
          const silentMs = createMemo(() => {
            const current = peer();
            if (current.status !== "active") return 0;
            const anchor = current.lastActivityAt ?? current.lastReadAt;
            const ts = anchor ? Date.parse(anchor) : Number.NaN;
            return Number.isFinite(ts) ? Math.max(0, props.now - ts) : 0;
          });
          const unreadCount = createMemo(() => {
            const current = peer();
            return current.status === "active" ? current.unreadCount : 0;
          });
          const lagging = createMemo(
            () =>
              peer().status === "active" &&
              (unreadCount() >= LAG_UNREAD_THRESHOLD ||
                (unreadCount() > 0 && silentMs() >= LAG_SILENT_MS)),
          );
          const cue = createMemo(() => {
            const current = state();
            const showCue = current === "stalled" || current === "idle" || lagging();
            if (!showCue) return "";
            const parts: string[] = [];
            const unread = unreadCount();
            if (unread > 0) parts.push(t("timeline.swarm.unread", { count: unread }));
            const silent = silentMs();
            if (silent >= 60_000) {
              const rounded = Math.floor(silent / 60_000) * 60_000;
              const duration = formatDuration(rounded);
              if (duration) parts.push(duration);
            }
            if (!parts.length) return "";
            return i18n().format.list(parts, { type: "unit", style: "short" });
          });
          return (
            <BaseButton
              class={styles.row}
              data-peer-state={state()}
              data-peer-escalated={escalated() ? "true" : undefined}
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
              <Show
                when={showStatus() || cue()}
                fallback={<span class={styles.srOnly}>{label()}</span>}
              >
                <span class={styles.peerStatus}>
                  <span class={showStatus() ? styles.status : styles.srOnly}>{label()}</span>
                  <Show when={cue()}>
                    {(text) => (
                      <span
                        class={[styles.meta, styles.clip]}
                        data-tooltip={text()}
                        data-tooltip-overflow="true"
                      >
                        {text()}
                      </span>
                    )}
                  </Show>
                </span>
              </Show>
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
        disabled={Boolean(gitBlocked())}
        data-tooltip={gitBlocked()}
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
        disabled={Boolean(gitBlocked())}
        data-tooltip={gitBlocked()}
        onClick={(event) => openGit()("commits", event.currentTarget)}
      >
        <GitCommitHorizontal size={15} strokeWidth={1.85} aria-hidden="true" />
        <span class={styles.grow}>{t("rightSidebar.git.commits")}</span>
        <span class={styles.meta}>{props.run.commitCount}</span>
        <ChevronRight size={14} strokeWidth={1.85} aria-hidden="true" />
      </BaseButton>
      <Show when={props.online && effectiveWorktreeState() === "error"}>
        <ErrorBanner
          class={styles.railError}
          message={t("timeline.swarm.worktreeCheckFailed")}
          action={t("timeline.state.retry")}
          onAction={props.retryWorktree}
        />
      </Show>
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
