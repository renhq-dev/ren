import { RunHostTag } from "../shared/EntityTags";
import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import type { HostedSwarm } from "../../lib/swarm/swarmStore";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Network from "@lucide/solid/icons/network";
import { createMemo, createSignal, onCleanup, Show, useContext } from "solid-js";
import { toHostKey } from "../../lib/daemon/hostRef";
import { daemonErrorText } from "../../lib/daemon/daemonRpc";
import { useActivityFreeze, useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { formatBgWorkAge } from "../../lib/threads/activeWork";
import { createRowTooltip } from "../../lib/threads/rightSidebarView";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { popoverOpener } from "../../lib/interaction/overlay";
import { createStableOrder } from "../../lib/interaction/stableOrder";
import { Keyed } from "../../lib/keyed";
import { createInterval } from "../../lib/platform/clock";
import { peerState } from "../../lib/swarm/board";
import { swarmPeerFor, swarmSummary } from "../../lib/swarm/swarm";
import { formatFullTimestamp } from "../../lib/timeFormat";
import { BaseButton } from "../ui/BaseButton";
import { StopButton } from "../ui/StopButton";
import { SectionHeader } from "../ui/SectionHeader";
import { GlyphSlot } from "../shared/StateGlyph";
import sidebar from "./RightSidebar.module.css";
import card from "./Workflow.module.css";
import styles from "./SwarmSection.module.css";

interface SectionProps {
  thread: string | null;
  frozen: boolean;
  resetKey: string;
}

function Run(props: SectionProps & { run: HostedSwarm }) {
  const store = useContext(PluginFeaturesContext).swarms;
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => props.run.hostId);
  const run = createMemo(() => store?.lookup(host(), props.run.id) ?? props.run);
  const peer = createMemo(() => swarmPeerFor(props.run, thread()));
  const online = createMemo(() => store?.available(host()));
  const blocked = useBlockedAction(host, online);
  const offline = useActivityFreeze(host, () => !online());
  const active = createMemo(() => run().status === "active");
  const live = createMemo(() => !peer() && active() && !offline());
  const [now, setNow] = createSignal(Date.now());
  createInterval(() => setNow(Date.now()), 1000, {
    when: live,
    immediate: true,
  });
  const started = createMemo(() => formatFullTimestamp(run().startedAt));
  const age = createMemo(() => {
    const { startedAt, finishedAt } = run();
    const endMs = finishedAt ? Date.parse(finishedAt) : Number.NaN;
    return formatBgWorkAge(startedAt, Number.isFinite(endMs) ? endMs : now());
  });
  const rows = createMemo(() =>
    run().peers.map((item) => ({
      id: item.agentId,
      state: peerState(item, host(), store?.threads() ?? []),
    })),
  );
  const summary = createMemo(() => swarmSummary(rows().map((item) => item.state)));
  const detail = createMemo(() => {
    if (offline()) return t("timeline.workflow.offline");
    if (run().status === "stopped") return t("timeline.swarm.statusSentence.stopped");
    if (run().status === "finished") return t("threads.statusSentence.finished");
    return summary().text;
  });
  const [stopping, setStopping] = createSignal(false);
  const [error, setError] = createSignal("");
  const confirm = createArmConfirm({
    targetKey: () => (active() && !blocked() && !stopping() ? run().id : null),
    onConfirm: async (id) => {
      setStopping(true);
      setError("");
      try {
        await store?.stop(host(), id);
      } catch (err) {
        setError(daemonErrorText(err));
      } finally {
        setStopping(false);
      }
    },
  });
  let root: HTMLDivElement | undefined;
  onCleanup(() => {
    if (root?.contains(document.activeElement))
      root.closest<HTMLElement>('[role="dialog"],aside')?.focus({ preventScroll: true });
  });
  const open = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const trigger = popoverOpener(event.currentTarget) ?? event.currentTarget;
    store?.open(host(), run().id, isKeyboardActivation(event), trigger);
  };
  let titleEl: HTMLSpanElement | undefined;
  let detailEl: HTMLSpanElement | undefined;
  const tooltip = createRowTooltip(
    () => [titleEl, detailEl],
    (clipped) => {
      const time = started();
      const startedLine = time ? [t("rightSidebar.activity.started"), time].join(" ") : undefined;
      return {
        text: clipped ? run().name : t("timeline.swarm.open"),
        detail: clipped
          ? [detail(), startedLine].filter(Boolean).join("\n") || undefined
          : startedLine,
      };
    },
  );
  return (
    <Show
      when={peer()}
      fallback={
        <section
          class={sidebar.section}
          aria-label={t("timeline.swarm.title")}
          data-host-id={host() ?? ""}
        >
          <SectionHeader>{t("timeline.swarm.title")}</SectionHeader>
          <div
            ref={(el) => {
              root = el;
            }}
            class={[sidebar.bgCard, card.run]}
            data-swarm-id={run().id}
            data-host-id={host() ?? ""}
            data-offline={offline() || undefined}
          >
            <div class={card.summary}>
              <BaseButton
                class={card.summaryToggle}
                data-host-id={host() ?? ""}
                aria-label={[t("timeline.swarm.open"), run().name, detail()].join(" ")}
                ref={tooltip.ref}
                data-tooltip-no-warm="true"
                data-tooltip={tooltip.content().text}
                data-tooltip-detail={tooltip.content().detail}
                onClick={open}
              />
              <span class={card.summaryIcon} aria-hidden="true">
                <GlyphSlot kind={!offline() && active() ? summary().kind : "idle"}>
                  <Network size={15} strokeWidth={1.85} aria-hidden="true" />
                </GlyphSlot>
              </span>
              <div class={card.summaryTop}>
                <span
                  ref={(el) => {
                    titleEl = el;
                  }}
                  class={card.summaryTitle}
                  translate="no"
                >
                  <bdi>{run().name}</bdi>
                </span>
                <Show when={active()}>
                  <span class={card.summaryAction}>
                    <StopButton
                      class={card.summaryStop}
                      armed={confirm.isArmed()}
                      stopping={stopping()}
                      data-arm={run().id}
                      disabled={Boolean(blocked())}
                      aria-label={
                        stopping()
                          ? t("rightSidebar.activity.stopping", { label: run().name })
                          : confirm.isArmed()
                            ? t("timeline.waiting.stopConfirm", { label: run().name })
                            : t("rightSidebar.activity.stopTarget", { label: run().name })
                      }
                      data-tooltip={blocked() ?? t("ui.actions.stop")}
                      onClick={() => confirm.press()}
                      onBlur={confirm.blur}
                    />
                  </span>
                </Show>
                <ArrowUpRight
                  class={card.summaryChevron ?? ""}
                  size={14}
                  strokeWidth={1.85}
                  aria-hidden="true"
                />
              </div>
              <div class={card.summaryMeta}>
                <RunHostTag hostId={host()} thread={thread()} />
                <span
                  ref={(el) => {
                    detailEl = el;
                  }}
                  class={card.summaryStage}
                  data-tone={!offline() ? summary().kind : undefined}
                >
                  <span class={card.summaryCurrent}>{detail()}</span>
                </span>
                <Show when={age()}>{(text) => <span class={card.age}>{text()}</span>}</Show>
              </div>
              <Show when={rows().length > 0}>
                <span class={card.segments} aria-hidden="true">
                  <Keyed each={rows()} by={(item) => item.id}>
                    {(item) => (
                      <span
                        class={[card.segment, styles.segment]}
                        data-tone={!offline() ? item().state : undefined}
                      />
                    )}
                  </Keyed>
                </span>
              </Show>
            </div>
            <Show when={error()}>
              {(message) => (
                <div class={card.stopError} role="alert">
                  {message()}
                </div>
              )}
            </Show>
          </div>
        </section>
      }
    >
      {(current) => (
        <section class={sidebar.section} data-host-id={host() ?? ""}>
          <BaseButton
            class={[styles.line, styles.link]}
            data-host-id={host() ?? ""}
            data-swarm-id={run().id}
            onClick={open}
            aria-label={[
              t("timeline.swarm.open"),
              run().name,
              current().unreadCount
                ? t("timeline.swarm.unread", { count: current().unreadCount })
                : undefined,
            ]
              .filter(Boolean)
              .join(" ")}
            data-tooltip={current().unreadCount ? t("timeline.swarm.open") : run().name}
            data-tooltip-overflow={current().unreadCount ? undefined : "true"}
            data-tooltip-overflow-text={current().unreadCount ? run().name : undefined}
            data-tooltip-no-warm="true"
          >
            <span class={styles.linkIcon} aria-hidden="true">
              <Network size={15} strokeWidth={1.85} aria-hidden="true" />
            </span>
            <span class={styles.name} translate="no">
              <bdi>{run().name}</bdi>
            </span>
            <span class={styles.linkMeta}>
              <span>
                {current().unreadCount
                  ? t("timeline.swarm.unread", { count: current().unreadCount })
                  : t("timeline.swarm.open")}
              </span>
              <ArrowUpRight size={14} strokeWidth={1.85} aria-hidden="true" />
            </span>
          </BaseButton>
        </section>
      )}
    </Show>
  );
}

export default function SwarmSection(props: SectionProps) {
  const store = useContext(PluginFeaturesContext).swarms;
  const thread = createMemo(() => props.thread);
  const runs = createStableOrder({
    items: () =>
      (store?.runsFor(thread()) ?? []).filter(
        (run) => run.status === "active" || swarmPeerFor(run, thread()),
      ),
    key: (run) => toHostKey(run.hostId, run.id),
    when: () => props.frozen,
    resetKey: () => props.resetKey,
    onAdd: "append",
    onRemove: "keep",
  });
  return (
    <Keyed each={runs()} by={(run) => toHostKey(run.hostId, run.id)}>
      {(run) => <Run {...props} run={run()} />}
    </Keyed>
  );
}
