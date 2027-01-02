import { RunHostTag } from "../shared/EntityTags";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import { ownedRef } from "../../lib/ownedRef";
import {
  createMemo,
  Loading,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch,
  useContext,
} from "solid-js";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import { useRunReference, type RunReference } from "./runReference";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending, SLOW_LOADING_DELAY_MS } from "../../lib/pending";
import { formatElapsedRange } from "../../lib/timeFormat";
import {
  activeWorkflows,
  createWorkflowActionState,
  formatWorkflowRawResult,
  hasWorkflowRawResult,
  visibleWorkflowPhases,
  workflowKey,
  workflowPreview,
  workflowRawResult,
  workflowTitle,
  workflowVerdict,
} from "../../lib/workflows/workflow";
import {
  WorkflowAction,
  WorkflowHeading,
  WorkflowPhases,
  WorkflowTitle,
  RunHeading,
  WorkflowWorkers,
  type WorkflowProps,
} from "../rightSidebar/WorkflowParts";
import styles from "../rightSidebar/Workflow.module.css";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { CopyIcon } from "../ui/CopyIcon";
import { DelayedSpinner } from "../ui/EmptyPane";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { scrollFadeRef, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import type { WorkflowDisplay, WorkflowRun } from "@ren/protocol/ren/workflows";
import { MessageCard, type MessageCardRowProps } from "./MessageCard";
import { TurnFooter } from "./TurnFooter";
import row from "./TimelineRow.module.css";
import { DiagnosticBlock } from "../ui/Callout";
import type { workflowLaunch } from "../../lib/timeline/daemonTools";

function useRun(props: RunReference) {
  const ctx = useContext(PluginFeaturesContext).workflows;
  return useRunReference(props, () => ctx.store()?.runsFor(props.thread));
}

export function QueuedWorkflow(props: RunReference) {
  const { run, host } = useRun(props);
  return (
    <div class={styles.queued} data-host-id={host() ?? ""}>
      <Show when={run()} fallback={t("timeline.workflow.single")}>
        {(current) => (
          <>
            <RunHeading
              hostTag={<RunHostTag hostId={host()} thread={props.thread} />}
              run={current()}
            />
            <WorkflowTitle run={current()} />
          </>
        )}
      </Show>
    </div>
  );
}

function OmittedResult(props: WorkflowProps & { stripDisplay?: boolean }) {
  const ctx = useContext(PluginFeaturesContext).workflows;
  const host = createMemo(() => props.run.hostId);
  const id = createMemo(() => props.run.id);
  const stripDisplay = createMemo(() => Boolean(props.stripDisplay));
  const [attempt, retry] = createSignal(0);
  const result = createMemo(() => {
    attempt();
    const strip = stripDisplay();
    const store = ctx.store();
    if (!store) return null;
    return store
      .result(host(), id())
      .then((value) => formatWorkflowRawResult(value, strip))
      .catch(() => null);
  });
  return (
    <Loading
      on={[id(), host(), attempt()]}
      fallback={<DelayedSpinner size={14} label={t("timeline.workflow.loading")} />}
    >
      <Show
        when={result()}
        fallback={
          <Button size="sm" variant="secondary" onClick={() => retry((n) => n + 1)}>
            {t("ui.actions.retry")}
          </Button>
        }
      >
        {(text) => <JsonResult text={text()} name={props.run.name} />}
      </Show>
    </Loading>
  );
}

function JsonResult(props: { text: string; name: string }) {
  return (
    <pre
      class={styles.json}
      translate="no"
      ref={scrollFadeRef({ size: SCROLL_FADE_SM, focusLabel: () => props.name })}
    >
      {props.text}
    </pre>
  );
}

function WorkflowBadge(props: { badge: NonNullable<WorkflowDisplay["badge"]> }) {
  const badge = createMemo(() => props.badge);
  const feedback = createCopyFeedback();
  const copied = createMemo(() => feedback.isCopied(""));
  const copyLabel = createMemo(() =>
    copied() ? t("common.actions.copied") : t("common.actions.copy"),
  );
  return (
    <BaseButton
      class={styles.badge}
      data-workflow-badge=""
      data-copied={copied() ? "true" : undefined}
      aria-label={[copyLabel(), badge().text].join(" ")}
      data-tooltip={copyLabel()}
      data-tooltip-overflow-text={copied() ? undefined : badge().text}
      onClick={() =>
        void feedback.copy(badge().copy ?? badge().text, "", t("common.actions.copied"))
      }
    >
      <span class={styles.badgeText} data-mono={badge().mono} translate="no">
        {badge().text}
      </span>
      <CopyIcon copied={copied()} size={12} checkClass={styles.copied} />
    </BaseButton>
  );
}

function RawResultDisclosure(props: WorkflowProps) {
  const [open, setOpen] = createSignal(false);
  const bodyId = createUniqueId();
  const run = createMemo(() => props.run);
  const rawText = createMemo(() => {
    const raw = workflowRawResult(run());
    return raw !== undefined ? JSON.stringify(raw, null, 2) : undefined;
  });
  return (
    <div class={styles.rawSection}>
      <BaseButton
        class={styles.rawToggle}
        data-disclosure=""
        aria-expanded={open() ? "true" : "false"}
        aria-controls={open() ? bodyId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <DisclosureChevron open={open()} />
        <span>{t("timeline.workflow.rawResult")}</span>
      </BaseButton>
      <Disclosure open={open()} id={bodyId} class={styles.rawBody}>
        <Show when={rawText()} fallback={<OmittedResult {...props} stripDisplay />}>
          {(text) => <JsonResult text={text()} name={run().name} />}
        </Show>
      </Disclosure>
    </div>
  );
}

function diagnostic(run: WorkflowRun) {
  return run.error !== workflowPreview(run) ? run.error : undefined;
}

function hasDetails(run: WorkflowRun) {
  return Boolean(
    visibleWorkflowPhases(run).length > 1 ||
    run.calls.length ||
    run.display?.items?.length ||
    diagnostic(run) ||
    run.status === "interrupted" ||
    hasWorkflowRawResult(run),
  );
}

function Result(props: WorkflowProps) {
  const run = createMemo(() => props.run);
  const display = createMemo(() => run().display);
  const hasItems = createMemo(() => Boolean(display()?.items?.length));
  const showRawDisclosure = createMemo(() => Boolean(display()) && hasWorkflowRawResult(run()));
  return (
    <div class={styles.body}>
      <Show when={hasItems()}>
        <div class={styles.items}>
          <For keyed={false} each={display()?.items}>
            {(item) => {
              const finding = createMemo(() => item().titleMono && item().detail);
              const mono = createMemo(() => item().titleMono && !finding());
              return (
                <div class={styles.item}>
                  <Show when={item().tag}>
                    {(tag) => (
                      <span class={styles.tag} data-tone={tag().tone}>
                        {tag().label}
                      </span>
                    )}
                  </Show>
                  <div class={styles.content}>
                    <div
                      class={styles.itemTitle}
                      data-mono={mono()}
                      translate={mono() ? "no" : undefined}
                    >
                      {finding() || item().title}
                    </div>
                    <Show when={!finding() && item().detail}>
                      <div>{item().detail}</div>
                    </Show>
                    <Show when={finding() || item().meta}>
                      <div class={styles.meta}>
                        <Show when={finding()}>
                          <span data-mono="true" translate="no">
                            {item().title}
                          </span>
                        </Show>
                        <Show when={item().meta}>
                          <span>{item().meta}</span>
                        </Show>
                      </div>
                    </Show>
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
      <Show when={!display() && run().result !== undefined}>
        <JsonResult text={JSON.stringify(run().result, null, 2)} name={run().name} />
      </Show>
      <Show when={!display() && run().resultOmitted}>
        <OmittedResult {...props} />
      </Show>
      <Show when={diagnostic(run())}>{(text) => <DiagnosticBlock>{text()}</DiagnosticBlock>}</Show>
      <WorkflowPhases run={run()} live={false} />
      <WorkflowWorkers {...props} />
      <Show when={showRawDisclosure()}>
        <RawResultDisclosure {...props} />
      </Show>
      <Show when={run().status === "interrupted"}>
        <div class={styles.line}>
          <span class={styles.cached}>
            {t("timeline.workflow.saved", {
              saved: run().cachedCallCount,
              count: run().totalCalls,
            })}
          </span>
        </div>
      </Show>
    </div>
  );
}

export default function WorkflowRow(
  props: RunReference &
    MessageCardRowProps & {
      launch?: ReturnType<typeof workflowLaunch>;
      initialOpen?: boolean;
      searchActive?: boolean | undefined;
    },
) {
  const ctx = useContext(PluginFeaturesContext).workflows;
  const { run, host } = useRun(props);
  const thread = createMemo(() => props.thread);
  const id = createMemo(() => props.id);
  const active = createMemo(() =>
    Boolean(
      props.launch &&
      activeWorkflows(ctx.store()?.runsFor(thread()) ?? []).some(
        (entry) => entry.id === id() && entry.hostId === host(),
      ),
    ),
  );
  const terminal = createMemo(() => (run()?.status === "running" ? undefined : run()));
  const pending = createMemo(() => {
    const store = ctx.store();
    if (!store) return false;
    if (props.launch?.serverId) return store.pending(host());
    return !run() && (store.pending(host()) || store.pending());
  });
  const stalled = createDelayedPending(pending, SLOW_LOADING_DELAY_MS);
  const bodyId = createUniqueId();
  const open = () => {
    const owner = thread();
    const current = run();
    if (owner && current) ctx.reveal(owner, workflowKey(current));
  };
  return (
    <div
      class={`${row.threadMessageBlock} ${props.isTurnStart ? row.turnStart : ""}`}
      data-host-id={host() ?? ""}
      data-timeline-key={props.itemKey}
      data-launch-receipt={props.launch ? "" : undefined}
      aria-busy={props.launch?.serverId && pending() && !stalled() ? "true" : undefined}
      data-search-match={props.searchActive ? "active" : undefined}
    >
      <Switch
        fallback={
          <Show
            when={pending() && !stalled()}
            fallback={<div class={row.threadMessageCard}>{t("timeline.workflow.unavailable")}</div>}
          >
            <div class={`${row.threadMessageCard} ${row.threadMessagePending}`} aria-busy="true">
              <DelayedSpinner size={14} label={t("timeline.workflow.loading")} />
            </div>
          </Show>
        }
      >
        <Match when={props.launch}>
          {(launch) => {
            const content = () => (
              <span class={styles.group}>
                <span class={styles.receipt}>
                  <WorkflowHeading
                    hostTag={<RunHostTag hostId={host()} thread={thread()} />}
                    titled={Boolean(workflowTitle(launch()))}
                    name={launch().name || t("timeline.workflow.single")}
                    label={
                      launch().resumeRunId
                        ? t("timeline.workflow.resumed")
                        : t("timeline.workflow.started")
                    }
                    tone="neutral"
                  />
                  <Show when={active()}>
                    <ArrowUpRight size={14} strokeWidth={1.85} aria-hidden="true" />
                  </Show>
                </span>
                <WorkflowTitle run={launch()} />
                <Show when={launch().description}>
                  {(description) => <span class={styles.description}>{description()}</span>}
                </Show>
              </span>
            );
            return (
              <div class={`${row.threadMessageCard} ${styles.launch}`} tabindex={-1}>
                <Show when={active()} fallback={content()}>
                  <BaseButton
                    class={styles.jump}
                    onClick={open}
                    ref={ownedRef((el) => () => {
                      if (document.activeElement === el)
                        el.parentElement?.focus({ preventScroll: true });
                    })}
                  >
                    {content()}
                  </BaseButton>
                </Show>
              </div>
            );
          }}
        </Match>
        <Match when={terminal()}>
          {(current) => {
            const title = createMemo(() => workflowTitle(current()));
            const preview = createMemo(() => workflowPreview(current()));
            const badge = createMemo(() => current().display?.badge);
            const actionState = createWorkflowActionState();
            const isInterrupted = createMemo(() => current().status === "interrupted");
            const inlineBadge = createMemo(() =>
              !title() && Boolean(preview()) && !isInterrupted() ? badge() : undefined,
            );
            const subheadBadge = createMemo(() => (inlineBadge() ? undefined : badge()));
            const hasSubhead = createMemo(() =>
              Boolean(title() || subheadBadge() || host() !== hostIdFromKey(thread())),
            );
            const duration = createMemo(() =>
              formatElapsedRange(current().startedAt, current().finishedAt),
            );
            return (
              <>
                <MessageCard
                  bodyId={bodyId}
                  bodyHostId={host()}
                  expandable={hasDetails(current())}
                  persistentPreview
                  initialOpen={props.initialOpen}
                  arrival={props.arrival}
                  holdPosition={props.holdPosition}
                  toggleLabel={() =>
                    [
                      current().name,
                      title(),
                      workflowVerdict(current().display?.verdict?.label, current().status),
                    ]
                      .filter(Boolean)
                      .join(" ")
                  }
                  preview={preview()}
                  inlineAction={
                    <Show
                      when={isInterrupted()}
                      fallback={
                        <Show when={inlineBadge()}>
                          {(item) => <WorkflowBadge badge={item()} />}
                        </Show>
                      }
                    >
                      <WorkflowAction
                        thread={thread() ?? ""}
                        run={current()}
                        actionState={actionState}
                        resumeOnly
                      />
                    </Show>
                  }
                  inlineNote={
                    <Show when={isInterrupted() && actionState.error()}>
                      {(message) => (
                        <span class={styles.error} role="alert">
                          {message()}
                        </span>
                      )}
                    </Show>
                  }
                  head={<RunHeading run={current()} showElapsed={false} />}
                  subhead={
                    <Show when={hasSubhead()}>
                      <div class={styles.titleRow}>
                        <WorkflowTitle run={current()} />
                        <RunHostTag hostId={host()} thread={thread()} />
                        <Show when={subheadBadge()}>
                          {(item) => <WorkflowBadge badge={item()} />}
                        </Show>
                      </div>
                    </Show>
                  }
                >
                  <Result thread={thread() ?? ""} run={current()} />
                </MessageCard>
                <TurnFooter align="right" timestamp={props.timestamp} duration={duration()} />
              </>
            );
          }}
        </Match>
      </Switch>
    </div>
  );
}
