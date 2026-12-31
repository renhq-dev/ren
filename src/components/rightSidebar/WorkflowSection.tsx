import { createMemo, createSignal, createUniqueId, Show, untrack, useContext } from "solid-js";
import { hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { Keyed } from "../../lib/keyed";
import { createInterval } from "../../lib/platform/clock";
import { workflowPreview } from "../../lib/workflows/workflow";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import { BaseButton } from "../ui/BaseButton";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { HostLabelContext, HostTag } from "../ui/HostTag";
import { SectionHeader } from "../ui/SectionHeader";
import {
  WorkflowAction,
  RunHeading,
  WorkflowPhases,
  WorkflowWorkers,
  type WorkflowProps,
} from "./WorkflowParts";
import sidebar from "./RightSidebar.module.css";
import styles from "./Workflow.module.css";

function Run(
  props: WorkflowProps & {
    initialArmed?: boolean;
    recent?: boolean;
    initialOpen?: boolean;
    now?: number | undefined;
  },
) {
  const ctx = useContext(WorkflowContext);
  const thread = createMemo(() => props.thread);
  const id = createMemo(() => props.run.id);
  const running = createMemo(() => props.run.status === "running");
  const [expanded, setExpanded] = createSignal(untrack(() => props.initialOpen ?? false));
  const detailsId = createUniqueId();
  const summary = createMemo(() =>
    props.recent
      ? props.run.errorSummary || props.run.error || workflowPreview(props.run)
      : !props.run.phases.length && props.run.phase,
  );
  let root: HTMLDivElement;
  let toggle: HTMLButtonElement | undefined;
  bindObserver(ctx.target, (target) => {
    if (target.thread !== thread() || target.id !== id()) return undefined;
    setExpanded(true);
    const frame = requestAnimationFrame(() => {
      (toggle ?? root).focus({ preventScroll: true });
      root.scrollIntoView({ block: "nearest" });
      ctx.clear();
    });
    return () => cancelAnimationFrame(frame);
  });
  return (
    <div
      ref={(el) => {
        root = el;
      }}
      class={styles.run}
      tabIndex={props.recent ? undefined : -1}
      data-host-id={hostIdFromKey(thread()) ?? ""}
      data-workflow-id={id()}
      data-recent={props.recent || undefined}
    >
      <Show
        when={props.recent}
        fallback={
          <>
            <div class={sidebar.bgCard}>
              <div class={styles.line}>
                <RunHeading run={props.run} now={props.now} />
                <Show when={running()}>
                  <WorkflowAction {...props} />
                </Show>
              </div>
              <WorkflowPhases run={props.run} />
              <Show when={summary()}>
                <span class={styles.summary}>{summary()}</span>
              </Show>
              <Show when={props.run.status === "interrupted"}>
                <div class={styles.line}>
                  <WorkflowAction {...props} />
                </div>
              </Show>
            </div>
            <WorkflowWorkers {...props} />
          </>
        }
      >
        <BaseButton
          ref={(el) => {
            toggle = el;
          }}
          class={styles.recentToggle}
          data-tooltip={props.run.name}
          data-tooltip-overflow="true"
          aria-expanded={expanded()}
          aria-controls={expanded() ? detailsId : undefined}
          onClick={() => setExpanded((value) => !value)}
        >
          <RunHeading run={props.run} />
          <DisclosureChevron open={expanded()} />
        </BaseButton>
        <Disclosure open={expanded()} id={detailsId}>
          <div class={styles.detail}>
            <WorkflowPhases run={props.run} />
            <Show when={summary()}>
              <span class={styles.summary}>{summary()}</span>
            </Show>
          </div>
          <WorkflowWorkers {...props} />
        </Disclosure>
      </Show>
    </div>
  );
}

export default function WorkflowSection(props: {
  thread: string | null;
  armedId?: string;
  initialOpenId?: string;
}) {
  const ctx = useContext(WorkflowContext);
  const hostLabel = useContext(HostLabelContext);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const available = createMemo(() => ctx.store()?.available(host()));
  const [selected, select] = createKeyedSignal(thread, (): string | null => null);
  const [showRecent, setShowRecent] = createKeyedSignal(thread, () => true);
  const recentId = createUniqueId();
  const runs = createMemo(() => ctx.store()?.runsFor(thread()) ?? []);
  const active = createMemo(() =>
    runs().filter((run) => run.status === "running" || run.status === "interrupted"),
  );
  const settled = createMemo(() =>
    runs().filter((run) => run.status !== "running" && run.status !== "interrupted"),
  );
  const recent = createMemo(() => settled().filter((run, i) => i < 3 || run.id === selected()));
  bindObserver(
    () => {
      const target = ctx.target();
      return target?.thread === thread() && settled().some((run) => run.id === target.id)
        ? target
        : null;
    },
    (target) => {
      select(target.id);
      setShowRecent(true);
    },
  );
  const [now, setNow] = createSignal(Date.now());
  const live = createMemo(() =>
    Boolean(available() && active().some((r) => r.status === "running")),
  );
  createInterval(() => setNow(Date.now()), 1000, { when: live, immediate: true });
  return (
    <Show when={runs().length}>
      <section
        class={sidebar.section}
        aria-label={t("timeline.workflow.title")}
        data-host-id={host() ?? ""}
      >
        <SectionHeader>{t("timeline.workflow.title")}</SectionHeader>
        <Show when={!available()}>
          <div class={styles.offline}>
            {t("timeline.workflow.offline")}
            <Show when={host()}>
              {(peer) => <HostTag compact label={hostLabel(peer()) ?? peer()} />}
            </Show>
          </div>
        </Show>
        <Keyed each={active()} by={(run) => toHostKey(host(), run.id)}>
          {(run) => (
            <Run
              thread={thread() ?? ""}
              run={run()}
              initialArmed={run().id === props.armedId}
              now={available() ? now() : undefined}
            />
          )}
        </Keyed>
        <Show when={recent().length}>
          <SectionHeader
            class={styles.recentHeader}
            open={showRecent()}
            controlsId={recentId}
            onToggle={() => setShowRecent((value) => !value)}
          >
            {t("timeline.workflow.recent")}
          </SectionHeader>
          <Disclosure open={showRecent()} id={recentId}>
            <Keyed each={recent()} by={(run) => toHostKey(host(), run.id)}>
              {(run) => (
                <Run
                  thread={thread() ?? ""}
                  run={run()}
                  recent
                  initialOpen={props.initialOpenId === run().id}
                />
              )}
            </Keyed>
          </Disclosure>
        </Show>
      </section>
    </Show>
  );
}
