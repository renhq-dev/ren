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
  RunHeading,
  WorkflowWorkers,
  type WorkflowProps,
} from "../rightSidebar/WorkflowParts";
import styles from "../rightSidebar/Workflow.module.css";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import row from "./TimelineRow.module.css";
import inline from "../ui/InlineLink.module.css";
import type { workflowLaunch } from "../../lib/timeline/daemonTools";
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
        {(current) => <RunHeading run={current()} />}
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
      <Show when={!display() && run().resultOmitted}>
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
      launch?: ReturnType<typeof workflowLaunch>;
      initialOpen?: boolean;
      searchActive?: boolean | undefined;
    },
) {
  const ctx = useContext(WorkflowContext);
  const run = useRun(props);
  const thread = createMemo(() => props.thread);
  const host = createMemo(() => hostIdFromKey(thread()));
  const id = createMemo(() => props.id);
  const description = createMemo(() => props.launch?.description || run()?.description);
  const resumed = createMemo(() => Boolean(props.launch?.resumeRunId || run()?.resumeRunId));
  const terminal = createMemo(() => (run()?.status === "running" ? undefined : run()));
  const bodyId = createUniqueId();
  const open = () => {
    const owner = thread();
    if (owner) ctx.reveal(owner, id());
  };
  return (
    <div
      class={`${row.threadMessageBlock} ${props.isTurnStart ? row.turnStart : ""}`}
      data-host-id={host() ?? ""}
      data-timeline-key={props.itemKey}
      data-search-match={props.searchActive ? "active" : undefined}
    >
      <Switch
        fallback={<div class={row.threadMessageCard}>{t("timeline.workflow.unavailable")}</div>}
      >
        <Match when={props.launch}>
          {(launch) => (
            <BaseButton
              class={`${row.threadMessageCard} ${styles.launch}`}
              onClick={open}
              aria-disabled={!run()}
              data-tooltip={!run() ? t("timeline.workflow.unavailable") : undefined}
            >
              <span class={styles.line}>
                <WorkflowHeading
                  name={launch().name || run()?.name || t("timeline.workflow.single")}
                  label={
                    resumed() ? t("timeline.workflow.resumed") : t("timeline.workflow.started")
                  }
                />
                <ChevronRight size={14} aria-hidden="true" />
              </span>
              <Show when={description()}>
                <span class={row.threadMessagePreview}>{description()}</span>
              </Show>
            </BaseButton>
          )}
        </Match>
        <Match when={terminal()}>
          {(current) => (
            <>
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
                head={
                  <RunHeading run={current()}>
                    <BaseButton
                      class={`${row.threadMessageSenderLink} ${inline.link} ${styles.runLink}`}
                      onClick={open}
                      data-host-id={host() ?? ""}
                      data-tooltip={current().name}
                      data-tooltip-overflow="true"
                    >
                      <span translate="no">{current().name}</span>
                    </BaseButton>
                  </RunHeading>
                }
              >
                <Result thread={thread() ?? ""} run={current()} />
              </MessageCard>
              <TurnFooter text="" align="right" timestamp={props.timestamp} />
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}
