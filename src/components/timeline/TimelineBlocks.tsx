import { createMemo, Show, untrack, useContext } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { WaitingActivity } from "../../lib/threads/activeWork";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { Keyed } from "../../lib/keyed";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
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
import type { SkillEntry } from "../../lib/composer/skills";
import {
  forkBlockedReason,
  type ForkBoundary,
  type RewindMode,
} from "../../lib/threads/threadActions";
import { buildThreadNameMap, sameThreadNames } from "../../lib/daemon/threads";
import { stepsGroupOpen } from "../../lib/timeline/stepsGroupOpen";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { resolveBlockHarnessIds, type TimelineBlock } from "../../lib/timeline/turns";
import { StepsGroup, type StepSubagentModel, type StepSubagentOpener } from "./StepsGroup";
import { TurnStatusRow, type WaitingActions } from "./StatusRow";
import { TimelineRow } from "./TimelineRow";

interface TimelineBlocksProps {
  blocks: readonly TimelineBlock[];
  renderedId: string | null;
  draftThreadId?: string | null | undefined;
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
  waitingActivity?: WaitingActivity | null;
  waitingActions?: WaitingActions | undefined;
  hydrating: boolean;
  isSearchActive: (key: string) => boolean;
  holdToggle: (apply: () => void, options: { isLast: boolean }) => void;
  arrivalFor?: (block: TimelineBlock) => ArrivalMotion | null;
  client: RenDaemonClient | null;
  clientThreadId: string | null;
  threads?: readonly RenAgent[] | undefined;
  skills: readonly SkillEntry[] | null;
  connState: DaemonConnState;
  connected?: boolean;
  rewindModes: readonly RewindMode[];
  rewindBlocked: string | null;
  onRewind?: ((item: TimelineItem, preview: string) => void) | undefined;
  onFork?: ((boundary: ForkBoundary) => Promise<void>) | undefined;
  onOpenHarnesses?: ((harnessId: string | null, opener: HTMLElement) => void) | undefined;
  onSignInHarness?: ((harnessId: string, opener: HTMLElement) => void) | undefined;
  canSignInHarness?: ((harnessId: string) => boolean) | undefined;
}

const buildPrWatchLookup =
  (
    store: {
      stepState: (hostId: string | null | undefined, watchId: string) => ReturnType<PrWatchLookup>;
    },
    host: string | null,
  ): PrWatchLookup =>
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
  const threadNames = createMemo(() => buildThreadNameMap(props.threads), undefined, {
    equals: sameThreadNames,
  });
  const currentThread = createMemo(() =>
    renderedId() ? (props.threads?.find((t) => t.id === renderedId()) ?? null) : null,
  );
  const rowHarnessIds = createMemo(() =>
    resolveBlockHarnessIds(props.blocks, currentThread()?.provider),
  );

  const waitingBackground = createMemo(() => Boolean(props.waitingActivity) && !props.working);
  const statusStartMs = createMemo(() =>
    waitingBackground() ? (props.waitingActivity?.startedAtMs ?? null) : props.turnStartMs,
  );

  return (
    <>
      <Keyed each={props.blocks} by={blockKey}>
        {(block, index) => {
          const key = untrack(() => blockKey(block()));
          const isLast = createMemo(() => index() === props.blocks.length - 1);
          const message = () => {
            const b = block();
            return b.kind === "item" ? b : null;
          };
          const steps = () => {
            const b = block();
            return b.kind === "steps" ? b : null;
          };
          const streaming = createMemo(
            () => props.working && message()?.item.key === props.streamingKey,
          );
          const activeSteps = createMemo(() => props.working && isLast());
          const pausedSteps = createMemo(() => Boolean(props.working && props.promptStatus));
          const footerHeld = createMemo(() => props.footerHeldKey === block().key);
          const footerReserved = createMemo(() => props.footerReservedKey === block().key);
          const holdPosition = (apply: () => void) =>
            props.holdToggle(apply, { isLast: isLast() && !props.showWorking });
          const arrival = untrack(() => props.arrivalFor?.(block()) ?? null);
          const toggle = () => holdPosition(() => stepsGroupOpen.toggle(key));
          return (
            <>
              <Show when={message()}>
                {(b) => (
                  <TimelineRow
                    item={b().item}
                    threadId={renderedId()}
                    draftThreadId={props.draftThreadId ?? null}
                    harnessId={
                      rowHarnessIds().get(b().item.key) ?? currentThread()?.provider ?? null
                    }
                    hostId={hostId()}
                    connected={connected()}
                    holdPosition={holdPosition}
                    arrival={arrival}
                    client={rowClient()}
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
                    open={stepsGroupOpen.isOpen(key)}
                    active={activeSteps()}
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
          promptStatus={props.working ? props.promptStatus : null}
          startedAtMs={statusStartMs()}
          resetKey={renderedId()}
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
