import { createEffect, createMemo, createSignal, onCleanup, Show, type JSX } from "solid-js";
import type { RenAgent } from "@ren/client";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import {
  findTrailingTurnFailure,
  hasOpenApiKeySpan,
  parseApiKeySpans,
} from "../../lib/usage/apiKeyFallback";
import {
  isAntigravityThread,
  isDefaultClaudeThread,
  resolveOutOfQuotaCard,
  type ApiKeyStore,
} from "../../lib/usage/apiKeyStore";
import { isRemoteHostKey } from "../../lib/daemon/hostRef";
import { isTurnActive } from "../../lib/threads/threadActions";
import type { TimelineItem } from "../../lib/timeline/timeline";
import type { UsageAccountRef } from "../../lib/usage/usageIdentity";
import type { UsageReportEntry } from "../../lib/usage/usageReconcile";
import { OutOfQuotaCard } from "./OutOfQuotaCard";

const CLOCK_MS = 30_000;

type KeyTailStore = Pick<
  ApiKeyStore,
  "view" | "saveKey" | "continuation" | "continueThread" | "dismissContinuation" | "busy" | "load"
>;

type ClaudeTailStore = Pick<
  ApiKeyStore,
  "view" | "saveKey" | "continuation" | "continueThread" | "dismissContinuation" | "busy" | "load"
>;

interface OutOfQuotaTailDeps {
  threads: () => readonly RenAgent[];
  store: KeyTailStore;
  claudeStore?: ClaudeTailStore;
  reports: () => readonly UsageReportEntry[];
  accounts?: () => readonly UsageAccountRef[];
  parentHarnessByAccountId?: () => ReadonlyMap<string, string>;
  connected: () => boolean;
  now?: () => number;
}

function isThreadOnKey(
  thread: Pick<RenAgent, "labels" | "createdAt">,
  view: { mode: "subscription" | "key"; keySince: string | null },
): boolean {
  if (view.mode !== "key") return false;
  if (hasOpenApiKeySpan(parseApiKeySpans(thread.labels))) return true;
  const createdMs = thread.createdAt ? Date.parse(thread.createdAt) : Number.NaN;
  const keySinceMs = view.keySince ? Date.parse(view.keySince) : Number.NaN;
  return Number.isFinite(createdMs) && Number.isFinite(keySinceMs) && createdMs >= keySinceMs;
}

export function createOutOfQuotaTail(deps: OutOfQuotaTailDeps) {
  const now = deps.now ?? Date.now;
  const [waited, setWaited] = createSignal<ReadonlySet<string>>(new Set());

  return (threadId: string, items: () => readonly TimelineItem[]): JSX.Element => {
    const [nowMs, setNowMs] = createSignal(now());
    const thread = createMemo(() =>
      isRemoteHostKey(threadId)
        ? null
        : (deps.threads().find((candidate) => candidate.id === threadId) ?? null),
    );
    const activeStore = createMemo<KeyTailStore | ClaudeTailStore | null>(() => {
      const current = thread();
      if (!current) return null;
      if (isAntigravityThread(current)) return deps.store;
      if (isDefaultClaudeThread(current)) return deps.claudeStore ?? null;
      return null;
    });
    createEffect(() => {
      const store = activeStore();
      if (store) void store.load().catch(() => {});
    });
    createEffect(() => {
      if (!activeStore()) return;
      setNowMs(now());
      const id = setInterval(() => setNowMs(now()), CLOCK_MS);
      onCleanup(() => clearInterval(id));
    });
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

    return (
      <Show when={card()}>
        {(shown) => (
          <OutOfQuotaCard
            card={shown()}
            accountTag={accountTag()}
            hasKey={activeStore()?.view()?.hasKey ?? false}
            nowMs={nowMs()}
            connected={deps.connected() && !(activeStore()?.busy() && !continuation()?.busy)}
            continuing={continuation()?.busy ?? false}
            error={continuation()?.error ?? null}
            onSaveKey={(apiKey) => activeStore()?.saveKey(apiKey) ?? Promise.resolve()}
            onContinue={continueOnKey}
            onWait={() => {
              const turnKey = shown().turnKey;
              activeStore()?.dismissContinuation(threadId);
              setWaited((prev) => new Set(prev).add(turnKey));
            }}
          />
        )}
      </Show>
    );
  };
}
