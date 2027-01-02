import type { StoreAccessors } from "../storeAccessors";
import { createEffect, createSignal, untrack } from "solid-js";
import type { Thread } from "../daemon/domain";
import {
  CREDENTIALS_PLUGIN_ID,
  type HarnessKeyMode,
  type HarnessKeyView,
} from "@ren/protocol/ren/credentials";
import {
  isDefaultClaudeThread,
  isAntigravityThread,
  API_KEY_SPANS_LABEL,
  boundaryAt,
  closeApiKeySpan,
  CONTINUE_PROMPT,
  formatApiKeyIneligibleMessage,
  HARNESS_KEY_SPECS,
  openApiKeySpan,
  parseApiKeySpans,
  parseKeyChange,
  parseKeyView,
  serializeApiKeySpans,
  type HarnessKeySpec,
} from "./apiKeyFallback";
import { daemonErrorText, invokeRenRpc, type DaemonRpcClient } from "../daemon/daemonRpc";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { isRemoteHostKey } from "../daemon/hostRef";
import { ANTIGRAVITY_HARNESS_ID, findDefaultClaudeUsageReport } from "./usagePrefs";
import type { UsageReportEntry } from "./usageReconcile";

export type ApiKeyThread = Pick<
  Thread,
  | "id"
  | "provider"
  | "status"
  | "labels"
  | "updatedAt"
  | "archivedAt"
  | "background"
  | "internal"
  | "workspaceId"
>;

interface ContinueRequest {
  threadId: string;
  turnKey: string;
  after: string | null;
}

type ContinuationState =
  | { kind: "busy"; turnKey: string }
  | { kind: "error"; turnKey: string; error: string };

interface ModeSwitchPlan {
  restart: number;
  busy: number;
}

export interface ModeSwitchFailure {
  target: HarnessKeyMode;
  message: string;
}

interface PendingModeSwitch extends ModeSwitchPlan {
  target: HarnessKeyMode;
}

export interface ApiKeyStoreOptions<T extends ApiKeyThread = ApiKeyThread> {
  client: () => { admin: DaemonRpcClient } | null;
  connected: () => boolean;
  now?: () => number;
  listThreads: () => Promise<readonly T[]>;
  threads: () => readonly T[];
  reports: () => readonly UsageReportEntry[];
  refreshThread: (threadId: string) => Promise<unknown>;
  updateThreadLabels: (threadId: string, labels: Record<string, string>) => Promise<void>;
  refreshUsage: (reportId: string) => unknown;
  sendText: (threadId: string, text: string) => Promise<void>;
}

interface ApiKeyStoreHooks<T extends ApiKeyThread> {
  isThread: (thread: T) => boolean;
  findUsageReport: (reports: readonly UsageReportEntry[]) => UsageReportEntry | null | undefined;
}

export type ApiKeyStore = StoreAccessors<ReturnType<typeof createApiKeyStore>>;

function isBusy(thread: ApiKeyThread): boolean {
  return thread.status === "running" || thread.status === "initializing";
}

function restartFailure(count: number, target: HarnessKeyMode): string {
  return target === "key"
    ? t("usage.apiKey.restartFailed.key", { count })
    : t("usage.apiKey.restartFailed.subscription", { count });
}

function readable<T>(value: T | null): T {
  if (!value) throw new Error(t("usage.apiKey.unreadableSettings"));
  return value;
}

