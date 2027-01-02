import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Check from "@lucide/solid/icons/check";
import GitBranch from "@lucide/solid/icons/git-branch";
import Network from "@lucide/solid/icons/network";
import { createMemo, createUniqueId, Match, Show, Switch, useContext } from "solid-js";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { hostIdFromKey, rawIdFromKey } from "../../lib/daemon/hostRef";
import { i18n, t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending, SLOW_LOADING_DELAY_MS } from "../../lib/pending";
import type { swarmLaunch } from "../../lib/timeline/daemonTools";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CopyIcon } from "../ui/CopyIcon";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { DelayedSpinner } from "../ui/EmptyPane";
import { Pill } from "../ui/Pill";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import row from "./TimelineRow.module.css";
import styles from "./SwarmRow.module.css";

type Reference = { thread: string | null; id: string };

function useRun(props: Reference) {
  const store = useContext(PluginFeaturesContext).swarms;
  return createMemo(() =>
    store
      ?.runsFor(props.thread)
      .find((run) => run.id === props.id && run.originAgentId === rawIdFromKey(props.thread ?? "")),
  );
}

export function QueuedSwarm(props: Reference) {
  const run = useRun(props);
  const name = createMemo(() => run()?.name || t("timeline.swarm.title"));
  return (
    <span class={[styles.line, styles.queued]} data-host-id={hostIdFromKey(props.thread) ?? ""}>
      <Network size={14} strokeWidth={1.85} aria-hidden="true" />
      <span class={styles.clip} translate="no" data-tooltip={name()} data-tooltip-overflow="true">
        <bdi>{name()}</bdi>
      </span>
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
  props: Reference &
    MessageCardRowProps & {
      launch?: ReturnType<typeof swarmLaunch>;
      searchActive?: boolean | undefined;
    },
) {
  const store = useContext(PluginFeaturesContext).swarms;
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const run = useRun(props);
  const id = createMemo(() => props.id);
  const name = createMemo(() => run()?.name || props.launch?.name || t("timeline.swarm.title"));
  const peerCount = createMemo(() => {
    const current = run();
    return current ? t("timeline.swarm.peerCount", { count: current.peers.length }) : undefined;
  });
  const terminal = createMemo(() => (run()?.status === "active" ? undefined : run()));
  const pending = createMemo(() => Boolean(store?.pending(host())));
  const stalled = createDelayedPending(pending, SLOW_LOADING_DELAY_MS);
  const gitBlocked = useBlockedAction(host, () => store?.available(host()));
  const gitUnavailable = createMemo(
    () =>
      gitBlocked() ??
      (terminal()?.worktreeAvailable === false
        ? t("timeline.swarm.worktreeUnavailable")
        : undefined),
  );
  const bodyId = createUniqueId();
  const open = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const owner = thread();
    if (owner) store?.open(owner, id(), isKeyboardActivation(event), event.currentTarget);
  };
  const git = (trigger: HTMLElement, sha: string | null = null) => {
    const current = terminal();
    if (current && !gitUnavailable())
      store?.setGitTarget({ hostId: host(), run: current, trigger, tab: "commits", sha });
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
          {(current) => (
            <MessageCard
              bodyId={bodyId}
              bodyHostId={host()}
              expandable
              persistentPreview
              arrival={props.arrival}
              holdPosition={props.holdPosition}
              timestamp={props.timestamp}
              toggleLabel={() => [name(), outcome()].join(" ")}
              preview={counts()}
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
                <Show when={current().branch}>{(branch) => <SwarmBranch branch={branch()} />}</Show>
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
                  <Button size="sm" variant="secondary" data-host-id={host() ?? ""} onClick={open}>
                    {t("timeline.swarm.open")}
                  </Button>
                </div>
              </div>
            </MessageCard>
          )}
        </Match>
      </Switch>
    </div>
  );
}
