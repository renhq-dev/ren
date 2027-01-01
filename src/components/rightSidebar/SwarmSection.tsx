import type { SwarmRun } from "@ren/protocol/ren/swarm";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Check from "@lucide/solid/icons/check";
import Network from "@lucide/solid/icons/network";
import { createMemo, createSignal, Show, useContext } from "solid-js";
import { hostIdFromKey, rawIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { formatThreadStatusLabel } from "../../lib/daemon/threads";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { popoverOpener } from "../../lib/interaction/overlay";
import { createStableOrder } from "../../lib/interaction/stableOrder";
import { Keyed } from "../../lib/keyed";
import { createInterval } from "../../lib/platform/clock";
import { peerState } from "../../lib/swarm/board";
import { swarmProgress } from "../../lib/swarm/swarm";
import { SwarmContext } from "../../lib/swarm/swarmStore";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { SectionHeader } from "../ui/SectionHeader";
import { StateGlyph } from "../ui/StateGlyph";
import sidebar from "./RightSidebar.module.css";
import styles from "./SwarmSection.module.css";

interface SectionProps {
  thread: string | null;
  frozen: boolean;
  resetKey: string;
  onPeek?: ((thread: string, byKeyboard: boolean, trigger: HTMLElement) => void) | undefined;
}

function Run(props: SectionProps & { run: SwarmRun }) {
  const store = useContext(SwarmContext);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const run = createMemo(() => store?.lookup(host(), props.run.id) ?? props.run);
  const peer = createMemo(() =>
    run().peers.find((item) => item.agentId === rawIdFromKey(thread() ?? "")),
  );
  const online = createMemo(() => store?.available(host()));
  const [now, setNow] = createSignal(Date.now());
  createInterval(() => setNow(Date.now()), 1000, {
    when: () => !peer() && run().status === "active" && Boolean(online()),
  });
  const elapsed = createMemo(() => {
    const { startedAt, finishedAt } = run();
    return formatElapsedSeconds(
      (finishedAt ? Date.parse(finishedAt) : now()) - Date.parse(startedAt),
    );
  });
  const rows = createMemo(() =>
    run()
      .peers.map((item) => ({
        peer: item,
        state: peerState(item, host(), store?.threads() ?? []),
      }))
      .sort(
        (a, b) =>
          Number(b.state === "needs_input") - Number(a.state === "needs_input") ||
          Number(a.state === "signed_off") - Number(b.state === "signed_off"),
      ),
  );
  const ordered = createStableOrder({
    items: rows,
    key: (item) => item.peer.agentId,
    when: () => props.frozen,
    resetKey: () => props.resetKey,
  });
  const needsInput = createMemo(() => rows().filter((item) => item.state === "needs_input").length);
  const onPeek = createMemo(() => props.onPeek);
  const open = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const owner = thread();
    if (!owner) return;
    const trigger = popoverOpener(event.currentTarget) ?? event.currentTarget;
    store?.open(owner, run().id, isKeyboardActivation(event), trigger);
  };
  const heading = () => (
    <>
      <Network size={15} aria-hidden="true" />
      <span
        class={styles.name}
        translate="no"
        data-tooltip={run().name}
        data-tooltip-overflow="true"
      >
        {run().name}
      </span>
    </>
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
          <SectionHeader meta={swarmProgress(run())}>{t("timeline.swarm.title")}</SectionHeader>
          <div
            class={[sidebar.bgCard, styles.card]}
            data-swarm-id={run().id}
            data-host-id={host() ?? ""}
          >
            <div class={styles.line}>
              {heading()}
              <span>{elapsed()}</span>
            </div>
            <div class={styles.line}>
              <span class={needsInput() ? styles.warn : undefined}>
                {!online()
                  ? t("timeline.workflow.offline")
                  : needsInput()
                    ? t("timeline.swarm.needsInput", { count: needsInput() })
                    : t("timeline.swarm.peerCount", { count: run().peers.length })}
              </span>
              <span>{t("timeline.swarm.claimCount", { count: run().claims.length })}</span>
            </div>
            <div class={styles.peers}>
              <Keyed each={ordered()} by={(item) => item.peer.agentId}>
                {(item) => {
                  const signed = createMemo(() => item().state === "signed_off");
                  const kind = createMemo(() => {
                    const state = item().state;
                    const idle = "idle";
                    return !online() || state === "signed_off" || state === "stopped"
                      ? idle
                      : state;
                  });
                  const target = createMemo(() => toHostKey(host(), item().peer.agentId));
                  return (
                    <BaseButton
                      class={styles.line}
                      data-peer-state={item().state}
                      data-host-id={host() ?? ""}
                      onClick={(event) =>
                        onPeek()?.(target(), isKeyboardActivation(event), event.currentTarget)
                      }
                      disabled={!onPeek()}
                    >
                      <Show
                        when={signed()}
                        fallback={
                          <StateGlyph
                            kind={kind()}
                            model={item().peer.model}
                            harness={item().peer.provider}
                          />
                        }
                      >
                        <Check size={18} aria-hidden="true" />
                      </Show>
                      <span class={styles.name} translate="no">
                        {item().peer.name}
                      </span>
                      <span>
                        {signed() ? t("timeline.swarm.signedOff") : formatThreadStatusLabel(kind())}
                      </span>
                    </BaseButton>
                  );
                }}
              </Keyed>
            </div>
            <Button size="sm" variant="secondary" onClick={open} data-host-id={host() ?? ""}>
              {t("timeline.swarm.open")}
              <ArrowUpRight size={14} aria-hidden="true" />
            </Button>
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
            data-tooltip={t("timeline.swarm.open")}
          >
            {heading()}
            <span>
              {current().unreadCount
                ? t("timeline.swarm.unread", { count: current().unreadCount })
                : t("timeline.swarm.open")}
            </span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </BaseButton>
        </section>
      )}
    </Show>
  );
}

export default function SwarmSection(props: SectionProps) {
  const store = useContext(SwarmContext);
  const thread = createMemo(() => props.thread);
  const runs = createStableOrder({
    items: () =>
      (store?.runsFor(thread()) ?? []).filter(
        (run) => run.status === "active" || run.originAgentId !== rawIdFromKey(thread() ?? ""),
      ),
    key: (run) => run.id,
    when: () => props.frozen,
    resetKey: () => props.resetKey,
    onRemove: "keep",
  });
  return (
    <Keyed each={runs()} by={(run) => toHostKey(hostIdFromKey(thread()), run.id)}>
      {(run) => <Run {...props} run={run()} />}
    </Keyed>
  );
}
