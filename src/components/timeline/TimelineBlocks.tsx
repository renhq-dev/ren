import { createMemo, Show, untrack, useContext } from "solid-js";
import type { AgentTaskItem } from "@ren/protocol/agent-types";
import type { WaitingActivity } from "../../lib/threads/activeWork";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { useActivityFreeze } from "../../lib/daemon/hostConnectivity";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { Keyed, ofKind } from "../../lib/keyed";
import type { DaemonConnState } from "../../lib/daemon/daemon";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import {
  InvokedSubagentContext,
  type InvokedSubagents,
} from "../../lib/threads/invokedSubagentContext";
import {
  findInvokedSubagent,
  formatHarnessSubagentModelLabel,
  matchInvokedSubagent,
} from "../../lib/threads/harnessSubagents";
import type { PrWatchLookup } from "../../lib/prWatch/prWatchCore";
import { forkBlockedReason } from "../../lib/threads/threadActions";
import { buildThreadNameMap, sameThreadNames } from "../../lib/daemon/threads";
import { stepsGroupOpen } from "../../lib/timeline/stepsGroupOpen";
import { resolveBlockHarnessIds, type TimelineBlock } from "../../lib/timeline/turns";
import { StepsGroup, type StepSubagentModel, type StepSubagentOpener } from "./StepsGroup";
import { TurnStatusRow, type WaitingActions } from "./StatusRow";
import type { createTimelineViewport } from "./timelineViewport";
import { TimelineRow, type TimelineRowProps } from "./TimelineRow";

interface TimelineBlocksProps
  extends
    Pick<
      TimelineRowProps,
      | "draftThreadId"
      | "threads"
      | "connected"
      | "onRewind"
      | "onFork"
      | "onOpenHarnesses"
      | "onSignInHarness"
      | "canSignInHarness"
    >,
    Required<
      Pick<TimelineRowProps, "client" | "skills" | "rewindModes" | "rewindBlocked" | "hydrating">
    > {
  blocks: readonly TimelineBlock[];
  renderedId: string | null;
  cwd: string | null;
  working: boolean;
  showWorking?: boolean;
  streamingKey: string | null;
  footerHeldKey: string | null;
  footerReservedKey: string | null;
  statusLabel: string | null;
  promptStatus: string | null;
  turnStartMs: number | null;
  statusArrival?: () => ArrivalMotion | null;
  todos?: readonly AgentTaskItem[] | null;
  waitingActivity?: WaitingActivity | null;
  waitingActions?: WaitingActions | undefined;
  isSearchActive: (key: string) => boolean;
  holdToggle: ReturnType<typeof createTimelineViewport>["holdToggle"];
  arrivalFor?: (block: TimelineBlock) => ArrivalMotion | null;
  clientThreadId: string | null;
  connState: DaemonConnState;
}

const buildPrWatchLookup =
  (store: Pick<PrWatchStore, "stepState">, host: string | null): PrWatchLookup =>
  (watchId) =>
    store.stepState(host, watchId);

const buildSubagentOpener =
  (
    invokedSubagents: InvokedSubagents,
    subs: ReturnType<InvokedSubagents["forThread"]>,
    threadId: string,
  ): StepSubagentOpener =>
  (item) => {
    const subagentId = matchInvokedSubagent(item, subs);
    return subagentId
      ? (el, byKeyboard) => invokedSubagents.open(subagentId, el, byKeyboard, threadId)
      : null;
  };

