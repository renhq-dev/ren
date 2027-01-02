import type { SwarmRun } from "@ren/protocol/ren/swarm";
import { createMemo, createSignal, createUniqueId, Show, untrack } from "solid-js";
import ArrowUp from "@lucide/solid/icons/arrow-up";
import Network from "@lucide/solid/icons/network";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { createInterval } from "../../lib/platform/clock";
import { createBoard, peerState, type BoardActions } from "../../lib/swarm/board";
import { swarmSummary } from "../../lib/swarm/swarm";
import type { createSwarmGit } from "../../lib/swarm/swarmGit";
import type { SwarmStore, SwarmTarget } from "../../lib/swarm/swarmStore";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import type { SwarmEnvironment } from "./environment";
import { HostTag } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { Callout } from "../ui/Callout";
import { DialogHeader } from "../ui/DialogHeader";
import { Pill } from "../ui/Pill";
import { MessagePane } from "../ui/EmptyPane";
import { StopButton } from "../ui/StopButton";
import { Tabs } from "../ui/Tabs";
import form from "../ui/FormControls.module.css";
import split from "../ui/SplitDialog.module.css";
import { SwarmRail } from "./SwarmRail";
import { SwarmFeed } from "./SwarmFeed";
import styles from "./SwarmDialog.module.css";

interface Props extends BoardActions {
  env: SwarmEnvironment;
  target: SwarmTarget;
  store: SwarmStore;
}

export default function SwarmDialog(props: Props) {
  const run = createMemo(() => props.store.lookup(props.target.hostId, props.target.runId));
  return (
    <Show
      when={run()}
      fallback={
        <>
          <DialogHeader
            title={t("timeline.swarm.board")}
            meta={
              <Show when={props.target.hostId}>
                {(id) => (
                  <HostTag size={props.env.mobile() ? "compact" : "default"} hostId={id()} />
                )}
              </Show>
            }
            closeLabel={t("common.actions.close")}
            onClose={props.store.close}
          />
          <MessagePane title={t("timeline.swarm.unavailable")} />
        </>
      }
    >
      {(current) => <Board {...props} run={current()} />}
    </Show>
  );
}

type Tab = "board" | "peers";

