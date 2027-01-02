import { RunHostTag } from "../shared/EntityTags";
import { useRunReference, type RunReference } from "./runReference";
import type { SwarmRun } from "@ren/protocol/ren/swarm";
import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Check from "@lucide/solid/icons/check";
import GitBranch from "@lucide/solid/icons/git-branch";
import Network from "@lucide/solid/icons/network";
import {
  createMemo,
  createSignal,
  createUniqueId,
  Match,
  onCleanup,
  Show,
  Switch,
  useContext,
} from "solid-js";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { swarmPeerFor } from "../../lib/swarm/swarm";
import type { HostId } from "../../lib/daemon/hostRef";
import { i18n, t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending, SLOW_LOADING_DELAY_MS } from "../../lib/pending";
import { formatElapsedRange } from "../../lib/timeFormat";
import type { swarmLaunch } from "../../lib/timeline/daemonTools";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CopyIcon } from "../ui/CopyIcon";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { DelayedSpinner } from "../ui/EmptyPane";
import { Pill } from "../ui/Pill";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import { TurnFooter } from "./TurnFooter";
import row from "./TimelineRow.module.css";
import styles from "./SwarmRow.module.css";

type WorktreeCheck =
  | { kind: "checking"; seq: number; host: HostId | null; runId: string }
  | { kind: "unavailable"; host: HostId | null; runId: string; run: SwarmRun };

function hasInlineGoal(run: SwarmRun) {
  return "goal" in run && typeof run.goal === "string";
}

function useRun(props: RunReference) {
  const store = useContext(PluginFeaturesContext).swarms;
  return useRunReference(props, () =>
    store?.runsFor(props.thread).filter((run) => !swarmPeerFor(run, props.thread)),
  );
}

export function QueuedSwarm(props: RunReference) {
  const { run, host } = useRun(props);
  const name = createMemo(() => run()?.name || t("timeline.swarm.title"));
  return (
    <span class={[styles.line, styles.queued]} data-host-id={host() ?? ""}>
      <Network size={14} strokeWidth={1.85} aria-hidden="true" />
      <span class={styles.clip} translate="no" data-tooltip={name()} data-tooltip-overflow="true">
        <bdi>{name()}</bdi>
      </span>
      <RunHostTag hostId={host()} thread={props.thread} />
    </span>
  );
}

function SwarmBranch(props: { branch: string }) {
  const feedback = createCopyFeedback();
  const branch = createMemo(() => props.branch);
  const copied = createMemo(() => feedback.isCopied(branch()));
  return (
    <BaseButton
      class={styles.branch}
      data-copied={copied() ? "true" : undefined}
      aria-label={
        copied() ? t("git.branch.copiedAria") : t("git.branch.copyAria", { branch: branch() })
      }
      data-tooltip={copied() ? t("common.actions.copied") : t("git.branch.copyTooltip")}
      data-tooltip-overflow-text={copied() ? undefined : branch()}
      onClick={() => void feedback.copy(branch(), branch(), t("git.branch.copiedAria"))}
    >
      <GitBranch size={12} strokeWidth={2} aria-hidden="true" />
      <MiddleTruncate text={branch()} class={styles.branchText} />
      <CopyIcon copied={copied()} size={12} checkClass={styles.copied} />
    </BaseButton>
  );
}

