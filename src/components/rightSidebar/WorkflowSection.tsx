import { createMemo, createSignal, Show, useContext } from "solid-js";
import { hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { bindObserver } from "../../lib/interaction/reactive";
import { Keyed } from "../../lib/keyed";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import { SectionHeader } from "../ui/SectionHeader";
import {
  WorkflowAction,
  WorkflowHeading,
  WorkflowPhases,
  WorkflowWorkers,
  type WorkflowProps,
} from "./WorkflowParts";
import sidebar from "./RightSidebar.module.css";
import styles from "./Workflow.module.css";

function Run(props: WorkflowProps & { initialArmed: boolean }) {
  const ctx = useContext(WorkflowContext);
  const thread = createMemo(() => props.thread);
  const id = createMemo(() => props.run.id);
  const running = createMemo(() => props.run.status === "running");
  let root: HTMLDivElement;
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
      class={styles.run}
      tabIndex={-1}
      data-host-id={hostIdFromKey(thread()) ?? ""}
      data-workflow-id={id()}
    >
      <div class={sidebar.bgCard}>
        <div class={styles.line}>
          <WorkflowHeading run={props.run} />
          <Show when={running()}>
            <WorkflowAction {...props} />
          </Show>
        </div>
        <WorkflowPhases run={props.run} />
        <Show when={props.run.phase && !props.run.phases.length}>
          <span class={styles.summary}>{props.run.phase}</span>
        </Show>
        <Show when={props.run.status === "interrupted"}>
          <div class={styles.line}>
            <WorkflowAction {...props} />
          </div>
        </Show>
      </div>
      <WorkflowWorkers {...props} />
    </div>
  );
}

export default function WorkflowSection(props: { thread: string | null; armedId?: string }) {
  const ctx = useContext(WorkflowContext);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const [selected, select] = createSignal<string>();
  bindObserver(ctx.target, (target) => {
    if (target.thread === thread()) select(target.id);
  });
  const runs = createMemo(() => {
    const all = ctx.store()?.runsFor(thread()) ?? [];
    let recent = 0;
    return all.filter(
      (run) =>
        run.status === "running" ||
        run.status === "interrupted" ||
        recent++ < 3 ||
        run.id === selected(),
    );
  });
  return (
    <Show when={runs().length}>
      <section
        class={sidebar.section}
        aria-label={t("timeline.workflow.title")}
        data-host-id={host() ?? ""}
      >
        <SectionHeader>{t("timeline.workflow.title")}</SectionHeader>
        <Show when={!ctx.store()?.available(host())}>
          <span class={styles.summary}>{t("timeline.workflow.unavailable")}</span>
        </Show>
        <Keyed each={runs()} by={(run) => toHostKey(host(), run.id)}>
          {(run) => (
            <Run thread={thread() ?? ""} run={run()} initialArmed={run().id === props.armedId} />
          )}
        </Keyed>
      </section>
    </Show>
  );
}