function Board(props: Props & { run: SwarmRun }) {
  const app = untrack(() => props.env);
  const mobile = app.mobile;
  const target = untrack(() => props.target);
  const { hostId, runId } = target;
  const run = createMemo(() => props.run);
  const board = untrack(() => createBoard(props.store, target, run, props));
  const store = untrack(() => props.store);
  const openGit: ReturnType<typeof createSwarmGit>["open"] = (tab, trigger, sha = null) => {
    store.setGitTarget({ hostId, run: run(), tab, trigger, sha });
  };
  const [expanded, setExpanded] = createSignal(false);
  const [tab, setTab] = createSignal<Tab>("board");
  const tabs = createMemo(() => [
    { id: "board" as const, label: t("timeline.swarm.board") },
    { id: "peers" as const, label: t("timeline.swarm.peers") },
  ]);
  const tabIds = { board: createUniqueId(), peers: createUniqueId() };
  const panelIds = { board: createUniqueId(), peers: createUniqueId() };
  const tabId = (key: Tab) => tabIds[key];
  const panelId = (key: Tab) => panelIds[key];
  const [now, setNow] = createSignal(Date.now());
  createInterval(() => setNow(Date.now()), 1000, { when: board.active });
  const elapsed = createMemo(() => formatElapsedSeconds(now() - Date.parse(run().startedAt)));
  const finished = createMemo(() => run().status === "finished");
  const outcomePill = () => (
    <Pill size="xs" tone={finished() ? "success" : "muted"}>
      {finished()
        ? t("threads.statusSentence.finished")
        : t("timeline.swarm.statusSentence.stopped")}
    </Pill>
  );
  const summary = createMemo(() =>
    swarmSummary(run().peers.map((peer) => peerState(peer, hostId, app.daemon.threads()))),
  );

  const routeHealthy = createMemo(() => {
    app.daemon.epochForHost(hostId);
    return (
      app.daemon.connState() === "connected" &&
      (!hostId || app.daemon.getClientForHost(hostId) !== null)
    );
  });
  const notice = createMemo(() =>
    board.online() ? board.error() : routeHealthy() ? t("timeline.swarm.unavailable") : null,
  );
  const blocked = useBlockedAction(() => hostId, board.online);
  const stopping = createMemo(() => board.pending() === "stop");
  const busy = createMemo(() => board.pending() !== null);
  const confirm = createArmConfirm({
    targetKey: () => (!blocked() && board.writable() ? runId : null),
    onConfirm: board.stop,
  });
  const showBoard = createMemo(() => !mobile() || tab() === "board");
  const showPeers = createMemo(() => !mobile() || tab() === "peers");
  return (
    <>
      <div class={mobile() ? styles.phoneHeader : split.headers} data-host-id={hostId ?? ""}>
        <Show when={!mobile()}>
          <div class={split.railHeader}>
            <h2 class={[split.railTitle, styles.title]}>
              <Network size={16} strokeWidth={1.85} aria-hidden="true" />
              <span
                class={styles.clip}
                translate="no"
                data-tooltip={run().name}
                data-tooltip-overflow="true"
              >
                <bdi>{run().name}</bdi>
              </span>
            </h2>
            <Show when={board.active()} fallback={outcomePill()}>
              <span class={styles.meta}>{elapsed()}</span>
            </Show>
          </div>
        </Show>
        <DialogHeader
          class={mobile() ? styles.header : split.paneHeader}
          title={mobile() ? run().name : t("timeline.swarm.board")}
          titleContent={
            mobile() ? (
              <span translate="no">
                <bdi>{run().name}</bdi>
              </span>
            ) : undefined
          }
          meta={
            <Show when={hostId || run().originServerId}>
              <HostTag size={mobile() ? "compact" : "default"} hostId={hostId} />
            </Show>
          }
          subtitle={
            <Show when={mobile()}>
              <Show when={board.active()} fallback={outcomePill()}>
                <Show when={board.online()} fallback={elapsed()}>
                  <span class={styles.clip}>
                    <span data-activity={summary().kind}>{summary().text}</span>{" "}
                    <span class={styles.detail}>{elapsed()}</span>
                  </span>
                </Show>
              </Show>
            </Show>
          }
          closeLabel={t("common.actions.close")}
          closeDisabled={busy()}
          onClose={props.store.close}
          action={
            <Show when={board.active()}>
              <StopButton
                armed={confirm.isArmed()}
                stopping={stopping()}
                class={styles.stop}
                data-arm={runId}
                disabled={Boolean(blocked()) || !board.writable()}
                aria-label={
                  stopping()
                    ? t("rightSidebar.activity.stopping", { label: run().name })
                    : confirm.isArmed()
                      ? t("timeline.waiting.stopConfirm", { label: run().name })
                      : t("rightSidebar.activity.stopTarget", { label: run().name })
                }
                data-tooltip={blocked() ?? (board.writable() ? t("ui.actions.stop") : undefined)}
                onClick={() => confirm.press()}
                onBlur={confirm.blur}
              />
            </Show>
          }
        />
        <Show when={mobile()}>
          <Tabs
            variant="underline"
            items={tabs()}
            stretch
            class={styles.tabs}
            value={tab()}
            aria-label={run().name}
            onChange={setTab}
            tabId={tabId}
            panelId={panelId}
          />
        </Show>
      </div>
      <Show when={notice()}>
        {(text) => (
          <Callout
            variant="banner"
            tone={board.error() ? "danger" : "warn"}
            role="status"
            class={styles.notice}
          >
            {text()}
          </Callout>
        )}
      </Show>
      <div class={mobile() ? styles.phone : split.split} data-host-id={hostId ?? ""}>
        <div
          class={[!mobile() && split.rail, styles.region]}
          hidden={!showPeers()}
          role={mobile() ? "tabpanel" : undefined}
          id={panelId("peers")}
          aria-labelledby={mobile() ? tabId("peers") : undefined}
        >
          <SwarmRail
            env={app}
            run={run()}
            hostId={hostId}
            openGit={openGit}
            online={board.online()}
            worktreeState={board.worktreeState()}
            retryWorktree={board.retryWorktree}
            now={now()}
          />
        </div>
        <div
          class={[split.pane, styles.region]}
          hidden={!showBoard()}
          role={mobile() ? "tabpanel" : undefined}
          id={panelId("board")}
          aria-labelledby={mobile() ? tabId("board") : undefined}
        >
          <Show when={board.goal()}>
            {(text) => (
              <BaseButton
                class={styles.goal}
                aria-expanded={expanded() ? "true" : "false"}
                onClick={() => setExpanded((value) => !value)}
              >
                {text()}
              </BaseButton>
            )}
          </Show>
          <SwarmFeed
            env={app}
            board={board}
            visible={showBoard()}
            hostId={hostId}
            peers={run().peers}
            now={now()}
          />
          <Show when={board.active()}>
            <form
              class={styles.composer}
              onSubmit={(event) => {
                event.preventDefault();
                if (!blocked()) void board.post();
              }}
            >
              <div class={[form.inputFrame, styles.field]}>
                <input
                  type="text"
                  name="swarm-note"
                  enterkeyhint="send"
                  class={form.framedInput}
                  value={board.draft()}
                  maxlength={8192}
                  readonly={busy()}
                  aria-label={t("timeline.swarm.note")}
                  placeholder={t("timeline.swarm.note")}
                  onInput={(event) => board.setDraft(event.currentTarget.value)}
                  onKeyDown={blockRepeatedEnter}
                />
                <Button
                  icon
                  variant="primary"
                  size="sm"
                  type="submit"
                  class={styles.send}
                  aria-label={t("composer.prompt.send")}
                  data-tooltip={
                    blocked() ?? (board.sendable() ? t("composer.prompt.send") : undefined)
                  }
                  pending={board.pending() === "post"}
                  disabled={Boolean(blocked()) || !board.sendable()}
                >
                  <ArrowUp size={17} strokeWidth={2} aria-hidden="true" />
                </Button>
              </div>
            </form>
          </Show>
        </div>
      </div>
    </>
  );
}
