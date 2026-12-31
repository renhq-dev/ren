import {
  createMemo,
  createResource,
  createUniqueId,
  Index,
  Match,
  Show,
  Switch,
  useContext,
} from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { t } from "../../lib/i18n/runtime";
import { workflowPreview, workflowStatus } from "../../lib/workflows/workflow";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import {
  WorkflowAction,
  WorkflowHeading,
  WorkflowPhases,
  WorkflowWorkers,
  type WorkflowProps,
} from "../rightSidebar/WorkflowParts";
import styles from "../rightSidebar/Workflow.module.css";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import row from "./TimelineRow.module.css";
import { TurnFooter } from "./TurnFooter";

type Reference = { thread: string | null; id: string };

function useRun(props: Reference) {
  const ctx = useContext(WorkflowContext);
  return createMemo(() =>
    ctx
      .store()
      ?.runsFor(props.thread)
      .find((run) => run.id === props.id),
  );
}

export function QueuedWorkflow(props: Reference) {
  const run = useRun(props);
  return (
    <div class={styles.queued} data-host-id={hostIdFromKey(props.thread) ?? ""}>
      <Show when={run()} fallback={t("timeline.workflow.single")}>
        {(current) => <WorkflowHeading run={current()} />}
      </Show>
    </div>
  );
}

function OmittedResult(props: WorkflowProps) {
  const ctx = useContext(WorkflowContext);
  const host = createMemo(() => hostIdFromKey(props.thread));
  const id = createMemo(() => props.run.id);
  const [result, { refetch }] = createResource(id, async (runId) => {
    try {
      const store = ctx.store();
      if (store) return JSON.stringify(await store.result(host(), runId), null, 2);
    } catch {
      return null;
    }
    return null;
  });
  return (
    <Switch
      fallback={
        <Button size="sm" variant="secondary" onClick={() => void refetch()}>
          {t("ui.actions.retry")}
        </Button>
      }
    >
      <Match when={result.loading}>{t("timeline.workflow.loading")}</Match>
      <Match when={result()}>
        {(text) => (
          <pre class={styles.json} translate="no">
            {text()}
          </pre>
        )}
      </Match>
    </Switch>
  );
}

function Result(props: WorkflowProps) {
  const run = createMemo(() => props.run);
  const display = createMemo(() => run().display);
  const summary = createMemo(() => display()?.summary ?? run().errorSummary);
  const diagnostic = createMemo(() => (run().error !== summary() ? run().error : undefined));
  const generic = createMemo(() => !display() && run().result !== undefined);
  const empty = createMemo(
    () => !summary() && !diagnostic() && !display() && !generic() && !run().resultOmitted,
  );
  return (
    <div class={styles.body}>
      <Show when={summary() || display()?.badge || empty()}>
        <div class={styles.line}>
          <span class={styles.summary}>
            {summary() || (empty() ? workflowPreview(run()) : null)}
          </span>
          <Show when={display()?.badge}>
            {(badge) => (
              <span class={styles.badge} translate="no">
                <span data-mono={badge().mono}>{badge().text}</span>
                <CopyButton text={badge().copy ?? badge().text} label={t("common.actions.copy")} />
              </span>
            )}
          </Show>
        </div>
      </Show>
      <Index each={display()?.items}>
        {(item) => (
          <div class={styles.item}>
            <div class={styles.line}>
              <Show when={item().tag}>
                {(tag) => (
                  <span class={styles.tag} data-tone={tag().tone}>
                    {tag().label}
                  </span>
                )}
              </Show>
              <span class={styles.itemTitle} data-mono={item().titleMono} translate="no">
                {item().title}
              </span>
              <Show when={item().meta}>
                <span class={styles.meta}>{item().meta}</span>
              </Show>
            </div>
            <Show when={item().detail}>
              <div>{item().detail}</div>
            </Show>
          </div>
        )}
      </Index>
      <Show when={generic()}>
        <pre class={styles.json} translate="no">
          {JSON.stringify(run().result, null, 2)}
        </pre>
      </Show>
      <Show when={run().resultOmitted}>
        <OmittedResult {...props} />
      </Show>
      <Show when={diagnostic()}>
        <pre class={styles.json}>{diagnostic()}</pre>
      </Show>
      <WorkflowWorkers {...props} />
      <Show when={run().status === "interrupted"}>
        <div class={styles.line}>
          <WorkflowAction {...props} />
        </div>
      </Show>
    </div>
  );
}

export default function WorkflowRow(
  props: Reference &
    MessageCardRowProps & {
      launch: boolean;
      initialOpen?: boolean;
      searchActive?: boolean | undefined;
    },
) {
  const ctx = useContext(WorkflowContext);
  const run = useRun(props);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const bodyId = createUniqueId();
  const open = () => {
    const owner = thread();
    const current = run();
    if (owner && current) ctx.reveal(owner, current.id);
  };
  return (
    <div
      class={`${row.threadMessageBlock} ${props.isTurnStart ? row.turnStart : ""}`}
      data-host-id={host() ?? ""}
      data-timeline-key={props.itemKey}
      data-search-match={props.searchActive ? "active" : undefined}
    >
      <Show
        when={run()}
        fallback={<div class={row.threadMessageCard}>{t("timeline.workflow.unavailable")}</div>}
      >
        {(current) => (
          <Show
            when={props.launch}
            fallback={
              <MessageCard
                bodyId={bodyId}
                bodyHostId={host()}
                expandable
                initialOpen={props.initialOpen}
                arrival={props.arrival}
                holdPosition={props.holdPosition}
                toggleLabel={() =>
                  [
                    current().name,
                    current().display?.verdict?.label ?? workflowStatus(current().status),
                  ].join(" ")
                }
                preview={workflowPreview(current())}
                head={<WorkflowHeading run={current()} />}
              >
                <Result thread={thread() ?? ""} run={current()} />
              </MessageCard>
            }
          >
            <BaseButton class={`${row.threadMessageCard} ${styles.launch}`} onClick={open}>
              <span class={styles.line}>
                <WorkflowHeading run={current()} />
                <ChevronRight size={14} aria-hidden="true" />
              </span>
              <WorkflowPhases run={current()} compact />
              <span class={row.threadMessagePreview}>
                {current().status === "running"
                  ? current().phase || current().description
                  : current().description || current().phase || workflowPreview(current())}
              </span>
            </BaseButton>
          </Show>
        )}
      </Show>
      <Show when={!props.launch}>
        <TurnFooter text="" align="right" timestamp={props.timestamp} />
      </Show>
    </div>
  );
}