function createApiKeyStore<T extends ApiKeyThread>(
  spec: HarnessKeySpec,
  options: ApiKeyStoreOptions<T>,
  hooks: ApiKeyStoreHooks<T>,
) {
  const { isThread } = hooks;
  const now = options.now ?? Date.now;
  const [view, setView] = createSignal<HarnessKeyView | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [switchCount, setSwitchCount] = createSignal(0);
  const switching = () => switchCount() > 0;
  const [running, setRunning] = createSignal(0);
  const [switchFailure, setSwitchFailure] = createSignal<ModeSwitchFailure | null>(null);
  const [continuations, setContinuations] = createSignal<ReadonlyMap<string, ContinuationState>>(
    new Map(),
  );
  let queue: Promise<unknown> = Promise.resolve();
  let failedThreadIds: readonly string[] | null = null;
  let activeClient = untrack(options.client);
  const [hostEpoch, setHostEpoch] = createSignal(0);
  let generation = 0;
  const currentEpoch = () => generation;
  const bumpEpoch = () => {
    inFlightLoad = null;
    setHostEpoch(++generation);
  };
  let loadSeq = 0;
  let inFlightLoad: { epoch: number; seq: number; promise: Promise<HarnessKeyView> } | null = null;

  const isLive = (thread: T) =>
    isThread(thread) && !thread.archivedAt && thread.status !== "closed";

  type CredentialCall =
    | { method: "view" }
    | { method: "remove" }
    | { method: "save"; apiKey: string }
    | { method: "mode"; mode: HarnessKeyMode };

  const invokeCredential = (client: { admin: DaemonRpcClient }, req: CredentialCall) => {
    switch (req.method) {
      case "view":
        return invokeRenRpc(client.admin, CREDENTIALS_PLUGIN_ID, "view", { harness: spec.harness });
      case "remove":
        return invokeRenRpc(client.admin, CREDENTIALS_PLUGIN_ID, "remove", {
          harness: spec.harness,
        });
      case "save":
        return invokeRenRpc(client.admin, CREDENTIALS_PLUGIN_ID, "save", {
          harness: spec.harness,
          apiKey: req.apiKey,
        });
      case "mode":
        return invokeRenRpc(client.admin, CREDENTIALS_PLUGIN_ID, "mode", {
          harness: spec.harness,
          mode: req.mode,
        });
    }
  };

  const callCredentialRpc = async <R>(
    req: CredentialCall,
    parse: (raw: unknown) => R | null,
  ): Promise<R> => {
    const client = options.client();
    if (!client || !options.connected()) throw new Error(t("usage.apiKey.notConnected"));
    let raw: unknown;
    try {
      raw = await invokeCredential(client, req);
    } catch (err) {
      throw new Error(daemonErrorText(err), { cause: err });
    }
    return readable(parse(raw));
  };

  const withSwitchCount = async <R>(run: (release: () => void) => Promise<R>): Promise<R> => {
    setSwitchCount((n) => n + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      setSwitchCount((n) => n - 1);
    };
    try {
      return await run(release);
    } finally {
      release();
    }
  };

  const commit = ({ hasKey, hint, mode, keySince }: HarnessKeyView) => {
    setView({ hasKey, hint, mode, keySince });
    setLoadError(null);
    setSwitchFailure((failure) => {
      if (failure?.target === mode) return failure;
      failedThreadIds = null;
      return null;
    });
  };

  const load = (): Promise<HarnessKeyView | null> => {
    const epoch = currentEpoch();
    if (inFlightLoad?.epoch === epoch && inFlightLoad.seq === loadSeq) {
      return inFlightLoad.promise;
    }
    const seq = ++loadSeq;
    const promise = (async () => {
      try {
        const next = await callCredentialRpc({ method: "view" }, parseKeyView);
        if (epoch === currentEpoch() && seq === loadSeq) commit(next);
        return next;
      } catch (err) {
        if (epoch === currentEpoch() && seq === loadSeq)
          setLoadError(errorText(err, { fallback: t("usage.apiKey.unreachable") }));
        throw err;
      } finally {
        if (inFlightLoad?.epoch === epoch && inFlightLoad.seq === seq) inFlightLoad = null;
      }
    })();
    inFlightLoad = { epoch, seq, promise };
    return promise;
  };

  const apply = (next: HarnessKeyView, epoch: number) => {
    if (epoch !== currentEpoch()) return;
    inFlightLoad = null;
    loadSeq += 1;
    commit(next);
  };

  const putMode = async (mode: HarnessKeyMode, epoch: number) =>
    apply(await callCredentialRpc({ method: "mode", mode }, parseKeyChange), epoch);

  const setContinuation = (threadId: string, state: ContinuationState | null) =>
    setContinuations((prev) => {
      const next = new Map(prev);
      if (state) next.set(threadId, state);
      else next.delete(threadId);
      return next;
    });
  const continuing = (threadId: string) => continuations().get(threadId)?.kind === "busy";

  const exclusive = <R>(run: () => Promise<R>): Promise<R> => {
    setRunning((n) => n + 1);
    const next = queue.then(run);
    queue = next.catch(() => {});
    return next.finally(() => setRunning((n) => n - 1));
  };

  const putKey = (apiKey: string) => {
    const epoch = currentEpoch();
    return exclusive(async () => {
      if (epoch !== currentEpoch()) throw new Error(t("usage.apiKey.notConnected"));
      const saved = await callCredentialRpc({ method: "save", apiKey }, parseKeyView);
      if (epoch !== currentEpoch()) throw new Error(t("usage.apiKey.notConnected"));
      apply(saved, epoch);
    });
  };

  const planModeSwitch = async (): Promise<ModeSwitchPlan> => {
    const live = (await options.listThreads()).filter(isLive);
    return { restart: live.length, busy: live.filter(isBusy).length };
  };

  const putKeyMode = async (epoch: number) => {
    const current = await load();
    if (epoch !== currentEpoch()) return;
    if (!current?.hasKey) throw new Error(t("usage.apiKey.saveFirst"));
    await putMode("key", epoch);
  };

  const markSpan = async (
    thread: Pick<T, "id" | "labels">,
    target: HarnessKeyMode,
    after: string | null,
  ) => {
    const mark = target === "key" ? openApiKeySpan : closeApiKeySpan;
    const spans = mark(parseApiKeySpans(thread.labels), boundaryAt(now(), after));
    if (!spans) return;
    await options
      .updateThreadLabels(thread.id, { [API_KEY_SPANS_LABEL]: serializeApiKeySpans(spans) })
      .catch(() => {});
  };

  const restartThreads = async (
    target: HarnessKeyMode,
    epoch: number,
    retryIds?: readonly string[] | null,
  ) => {
    if (epoch !== currentEpoch()) return;
    setSwitchFailure(null);
    let threads: readonly T[];
    try {
      threads = await options.listThreads();
    } catch (err) {
      if (epoch !== currentEpoch()) return;
      failedThreadIds = retryIds ?? null;
      setSwitchFailure({
        target,
        message: t("usage.apiKey.listRestartFailed", { error: errorText(err) }),
      });
      return;
    }
    if (epoch !== currentEpoch()) return;
    const nextFailed: string[] = [];
    const activeRetryIds = retryIds && retryIds.length > 0 ? retryIds : null;
    const byId = activeRetryIds ? new Map(threads.map((thread) => [thread.id, thread])) : null;
    const targets =
      activeRetryIds && byId
        ? activeRetryIds.flatMap((id) => {
            const thread = byId.get(id);
            return thread && isThread(thread) ? [thread] : [];
          })
        : threads.filter(isThread);
    for (const thread of targets) {
      if (epoch !== currentEpoch()) return;
      const shouldRefresh = activeRetryIds !== null ? !thread.archivedAt : isLive(thread);
      if (shouldRefresh) {
        try {
          await options.refreshThread(thread.id);
        } catch {
          nextFailed.push(thread.id);
          continue;
        }
      }
      if (epoch !== currentEpoch()) return;
      if (shouldRefresh || target === "subscription")
        await markSpan(thread, target, thread.updatedAt);
    }
    if (epoch !== currentEpoch()) return;
    failedThreadIds = nextFailed.length > 0 ? nextFailed : null;
    if (nextFailed.length > 0)
      setSwitchFailure({ target, message: restartFailure(nextFailed.length, target) });
  };

  const runSwitch = async (
    target: HarnessKeyMode,
    write: (epoch: number) => Promise<unknown>,
    retryIds?: readonly string[] | null,
  ) => {
    if (switching()) return;
    const epoch = currentEpoch();
    await withSwitchCount((release) =>
      exclusive(async () => {
        try {
          if (epoch !== currentEpoch()) return;
          await write(epoch);
          if (epoch !== currentEpoch()) return;
          await restartThreads(target, epoch, retryIds);
        } finally {
          release();
        }
      }),
    );
  };

  const switchMode = (target: HarnessKeyMode) =>
    runSwitch(
      target,
      target === "key" ? (epoch) => putKeyMode(epoch) : (epoch) => putMode("subscription", epoch),
    );

  const retrySwitch = async () => {
    const target = switchFailure()?.target;
    if (!target) return;
    await runSwitch(
      target,
      async (epoch) => {
        const current = await load();
        if (epoch !== currentEpoch()) return;
        if (current && current.mode !== target) {
          throw new Error(
            current.mode === "key"
              ? t("usage.apiKey.alreadyOnKey", { harness: spec.name })
              : t("usage.apiKey.alreadyOnSubscription", { harness: spec.name }),
          );
        }
      },
      failedThreadIds,
    );
  };

  const removeKey = async () => {
    const epoch = currentEpoch();
    await exclusive(async () => {
      if (epoch !== currentEpoch()) throw new Error(t("usage.apiKey.notConnected"));
      const removed = await callCredentialRpc({ method: "remove" }, parseKeyChange);
      if (epoch !== currentEpoch()) throw new Error(t("usage.apiKey.notConnected"));
      apply(removed, epoch);
      if (removed.changed && epoch === currentEpoch()) {
        await withSwitchCount(() => restartThreads("subscription", epoch));
      }
    });
  };

  const assertEligibleContinue = (threadId: string) => {
    const thread = options.threads().find((candidate) => candidate.id === threadId);
    if (isRemoteHostKey(threadId) || !thread || !isThread(thread))
      throw new Error(formatApiKeyIneligibleMessage(spec.harness));
  };

  const continueOnKey = async (request: ContinueRequest, epoch: number): Promise<boolean> => {
    if (epoch !== currentEpoch()) return false;
    assertEligibleContinue(request.threadId);
    await putKeyMode(epoch);
    if (epoch !== currentEpoch()) return false;
    await options.refreshThread(request.threadId);
    if (epoch !== currentEpoch()) return false;
    const thread = options.threads().find((candidate) => candidate.id === request.threadId);
    await markSpan({ id: request.threadId, labels: thread?.labels ?? {} }, "key", request.after);
    if (epoch !== currentEpoch()) return false;
    const report = hooks.findUsageReport(options.reports());
    if (report) void options.refreshUsage(report.id);
    return true;
  };

  const continueThread = async (request: ContinueRequest) => {
    assertEligibleContinue(request.threadId);
    if (continuing(request.threadId)) return;
    const epoch = currentEpoch();
    setContinuation(request.threadId, { kind: "busy", turnKey: request.turnKey });
    try {
      const ready = await exclusive(() => continueOnKey(request, epoch));
      if (!ready || epoch !== currentEpoch()) return;
      await options.sendText(request.threadId, CONTINUE_PROMPT);
      if (epoch === currentEpoch()) setContinuation(request.threadId, null);
    } catch (err) {
      if (epoch === currentEpoch()) {
        setContinuation(request.threadId, {
          kind: "error",
          turnKey: request.turnKey,
          error: errorText(err, { fallback: t("usage.apiKey.continueFailed") }),
        });
      }
    }
  };

  createEffect(
    () => [options.client(), options.connected()] as const,
    ([client, connected]) => {
      if (client !== activeClient) {
        activeClient = client;
        bumpEpoch();
        loadSeq += 1;
        failedThreadIds = null;
        setView(null);
        setLoadError(null);
        setSwitchFailure(null);
        setContinuations(new Map());
      } else if (!connected) {
        inFlightLoad = null;
        loadSeq += 1;
      }
      if (client && connected) void untrack(load).catch(() => {});
    },
  );

  return {
    view,
    loadError,
    switching,
    busy: () => running() > 0,
    switchFailure,
    epoch: hostEpoch,
    load,
    saveKey: putKey,
    removeKey,
    continuation: (threadId: string) => continuations().get(threadId) ?? null,
    continueThread,
    dismissContinuation: (threadId: string) => {
      if (!continuing(threadId)) setContinuation(threadId, null);
    },
    planModeSwitch,
    switchMode,
    retrySwitch,
    dispose: () => {
      bumpEpoch();
      loadSeq += 1;
      failedThreadIds = null;
    },
  };
}

