import { createMemo, Show, untrack, useContext } from "solid-js";
import type { RenAgent } from "@ren/client";
import type { WaitingActivity } from "../../lib/threads/activeWork";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { Keyed } from "../../lib/keyed";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import { InvokedSubagentContext } from "../../lib/threads/invokedSubagentContext";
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
import { buildThreadNameMap, sameThreadNames } from "../../lib/threads/threads";
import { stepsGroupOpen } from "../../lib/timeline/stepsGroupOpen";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { resolveBlockHarnessIds, type TimelineBlock } from "../../lib/timeline/turns";
import {
  StepsGroup,
  type StepSubagentModel,
  type StepSubagentOpener,
  type WaitingActions,
} from "./StepsGroup";
import { TimelineRow } from "./TimelineRow";

interface TimelineBlocksProps {
  blocks: readonly TimelineBlock[];
  renderedId: string | null;
  cwd: string | null;
  working: boolean;
  streamingKey: string | null;
  footerHeldKey: string | null;
  footerReservedKey: string | null;
  statusLabel: string | null;
  promptStatus: string | null;
  turnStartMs: number | null;
  waitingActivity?: WaitingActivity | null;
  waitingActions?: WaitingActions;
  hydrating: boolean;
  isSearchActive: (key: string) => boolean;
  holdToggle: (apply: () => void, options: { isLast: boolean }) => void;
  arrivalFor?: (block: TimelineBlock) => ArrivalMotion | null;
  client: RenDaemonClient | null;
  clientThreadId: string | null;
  threads?: readonly RenAgent[];
  threadNames?: ReadonlyMap<string, string>;
  skills: readonly SkillEntry[] | null;
  connState: DaemonConnState;
  rewindModes: readonly RewindMode[];
  rewindBlocked: string | null;
  onRewind?: (item: TimelineItem, preview: string) => void;
  onFork?: (boundary: ForkBoundary) => Promise<void>;
  onOpenHarnesses?: (harnessId: string | null, opener: HTMLElement) => void;
  onSignInHarness?: (harnessId: string, opener: HTMLElement) => void;
  canSignInHarness?: (harnessId: string) => boolean;
}

export function TimelineBlocks(props: TimelineBlocksProps) {
  const renderedId = createMemo(() => props.renderedId);
  const hostId = createMemo(() => hostIdFromKey(renderedId()));
  const rowClient = createMemo(() =>
    hostIdFromKey(props.clientThreadId) === hostId() ? props.client : null,
  );
  const prWatchStore = useContext(PrWatchContext);
  const prWatches = createMemo<PrWatchLookup | undefined>(() => {
    const store = prWatchStore();
    const host = hostId();
    return store ? (watchId) => store.stepState(host, watchId) : undefined;
  });
  const invokedSubagents = useContext(InvokedSubagentContext);
  const subagentCatalog = createMemo(
    () => invokedSubagents?.catalog?.() ?? primaryHarnessCatalog.getCached(),
  );
  const subagentParentHarnesses = createMemo(() =>
    invokedSubagents?.alternateAccounts
      ? buildParentHarnessByAccountId(invokedSubagents.alternateAccounts())
      : undefined,
  );
  const subagentOpener = createMemo<StepSubagentOpener | undefined>(() => {
    const id = renderedId();
    const subs = invokedSubagents && id ? invokedSubagents.forThread(id) : [];
    if (!invokedSubagents || subs.length === 0) return undefined;
    return (item) => {
      const subagentId = matchInvokedSubagent(item, subs);
      return subagentId ? (el) => invokedSubagents.open(subagentId, el) : null;
    };
  });
  const subagentModel = createMemo<StepSubagentModel | undefined>(() => {
    const id = renderedId();
    const subs = invokedSubagents && id ? invokedSubagents.forThread(id) : [];
    if (!invokedSubagents || subs.length === 0) return undefined;
    const catalog = subagentCatalog();
    const parents = subagentParentHarnesses();
    return (item) => {
      const sub = findInvokedSubagent(item, subs);
      return sub ? formatHarnessSubagentModelLabel(sub, catalog, parents) : null;
    };
  });
  const blockKey = (block: TimelineBlock) => `${renderedId() ?? ""}:${block.key}`;
  const threadNames = createMemo(
    () => props.threadNames ?? buildThreadNameMap(props.threads),
    undefined,
    { equals: sameThreadNames },
  );
  const currentThread = createMemo(() =>
    renderedId() ? (props.threads?.find((t) => t.id === renderedId()) ?? null) : null,
  );
  const rowHarnessIds = createMemo(() =>
    resolveBlockHarnessIds(props.blocks, currentThread()?.provider),
  );

  return (
    <Keyed each={props.blocks} by={blockKey}>
      {(block, index) => {
        const key = untrack(() => blockKey(block()));
        const isLast = createMemo(() => index() === props.blocks.length - 1);
        const active = createMemo(() => props.working && isLast());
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
        const footerHeld = createMemo(() => props.footerHeldKey === block().key);
        const footerReserved = createMemo(() => props.footerReservedKey === block().key);
        const statusLabel = createMemo(() => (active() ? props.statusLabel : null));
        const promptStatus = createMemo(() => (active() ? props.promptStatus : null));
        const startedAtMs = createMemo(() => (active() ? props.turnStartMs : null));
        const waiting = createMemo(() =>
          isLast() && (steps()?.items.length ?? -1) === 0 ? (props.waitingActivity ?? null) : null,
        );
        const waitingBackground = createMemo(() => Boolean(waiting()) && !props.working);
        const holdPosition = (apply: () => void) => props.holdToggle(apply, { isLast: isLast() });
        const arrival = untrack(() => props.arrivalFor?.(block()) ?? null);
        const toggle = () => holdPosition(() => stepsGroupOpen.toggle(key));
        return (
          <>
            <Show when={message()}>
              {(b) => (
                <TimelineRow
                  item={b().item}
                  threadId={renderedId()}
                  harnessId={rowHarnessIds().get(b().item.key) ?? currentThread()?.provider ?? null}
                  hostId={hostId()}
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
                  cwd={props.cwd}
                  threadNames={threadNames()}
                  prWatches={prWatches()}
                  subagentOpener={subagentOpener()}
                  subagentModel={subagentModel()}
                  open={stepsGroupOpen.isOpen(key)}
                  arrival={arrival}
                  active={active() || Boolean(waiting())}
                  activeStatusLabel={waiting() ? waiting()!.label : statusLabel()}
                  promptStatus={waiting() ? null : promptStatus()}
                  startedAtMs={waitingBackground() ? waiting()!.startedAtMs : startedAtMs()}
                  resetKey={renderedId()}
                  waiting={waiting()}
                  waitingBackground={waitingBackground()}
                  waitingActions={waiting() ? props.waitingActions : undefined}
                  onToggle={toggle}
                  holdPosition={holdPosition}
                />
              )}
            </Show>
          </>
        );
      }}
    </Keyed>
  );
}