export default function SwarmRow(
  props: RunReference &
    MessageCardRowProps & {
      launch?: ReturnType<typeof swarmLaunch>;
      initialOpen?: boolean;
      searchActive?: boolean | undefined;
    },
) {
  const store = useContext(PluginFeaturesContext).swarms;
  const { run, host } = useRun(props);
  const id = createMemo(() => props.id);
  const name = createMemo(() => run()?.name || props.launch?.name || t("timeline.swarm.title"));
  const peerCount = createMemo(() => {
    const current = run();
    return current ? t("timeline.swarm.peerCount", { count: current.peers.length }) : undefined;
  });
  const terminal = createMemo(() => (run()?.status === "active" ? undefined : run()));
  const pending = createMemo(() => {
    if (!store) return false;
    if (props.launch?.serverId) return store.pending(host());
    return !run() && (store.pending(host()) || store.pending());
  });
  const stalled = createDelayedPending(pending, SLOW_LOADING_DELAY_MS);
  const [worktreeCheck, setWorktreeCheck] = createSignal<WorktreeCheck | null>(null);
  let checkSeq = 0;
  onCleanup(() => {
    checkSeq += 1;
  });
  const activeWorktreeCheck = createMemo(() => {
    const state = worktreeCheck();
    const current = terminal();
    if (!state || !current) return null;
    if (state.host !== host() || state.runId !== current.id) return null;
    if (state.kind === "unavailable" && state.run !== current) return null;
    return state;
  });
  const gitBlocked = useBlockedAction(host, () => store?.available(host()));
  const gitUnavailable = createMemo(() => {
    const blocked = gitBlocked();
    if (blocked) return blocked;
    if (terminal()?.worktreeAvailable === false) return t("timeline.swarm.worktreeUnavailable");
    const check = activeWorktreeCheck();
    if (check?.kind === "checking") return t("timeline.swarm.checkingWorktree");
    if (check?.kind === "unavailable") return t("timeline.swarm.worktreeUnavailable");
    return undefined;
  });
  const bodyId = createUniqueId();
  const open = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    if (run()) store?.open(host(), id(), isKeyboardActivation(event), event.currentTarget);
  };
  const git = (trigger: HTMLElement, sha: string | null = null) => {
    const current = terminal();
    if (!current || !store || gitUnavailable()) return;
    const targetHost = host();
    if (hasInlineGoal(current)) {
      store.setGitTarget({ hostId: targetHost, run: current, trigger, tab: "commits", sha });
      return;
    }
    const seq = ++checkSeq;
    setWorktreeCheck({ kind: "checking", seq, host: targetHost, runId: current.id });
    void store.getGoal(targetHost, current.id).then(
      (detail) => {
        if (seq !== checkSeq) return;
        const latest = terminal();
        if (host() !== targetHost || !latest || latest.id !== current.id) {
          setWorktreeCheck((prev) => (prev?.kind === "checking" && prev.seq === seq ? null : prev));
          return;
        }
        if (detail.worktreeAvailable === false) {
          setWorktreeCheck({
            kind: "unavailable",
            host: targetHost,
            runId: current.id,
            run: latest,
          });
          return;
        }
        setWorktreeCheck((prev) => (prev?.kind === "checking" && prev.seq === seq ? null : prev));
        if (latest.worktreeAvailable === false || gitBlocked() || !store.available(targetHost)) {
          return;
        }
        store.setGitTarget({ hostId: targetHost, run: latest, trigger, tab: "commits", sha });
      },
      () => {
        if (seq === checkSeq) {
          setWorktreeCheck((prev) => (prev?.kind === "checking" && prev.seq === seq ? null : prev));
        }
      },
    );
  };
  const outcome = createMemo(() => {
    const current = terminal();
    if (!current) return "";
    return current.status === "stopped"
      ? t("timeline.swarm.stopped")
      : t("threads.status.finished");
  });
  const counts = createMemo(() => {
    const current = run();
    return current
      ? i18n().format.list(
          [
            t("timeline.swarm.commits", { count: current.commitCount }),
            t("timeline.swarm.peerCount", { count: current.peers.length }),
          ],
          { type: "unit", style: "short" },
        )
      : undefined;
  });
  const heading = () => (
    <>
      <Network size={14} strokeWidth={1.85} aria-hidden="true" />
      <span class={styles.clip} translate="no" data-tooltip={name()} data-tooltip-overflow="true">
        <bdi>{name()}</bdi>
      </span>
    </>
  );
  return (
    <div
      class={[row.threadMessageBlock, props.isTurnStart && row.turnStart]}
      data-host-id={host() ?? ""}
      data-swarm-id={id()}
      data-timeline-key={props.itemKey}
      data-launch-receipt={props.launch ? "" : undefined}
      aria-busy={props.launch?.serverId && pending() && !stalled() ? "true" : undefined}
      data-search-match={props.searchActive ? "active" : undefined}
    >
      <Switch
        fallback={
          <Show
            when={pending() && !stalled()}
            fallback={<div class={row.threadMessageCard}>{t("timeline.swarm.unavailable")}</div>}
          >
            <div class={`${row.threadMessageCard} ${row.threadMessagePending}`} aria-busy="true">
              <DelayedSpinner size={14} label={t("timeline.workflow.loading")} />
            </div>
          </Show>
        }
      >
        <Match when={props.launch}>
          <BaseButton
            class={[row.threadMessageCard, styles.line, styles.receipt]}
            data-host-id={host() ?? ""}
            onClick={open}
            disabled={!run()}
          >
            {heading()}
            <RunHostTag hostId={host()} thread={props.thread} />
            <Pill size="xs" tone="neutral" class={styles.verdict}>
              <span
                class={styles.verdictLabel}
                data-tooltip={t("timeline.swarm.started")}
                data-tooltip-overflow="true"
              >
                {t("timeline.swarm.started")}
              </span>
            </Pill>
            <Show when={peerCount()}>{(count) => <span class={styles.meta}>{count()}</span>}</Show>
            <Show when={run()}>
              <ArrowUpRight
                size={14}
                strokeWidth={1.85}
                class={styles.arrow ?? ""}
                aria-hidden="true"
              />
            </Show>
          </BaseButton>
        </Match>
        <Match when={terminal()}>
          {(current) => {
            const duration = createMemo(() =>
              formatElapsedRange(current().startedAt, current().finishedAt),
            );
            return (
              <>
                <MessageCard
                  bodyId={bodyId}
                  bodyHostId={host()}
                  expandable
                  persistentPreview
                  initialOpen={props.initialOpen}
                  arrival={props.arrival}
                  holdPosition={props.holdPosition}
                  toggleLabel={() => [name(), outcome()].join(" ")}
                  preview={counts()}
                  inlineAction={<RunHostTag hostId={host()} thread={props.thread} />}
                  head={
                    <span class={styles.line}>
                      {heading()}
                      <Pill
                        size="xs"
                        tone={current().status === "stopped" ? "neutral" : "success"}
                        class={styles.verdict}
                      >
                        <Show when={current().status !== "stopped"}>
                          <Check size={11} strokeWidth={2} aria-hidden="true" />
                        </Show>
                        <span
                          class={styles.verdictLabel}
                          data-tooltip={outcome()}
                          data-tooltip-overflow="true"
                        >
                          {outcome()}
                        </span>
                      </Pill>
                    </span>
                  }
                >
                  <div class={styles.details} data-selectable="true">
                    <Show when={current().branch}>
                      {(branch) => <SwarmBranch branch={branch()} />}
                    </Show>
                    <Keyed each={current().recentCommits} by={(commit) => commit.sha}>
                      {(commit) => (
                        <BaseButton
                          class={[styles.line, styles.commit]}
                          data-host-id={host() ?? ""}
                          disabled={Boolean(gitUnavailable())}
                          data-tooltip={gitUnavailable()}
                          aria-description={gitUnavailable()}
                          onClick={(event) => git(event.currentTarget, commit().sha)}
                        >
                          <code translate="no">{commit().shortSha}</code>
                          <span translate="no">
                            <bdi>{commit().subject}</bdi>
                          </span>
                        </BaseButton>
                      )}
                    </Keyed>
                    <div class={[styles.line, styles.actions]}>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-host-id={host() ?? ""}
                        disabled={Boolean(gitUnavailable())}
                        data-tooltip={gitUnavailable()}
                        aria-description={gitUnavailable()}
                        onClick={(event) => git(event.currentTarget)}
                      >
                        {t("rightSidebar.section.git")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-host-id={host() ?? ""}
                        onClick={open}
                      >
                        {t("timeline.swarm.open")}
                      </Button>
                    </div>
                  </div>
                </MessageCard>
                <TurnFooter align="right" timestamp={props.timestamp} duration={duration()} />
              </>
            );
          }}
        </Match>
      </Switch>
    </div>
  );
}