export function createAntigravityKeyStore(options: ApiKeyStoreOptions): ApiKeyStore {
  return createApiKeyStore(HARNESS_KEY_SPECS.antigravity, options, {
    isThread: (thread) => isAntigravityThread(thread) && !isRemoteHostKey(thread.id),
    findUsageReport: (reports) =>
      reports.find((entry) => entry.sourceId === ANTIGRAVITY_HARNESS_ID),
  });
}

export function createClaudeKeyStore(options: ApiKeyStoreOptions): ApiKeyStore {
  return createApiKeyStore(HARNESS_KEY_SPECS.claude, options, {
    isThread: isDefaultClaudeThread,
    findUsageReport: (reports) => findDefaultClaudeUsageReport(reports),
  });
}

type ModeSwitchStore = Pick<
  ApiKeyStore,
  "planModeSwitch" | "switchMode" | "busy" | "switchFailure" | "retrySwitch"
> &
  Partial<Pick<ApiKeyStore, "epoch">>;

export function createModeSwitch(store: ModeSwitchStore, options: { harnessLabel?: string } = {}) {
  const harnessLabel = options.harnessLabel ?? "Antigravity";
  const [pending, setPending] = createSignal<PendingModeSwitch | null>(null);
  const [planningCount, setPlanningCount] = createSignal(0);
  const [error, setError] = createSignal<string | null>(null);
  let pendingEpoch: number | null = null;
  let planSeq = 0;

  const readEpoch = () => untrack(() => store.epoch?.() ?? 0);

  if (store.epoch) {
    createEffect(
      store.epoch,
      () => {
        planSeq += 1;
        pendingEpoch = null;
        setPending(null);
        setError(null);
      },
      { defer: true },
    );
  }

  const apply = (target: HarnessKeyMode, expectedEpoch: number) => {
    if (readEpoch() !== expectedEpoch) return Promise.resolve();
    planSeq += 1;
    pendingEpoch = null;
    setPending(null);
    return store.switchMode(target).catch((err: unknown) => {
      if (readEpoch() !== expectedEpoch) return;
      setError(
        errorText(err, {
          fallback:
            target === "key" ? t("usage.apiKey.useKeyFailed") : t("usage.apiKey.switchBackFailed"),
        }),
      );
    });
  };

  const request = async (target: HarnessKeyMode) => {
    if (store.busy()) return;
    const reqEpoch = readEpoch();
    const seq = ++planSeq;
    pendingEpoch = null;
    setError(null);
    setPending(null);
    setPlanningCount((n) => n + 1);
    let plan: ModeSwitchPlan;
    try {
      plan = await store.planModeSwitch();
    } catch (err) {
      if (seq === planSeq && readEpoch() === reqEpoch) {
        setError(
          t("usage.apiKey.listHarnessThreadsFailed", {
            harness: harnessLabel,
            error: errorText(err),
          }),
        );
      }
      return;
    } finally {
      setPlanningCount((n) => n - 1);
    }
    if (seq !== planSeq || readEpoch() !== reqEpoch || store.busy()) return;
    if (plan.restart === 0) await apply(target, reqEpoch);
    else {
      pendingEpoch = reqEpoch;
      setPending({ target, ...plan });
    }
  };

  return {
    pending,
    busy: () => planningCount() > 0 || store.busy(),
    failure: () => store.switchFailure(),
    error,
    dismissError: () => setError(null),
    request,
    confirm: async () => {
      if (planningCount() > 0 || store.busy()) return;
      const current = pending();
      const epoch = pendingEpoch;
      if (!current || epoch === null || readEpoch() !== epoch) {
        pendingEpoch = null;
        setPending(null);
        return;
      }
      await apply(current.target, epoch);
    },
    cancel: () => {
      planSeq += 1;
      pendingEpoch = null;
      setPending(null);
    },
    retry: () => {
      if (planningCount() > 0 || store.busy()) return;
      const reqEpoch = readEpoch();
      planSeq += 1;
      pendingEpoch = null;
      setPending(null);
      setError(null);
      void store.retrySwitch().catch((err: unknown) => {
        if (readEpoch() !== reqEpoch) return;
        setError(errorText(err, { fallback: t("usage.apiKey.restartFailedFallback") }));
      });
    },
  };
}