export function TimelineBlocks(props: TimelineBlocksProps) {
  const renderedId = createMemo(() => props.renderedId);
  const [waitingMenuOpen, setWaitingMenuOpen] = createKeyedSignal(renderedId, () => false);
  const showStatusRow = createMemo(() => Boolean(props.showWorking) || waitingMenuOpen());
  const hostId = createMemo(() => hostIdFromKey(renderedId()));
  const connected = createMemo(() => props.connected ?? props.connState === "connected");
  const offline = useActivityFreeze(hostId, () => !connected());
  const pausedSteps = createMemo(() => offline() || Boolean(props.working && props.promptStatus));
  const rowClient = createMemo(() =>
    hostIdFromKey(props.clientThreadId) === hostId() ? props.client : null,
  );
  const prWatchStore = useContext(PrWatchContext);
  const prWatches = createMemo<PrWatchLookup | undefined>(() => {
    const store = prWatchStore();
    return store ? buildPrWatchLookup(store, hostId()) : undefined;
  });
  const harnessScope = useContext(HarnessScopeContext);
  const invokedSubagents = useContext(InvokedSubagentContext);
  const subagentCatalog = createMemo(
    () =>
      harnessScope?.catalog() ?? invokedSubagents?.catalog?.() ?? primaryHarnessCatalog.getCached(),
  );
  const subagentParentHarnesses = createMemo(() => {
    const accounts = harnessScope?.alternateAccounts?.() ?? invokedSubagents?.alternateAccounts?.();
    return accounts ? buildParentHarnessByAccountId(accounts) : undefined;
  });
  const subagentOpener = createMemo<StepSubagentOpener | undefined>(() => {
    const id = renderedId();
    const subs = invokedSubagents && id ? invokedSubagents.forThread(id) : [];
    return invokedSubagents && id && subs.length > 0
      ? buildSubagentOpener(invokedSubagents, subs, id)
      : undefined;
  });
  const subagentModel = createMemo<StepSubagentModel | undefined>(() => {
    const id = renderedId();
    const subs = invokedSubagents && id ? invokedSubagents.forThread(id) : [];
    if (!invokedSubagents || subs.length === 0) return undefined;
    return (item) => {
      const sub = findInvokedSubagent(item, subs);
      return sub
        ? formatHarnessSubagentModelLabel(sub, subagentCatalog(), subagentParentHarnesses())
        : null;
    };
  });
  const blockKey = (block: TimelineBlock) => `${renderedId() ?? ""}:${block.key}`;
  const threadNames = createMemo(() => buildThreadNameMap(props.threads), {
    equals: sameThreadNames,
  });
  const mentionThreads = createMemo<readonly { id: string }[]>((prev = []) => {
    const names = threadNames();
    if (prev.length === names.size && prev.every(({ id }) => names.has(id))) return prev;
    return Array.from(names.keys(), (id) => ({ id }));
  });
  const provider = createMemo(() =>
    renderedId() ? (props.threads?.find((t) => t.id === renderedId())?.provider ?? null) : null,
  );
  const rowHarnessIds = createMemo(() => resolveBlockHarnessIds(props.blocks, provider()), {
    equals: sameThreadNames,
  });

  const waitingBackground = createMemo(() => Boolean(props.waitingActivity) && !props.working);
  const statusStartMs = createMemo(() =>
    waitingBackground() ? (props.waitingActivity?.startedAtMs ?? null) : props.turnStartMs,
  );

  return (
    <>
      <Keyed each={props.blocks} by={blockKey}>
        {(block, index) => {
          const key = createMemo(() => blockKey(block()));
          const isLast = createMemo(() => index() === props.blocks.length - 1);
          const message = () => ofKind(block(), "item");
          const steps = () => ofKind(block(), "steps");
          const streaming = createMemo(
            () => props.working && message()?.item.key === props.streamingKey,
          );
          const footerHeld = createMemo(() => props.footerHeldKey === block().key);
          const footerReserved = createMemo(() => props.footerReservedKey === block().key);
          const holdPosition = (apply: () => void) =>
            props.holdToggle(apply, { isLast: isLast() && !props.showWorking });
          const arrival = untrack(() => props.arrivalFor?.(block()) ?? null);
          const toggle = () => {
            const currentKey = key();
            holdPosition(() => stepsGroupOpen.toggle(currentKey));
          };
          return (
            <>
              <Show when={message()}>
                {(b) => (
                  <TimelineRow
                    item={b().item}
                    threadId={renderedId()}
                    cwd={props.cwd}
                    draftThreadId={props.draftThreadId ?? null}
                    harnessId={rowHarnessIds().get(b().item.key) ?? provider()}
                    hostId={hostId()}
                    connected={connected()}
                    holdPosition={holdPosition}
                    arrival={arrival}
                    client={rowClient()}
                    mentionThreads={mentionThreads()}
                    threads={props.threads}
                    skills={props.skills}
                    isTurnStart={b().isTurnStart}
                    isTurnEnd={b().isTurnEnd}
                    footerHeld={footerHeld()}
                    footerReserved={footerReserved()}
                    turnDurationMs={b().turnDurationMs}
                    streaming={streaming()}
                    hydrating={props.hydrating}
                    searchActive={props.isSearchActive(b().item.key)}
                    rewindModes={props.rewindModes}
                    rewindBlocked={props.rewindBlocked}
                    onRewind={props.onRewind}
                    forkBlocked={forkBlockedReason(props.connState, streaming())}
                    onFork={props.onFork}
                    onOpenHarnesses={props.onOpenHarnesses}
                    onSignInHarness={props.onSignInHarness}
                    canSignInHarness={props.canSignInHarness}
                  />
                )}
              </Show>
              <Show when={steps()}>
                {(b) => (
                  <StepsGroup
                    items={b().items}
                    toolImages={b().toolImages}
                    hostId={hostId()}
                    readFile={rowClient()?.readFile ?? null}
                    connected={connected()}
                    cwd={props.cwd}
                    threadNames={threadNames()}
                    prWatches={prWatches()}
                    subagentOpener={subagentOpener()}
                    subagentModel={subagentModel()}
                    open={stepsGroupOpen.isOpen(key())}
                    arrival={arrival}
                    paused={pausedSteps()}
                    onToggle={toggle}
                    holdPosition={holdPosition}
                  />
                )}
              </Show>
            </>
          );
        }}
      </Keyed>
      <Show when={showStatusRow()}>
        <TurnStatusRow
          label={props.statusLabel ?? t("format.status.working")}
          running={Boolean(props.showWorking)}
          frozen={offline()}
          promptStatus={props.working ? props.promptStatus : null}
          startedAtMs={statusStartMs()}
          resetKey={renderedId()}
          todos={props.todos ?? null}
          hostId={hostId()}
          waiting={props.waitingActivity ?? null}
          waitingBackground={waitingBackground()}
          waitingActions={props.waitingActions}
          arrival={props.statusArrival?.() ?? null}
          onMenuOpenChange={setWaitingMenuOpen}
        />
      </Show>
    </>
  );
}
