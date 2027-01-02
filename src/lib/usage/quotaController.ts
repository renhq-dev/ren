import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { Thread } from "../daemon/domain";
import { resolveAccountTag } from "../harnesses/accountRegistry";
import {
  findTrailingTurnFailure,
  hasOpenApiKeySpan,
  parseApiKeySpans,
  isAntigravityThread,
  isDefaultClaudeThread,
  resolveOutOfQuotaCard,
} from "./apiKeyFallback";
import type { ApiKeyStore } from "./apiKeyStore";
import { isRemoteHostKey } from "../daemon/hostRef";
import { createInterval } from "../platform/clock";
import { isTurnActive } from "../daemon/threads";
import type { TimelineItem } from "../timeline/timeline";
import type { UsageAccountRef } from "./usageIdentity";
import type { UsageReportEntry } from "./usageReconcile";

const CLOCK_MS = 30_000;

type KeyTailStore = Pick<
  ApiKeyStore,
  "view" | "saveKey" | "continuation" | "continueThread" | "dismissContinuation" | "busy" | "load"
>;

export interface OutOfQuotaTailDeps {
  threads: () => readonly Thread[];
  store: KeyTailStore;
  claudeStore?: KeyTailStore;
  reports: () => readonly UsageReportEntry[];
  accounts?: () => readonly UsageAccountRef[];
  parentHarnessByAccountId?: () => ReadonlyMap<string, string>;
  connected: () => boolean;
  now?: () => number;
}

function isThreadOnKey(
  thread: Pick<Thread, "labels" | "createdAt">,
  view: { mode: "subscription" | "key"; keySince: string | null },
): boolean {
  if (view.mode !== "key") return false;
  if (hasOpenApiKeySpan(parseApiKeySpans(thread.labels))) return true;
  const createdMs = thread.createdAt ? Date.parse(thread.createdAt) : Number.NaN;
  const keySinceMs = view.keySince ? Date.parse(view.keySince) : Number.NaN;
  return Number.isFinite(createdMs) && Number.isFinite(keySinceMs) && createdMs >= keySinceMs;
}

export function createQuotaController(deps: OutOfQuotaTailDeps) {
  const now = deps.now ?? Date.now;
  const [waited, setWaited] = createSignal<ReadonlySet<string>>(new Set());

  return (threadId: string, items: () => readonly TimelineItem[]) => {
    const thread = createMemo(() =>
      isRemoteHostKey(threadId)
        ? null
        : (deps.threads().find((candidate) => candidate.id === threadId) ?? null),
    );
    const activeStore = createMemo<KeyTailStore | null>(() => {
      const current = thread();
      if (!current) return null;
      if (isAntigravityThread(current)) return deps.store;
      if (isDefaultClaudeThread(current)) return deps.claudeStore ?? null;
      return null;
    });
    createEffect(
      () => (deps.connected() ? activeStore() : null),
      (store) => {
        if (store && !untrack(store.view)) void untrack(store.load).catch(() => {});
      },
    );
    const [nowMs, setNowMs] = createSignal(() => {
      activeStore();
      return now();
    });
    createInterval(() => setNowMs(now()), CLOCK_MS, { when: activeStore });
    const storeContinuation = createMemo(() => activeStore()?.continuation(threadId) ?? null);
    const failureItem = createMemo(() =>
      findTrailingTurnFailure(items(), storeContinuation()?.turnKey),
    );
    const continuation = createMemo(() => {
      const state = storeContinuation();
      return state && state.turnKey === failureItem()?.key ? state : null;
    });
    const card = createMemo(() => {
      const current = thread();
      const store = activeStore();
      const view = store?.view() ?? null;
      const item = failureItem();
      if (!current || !store || !view || !item || waited().has(item.key)) return null;
      const onKey = isThreadOnKey(current, view);
      return resolveOutOfQuotaCard({
        harnessId: current.provider,
        model: current.model,
        running: isTurnActive(current.status),
        lastError: current.lastError,
        lastItem: item,
        reports: deps.reports(),
        nowMs: nowMs(),
        onKey: onKey && !continuation(),
        accounts: deps.accounts?.(),
        parentHarnessByAccountId: deps.parentHarnessByAccountId?.(),
      });
    });

    const accountTag = createMemo(() => {
      const current = thread();
      return current ? resolveAccountTag(current.provider) : null;
    });

    const continueOnKey = () => {
      setNowMs(now());
      const shown = card();
      const store = activeStore();
      if (!shown || !store) return Promise.resolve();
      return store.continueThread({
        threadId,
        turnKey: shown.turnKey,
        after: failureItem()?.timestamp ?? null,
      });
    };

    const wait = (turnKey: string) => {
      activeStore()?.dismissContinuation(threadId);
      setWaited((prev) => new Set(prev).add(turnKey));
    };
    return { card, accountTag, activeStore, nowMs, continuation, continueOnKey, wait };
  };
}
