import type { SwarmRun } from "@ren/protocol/ren/swarm";
import { createMemo, createSignal, createUniqueId, Show, untrack } from "solid-js";
import ArrowUp from "@lucide/solid/icons/arrow-up";
import Network from "@lucide/solid/icons/network";
import { i18n, t } from "../../lib/i18n/runtime";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { createInterval } from "../../lib/platform/clock";
import { createBoard, type BoardActions } from "../../lib/swarm/board";
import { createSwarmGit } from "../../lib/swarm/swarmGit";
import type { SwarmStore, SwarmTarget } from "../../lib/swarm/swarmStore";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import type { SwarmEnvironment } from "./environment";
import { GitDialog } from "../git/GitDialog";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DialogHeader } from "../ui/DialogHeader";
import { Pill } from "../ui/Pill";
import { MessagePane } from "../ui/States";
import { StopButton } from "../ui/StopButton";
import { Tabs } from "../ui/Tabs";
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
  const git = createSwarmGit(app.daemon, hostId, run);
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
  const outcome = createMemo(() =>
    finished() ? t("threads.statusSentence.finished") : t("timeline.tool.verb.stopThread.done"),
  );
  const progress = createMemo(() =>
    t("timeline.swarm.progress", { signed: run().signedOffCount, total: run().peers.length }),
  );
  const subtitle = createMemo(() => {
    if (!mobile()) return undefined;
    if (finished()) return progress();
    return i18n().format.list([progress(), board.active() ? elapsed() : outcome()], {
      type: "unit",
      style: "short",
    });
  });
  const notice = createMemo(() =>
    board.online()
      ? board.error()
      : app.daemon.connState() === "reconnecting"
        ? t("settings.hosts.recovering")
        : t("timeline.workflow.offline"),
  );
  const busy = createMemo(() => board.pending() !== null);
  const confirm = createArmConfirm({
    targetKey: () => (board.writable() ? runId : null),
    onConfirm: board.stop,
  });
  const showBoard = createMemo(() => !mobile() || tab() === "board");
  const showPeers = createMemo(() => !mobile() || tab() === "peers");
  return (
    <>
      <div class={mobile() ? styles.phoneHeader : split.headers} data-host-id={hostId ?? ""}>
        <Show when={!mobile()}>
          <div class={split.railHeader}>
            <div class={[split.railTitle, styles.title]}>
              <Network size={16} aria-hidden="true" />
              <span
                class={styles.clip}
                translate="no"
                data-tooltip={run().name}
                data-tooltip-overflow="true"
              >
                {run().name}
              </span>
            </div>
            <Show
              when={board.active()}
              fallback={
                <Pill size="xs" tone={finished() ? "success" : "muted"}>
                  {outcome()}
                </Pill>
              }
            >
              <span class={styles.meta}>{elapsed()}</span>
            </Show>
          </div>
        </Show>
        <DialogHeader
          class={mobile() ? styles.header : split.paneHeader}
          title={mobile() ? run().name : t("timeline.swarm.board")}
          subtitle={subtitle()}
          meta={!mobile() && <span class={styles.meta}>{progress()}</span>}
          closeLabel={t("common.actions.close")}
          closeDisabled={busy()}
          onClose={props.store.close}
          action={
            <Show when={board.active()}>
              <StopButton
                armed={confirm.isArmed()}
                stopping={board.pending() === "stop"}
                class={styles.stop}
                data-arm={runId}
                disabled={!board.writable()}
                aria-label={
                  confirm.isArmed()
                    ? t("timeline.waiting.stopConfirm", { label: run().name })
                    : t("ui.actions.stop")
                }
                data-tooltip={confirm.isArmed() ? undefined : t("ui.actions.stop")}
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
          <div class={styles.notice} role="status">
            {text()}
          </div>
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
            progress={progress()}
            openGit={git.open}
            online={board.online()}
          />
        </div>
        <div
          class={[split.pane, styles.region]}
          hidden={!showBoard()}
          role={mobile() ? "tabpanel" : undefined}
          id={panelId("board")}
          aria-labelledby={mobile() ? tabId("board") : undefined}
        >
          <BaseButton
            class={styles.goal}
            aria-expanded={expanded() ? "true" : "false"}
            onClick={() => setExpanded((value) => !value)}
            data-tooltip={run().goal}
            data-tooltip-overflow="true"
          >
            {run().goal}
          </BaseButton>
          <SwarmFeed
            env={app}
            board={board}
            visible={showBoard()}
            hostId={hostId}
            openGit={git.open}
          />
          <Show when={board.active()}>
            <form
              class={styles.composer}
              onSubmit={(event) => {
                event.preventDefault();
                void board.post();
              }}
            >
              <div class={styles.field}>
                <input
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
                  data-tooltip={board.sendable() ? t("composer.prompt.send") : undefined}
                  pending={board.pending() === "post"}
                  disabled={!board.sendable()}
                >
                  <ArrowUp size={17} aria-hidden="true" />
                </Button>
              </div>
            </form>
          </Show>
        </div>
      </div>
      <GitDialog
        view={git.view()}
        diff={git.diff}
        history={git.history}
        branch={run().branch}
        host={app.daemon.hostPool.hostInfoFor(hostId)}
        ahead={0}
        behind={0}
        isMobile={mobile()}
        getReturnFocusEl={git.returnFocus}
        onViewChange={git.setView}
        onClose={() => git.setView(null)}
      />
    </>
  );
}
