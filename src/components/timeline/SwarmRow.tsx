import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Network from "@lucide/solid/icons/network";
import { createMemo, createUniqueId, Match, Show, Switch, useContext } from "solid-js";
import { hostIdFromKey, rawIdFromKey } from "../../lib/daemon/hostRef";
import { i18n, t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { swarmProgress } from "../../lib/swarm/swarm";
import { SwarmContext } from "../../lib/swarm/swarmStore";
import type { swarmLaunch } from "../../lib/timeline/daemonTools";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import { TurnFooter } from "./TurnFooter";
import row from "./TimelineRow.module.css";
import styles from "./SwarmRow.module.css";

type Reference = { thread: string | null; id: string };

function useRun(props: Reference) {
  const store = useContext(SwarmContext);
  return createMemo(() =>
    store
      ?.runsFor(props.thread)
      .find((run) => run.id === props.id && run.originAgentId === rawIdFromKey(props.thread ?? "")),
  );
}

export function QueuedSwarm(props: Reference) {
  const run = useRun(props);
  return (
    <span class={styles.line} data-host-id={hostIdFromKey(props.thread) ?? ""}>
      <Network size={14} aria-hidden="true" />
      <span class={styles.clip}>{run()?.name || t("timeline.swarm.title")}</span>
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
  const store = useContext(SwarmContext);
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
  const canGit = createMemo(() => store?.available(host()));
  const bodyId = createUniqueId();
  const open = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const owner = thread();
    if (owner) store?.open(owner, id(), isKeyboardActivation(event), event.currentTarget);
  };
  const git = (trigger: HTMLElement, sha: string | null = null) => {
    const current = terminal();
    if (current && canGit())
      store?.setGitTarget({ hostId: host(), run: current, trigger, tab: "commits", sha });
  };
  const progress = createMemo(() => {
    const current = terminal();
    if (!current) return "";
    return current.status === "stopped"
      ? t("timeline.tool.verb.stopThread.done")
      : swarmProgress(current);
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
      <Switch fallback={<div class={row.threadMessageCard}>{t("timeline.swarm.unavailable")}</div>}>
        <Match when={props.launch}>
          <BaseButton
            class={[row.threadMessageCard, styles.line, styles.receipt]}
            data-host-id={host() ?? ""}
            onClick={open}
            aria-label={[name(), t("timeline.swarm.started"), peerCount()]
              .filter(Boolean)
              .join(" ")}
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
                toggleLabel={() => [name(), progress()].join(" ")}
                preview={counts()}
                head={
                  <span class={[styles.line, styles.summary]} data-outcome={current().status}>
                    {heading()}
                    <span class={styles.meta}>{progress()}</span>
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
                        disabled={!canGit()}
                        onClick={(event) => git(event.currentTarget, commit().sha)}
                      >
                        <code>{commit().shortSha}</code>
                        <span translate="no">{commit().subject}</span>
                      </BaseButton>
                    )}
                  </Keyed>
                  <div class={[styles.line, styles.actions]}>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-host-id={host() ?? ""}
                      disabled={!canGit()}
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
