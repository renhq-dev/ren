import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Network from "@lucide/solid/icons/network";
import { createMemo, createUniqueId, Match, Show, Switch, useContext } from "solid-js";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { hostIdFromKey, rawIdFromKey } from "../../lib/daemon/hostRef";
import { i18n, t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending, SLOW_LOADING_DELAY_MS } from "../../lib/pending";
import type { swarmLaunch } from "../../lib/timeline/daemonTools";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { DelayedSpinner } from "../ui/EmptyPane";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import { TurnFooter, TurnFooterReserve } from "./TurnFooter";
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
    <span class={styles.line} data-host-id={hostIdFromKey(props.thread) ?? ""}>
      <Network size={14} aria-hidden="true" />
      <span class={styles.clip} translate="no" data-tooltip={name()} data-tooltip-overflow="true">
        {name()}
      </span>
    </span>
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
  const bodyId = createUniqueId();
  const open = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const owner = thread();
    if (owner) store?.open(owner, id(), isKeyboardActivation(event), event.currentTarget);
  };
  const git = (trigger: HTMLElement, sha: string | null = null) => {
    const current = terminal();
    if (current && !gitBlocked())
      store?.setGitTarget({ hostId: host(), run: current, trigger, tab: "commits", sha });
  };
  const outcome = createMemo(() => {
    const current = terminal();
    if (!current) return "";
    return current.status === "stopped"
      ? t("timeline.swarm.statusSentence.stopped")
      : t("threads.statusSentence.finished");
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
      <Network size={15} aria-hidden="true" />
      <span class={styles.clip} translate="no" data-tooltip={name()} data-tooltip-overflow="true">
        {name()}
      </span>
    </>
  );
  return (
    <div
      class={[row.threadMessageBlock, props.isTurnStart && row.turnStart]}
      data-host-id={host() ?? ""}
      data-swarm-id={id()}
      data-timeline-key={props.itemKey}
      data-search-match={props.searchActive ? "active" : undefined}
    >
      <Switch
        fallback={
          <Show
            when={pending() && !stalled()}
            fallback={<div class={row.threadMessageCard}>{t("timeline.swarm.unavailable")}</div>}
          >
            <>
              <div class={`${row.threadMessageCard} ${row.threadMessagePending}`} aria-busy="true">
                <DelayedSpinner size={14} label={t("timeline.workflow.loading")} />
              </div>
              <TurnFooterReserve />
            </>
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
            <span class={[styles.meta, peerCount() && styles.started]}>
              {t("timeline.swarm.started")}
            </span>
            <Show when={peerCount()}>{(count) => <span class={styles.meta}>{count()}</span>}</Show>
            <ArrowUpRight size={14} aria-hidden="true" />
          </BaseButton>
        </Match>
        <Match when={terminal()}>
          {(current) => (
            <>
              <MessageCard
                bodyId={bodyId}
                bodyHostId={host()}
                expandable
                persistentPreview
                arrival={props.arrival}
                holdPosition={props.holdPosition}
                toggleLabel={() => [name(), outcome()].join(" ")}
                preview={counts()}
                head={
                  <span class={[styles.line, styles.summary]} data-outcome={current().status}>
                    {heading()}
                    <span class={styles.meta}>{outcome()}</span>
                  </span>
                }
              >
                <div class={styles.details}>
                  <MiddleTruncate class={styles.branch} text={current().branch} tooltip />
                  <Keyed each={current().recentCommits} by={(commit) => commit.sha}>
                    {(commit) => (
                      <BaseButton
                        class={[styles.line, styles.commit]}
                        data-host-id={host() ?? ""}
                        disabled={Boolean(gitBlocked())}
                        data-tooltip={gitBlocked()}
                        aria-description={gitBlocked()}
                        onClick={(event) => git(event.currentTarget, commit().sha)}
                      >
                        <code translate="no">{commit().shortSha}</code>
                        <span translate="no">{commit().subject}</span>
                      </BaseButton>
                    )}
                  </Keyed>
                  <div class={[styles.line, styles.actions]}>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-host-id={host() ?? ""}
                      disabled={Boolean(gitBlocked())}
                      data-tooltip={gitBlocked()}
                      aria-description={gitBlocked()}
                      onClick={(event) => git(event.currentTarget)}
                    >
                      {t("rightSidebar.section.git")}
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-host-id={host() ?? ""}
                      onClick={open}
                    >
                      {t("timeline.swarm.open")}
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </MessageCard>
              <TurnFooter text="" align="right" timestamp={props.timestamp} />
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}
