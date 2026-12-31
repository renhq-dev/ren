import { createMemo, createSignal, onCleanup, Show, useContext } from "solid-js";
import { hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { bindObserver } from "../../lib/interaction/reactive";
import { createStableOrder } from "../../lib/interaction/stableOrder";
import { Keyed } from "../../lib/keyed";
import { createInterval } from "../../lib/platform/clock";
import { activeWorkflows, workflowPreview } from "../../lib/workflows/workflow";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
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
  props: WorkflowProps & { initialArmed?: boolean; live: boolean; now?: number | undefined },
) {
  const ctx = useContext(WorkflowContext);
  const thread = createMemo(() => props.thread);
  const id = createMemo(() => props.run.id);
  const running = createMemo(() => props.run.status === "running");
  let root: HTMLDivElement;
  onCleanup(() => {
    if (root.contains(document.activeElement)) {
      root.closest<HTMLElement>('[role="dialog"],aside')?.focus({ preventScroll: true });
    }
  });
  bindObserver(ctx.target, (target) => {
    if (target.thread !== thread() || target.id !== id()) return undefined;
    const frame = requestAnimationFrame(() => {
      root.focus({ preventScroll: true });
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
      class={`${sidebar.bgCard} ${styles.run}`}
      tabIndex={-1}
      data-host-id={hostIdFromKey(thread()) ?? ""}
      data-workflow-id={id()}
    >
      <div class={styles.line}>
        <RunHeading sidebar run={props.run} now={props.now} />
        <Show when={running()}>
          <WorkflowAction {...props} />
        </Show>
      </div>
      <WorkflowPhases run={props.run} live={props.live} />
      <Show when={!running()}>
        <Show when={workflowPreview(props.run)}>
          {(reason) => <div class={styles.reason}>{reason()}</div>}
        </Show>
        <div class={styles.line}>
          <WorkflowAction {...props} />
        </div>
      </Show>
      <WorkflowWorkers {...props} />
    </div>
  );
}

export default function WorkflowSection(props: {
  thread: string | null;
  armedId?: string;
  frozen?: boolean;
  resetKey?: string;
}) {
  const ctx = useContext(WorkflowContext);
  const hostLabel = useContext(HostLabelContext);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const available = createMemo(() => ctx.store()?.available(host()));
  const active = createStableOrder({
    items: () => activeWorkflows(ctx.store()?.runsFor(thread()) ?? []),
    key: (run) => run.id,
    when: () => Boolean(props.frozen),
    resetKey: () => props.resetKey ?? thread(),
    onAdd: "append",
  });
  const [now, setNow] = createSignal(Date.now());
  const live = createMemo(() =>
    Boolean(available() && active().some((r) => r.status === "running")),
  );
  createInterval(() => setNow(Date.now()), 1000, { when: live, immediate: true });
  return (
    <Show when={active().length}>
      <section
        class={sidebar.section}
        aria-label={t("timeline.workflow.title")}
        data-host-id={host() ?? ""}
        data-offline={!available() || undefined}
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
              live={live() && run().status === "running"}
              now={available() ? now() : undefined}
            />
          )}
        </Keyed>
      </section>
    </Show>
  );
}
