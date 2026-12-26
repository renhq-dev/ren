import { batch, createEffect, createSignal, untrack, type Accessor } from "solid-js";
import type { RenAgent } from "@ren/client";
import {
  CREDENTIALS_PLUGIN_ID,
  type ApiKeyHarness,
  type HarnessKeyMode,
  type HarnessKeyView,
} from "@ren/protocol/ren/credentials";
import {
  ANTIGRAVITY_HARNESS_ID,
  API_KEY_SPANS_LABEL,
  boundaryAt,
  CLAUDE_HARNESS_ID,
  closeApiKeySpan,
  CONTINUE_PROMPT,
  formatApiKeyIneligibleMessage,
  HARNESS_KEY_SPECS,
  isClaudeModel,
  isClaudeQuotaErrorText,
  isQuotaErrorText,
  openApiKeySpan,
  parseApiKeySpans,
  parseKeyChange,
  parseKeyView,
  serializeApiKeySpans,
  turnErrorText,
  type HarnessKeySpec,
  type QuotaWindow,
} from "./apiKeyFallback";
import { daemonErrorText, invokeRenAdminRpc, type DaemonRpcClient } from "../daemon/daemonRpc";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { isRemoteHostKey } from "../daemon/hostRef";
import type { TimelineItem } from "../timeline/timeline";
import { findDefaultClaudeUsageReport, isAntigravitySource } from "./usagePrefs";
import { resolveWindowRemainingPct } from "./usageFormat";
import {
  getEffectiveAvailableReport,
  type UsageReportEntry,
  type UsageReportWindow,
} from "./usageReconcile";
import type { UsageAccountRef } from "./usageIdentity";

const GEMINI_RE = /^gemini\b/i;
const FABLE_RE = /fable/i;

export type ApiKeyThread = Pick<
  RenAgent,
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

interface ContinuationState {
  turnKey: string;
  busy: boolean;
  error: string | null;
}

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

interface ClaudeQuotaReportOptions {
  accounts?: readonly UsageAccountRef[] | undefined;
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
}

export interface OutOfQuotaInput {
  harnessId: string | null | undefined;
  model: string | null | undefined;
  running: boolean;
  lastError: string | null | undefined;
  lastItem: Pick<TimelineItem, "key" | "type" | "text"> | null | undefined;
  reports: readonly UsageReportEntry[];
  nowMs: number;
  onKey: boolean;
  accounts?: readonly UsageAccountRef[] | undefined;
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
}

export interface OutOfQuotaCard {
  harness: ApiKeyHarness;
  turnKey: string;
  claude: boolean;
  resetsAt: string | null;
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

export interface ApiKeyStore {
  view: Accessor<HarnessKeyView | null>;
  loadError: Accessor<string | null>;
  switching: Accessor<boolean>;
  busy: Accessor<boolean>;
  switchFailure: Accessor<ModeSwitchFailure | null>;
  epoch?: Accessor<number>;
  load: () => Promise<HarnessKeyView | null>;
  saveKey: (apiKey: string) => Promise<void>;
  removeKey: () => Promise<void>;
  continuation: (threadId: string) => ContinuationState | null;
  continueThread: (request: ContinueRequest) => Promise<void>;
  dismissContinuation: (threadId: string) => void;
  planModeSwitch: () => Promise<ModeSwitchPlan>;
  switchMode: (target: HarnessKeyMode) => Promise<void>;
  retrySwitch: () => Promise<void>;
  dispose: () => void;
}

export function isAntigravityThread(
  thread: Pick<RenAgent, "provider"> | null | undefined,
): boolean {
  return thread?.provider === ANTIGRAVITY_HARNESS_ID;
}

export function isDefaultClaudeThread(
  thread:
    | Pick<RenAgent, "id" | "provider" | "background" | "internal" | "workspaceId">
    | null
    | undefined,
): boolean {
  return (
    thread?.provider === CLAUDE_HARNESS_ID &&
    !isRemoteHostKey(thread.id) &&
    !thread.background &&
    !thread.internal &&
    Boolean(thread.workspaceId)
  );
}

function isGeminiWindow(window: UsageReportWindow): boolean {
  return GEMINI_RE.test(window.id) || GEMINI_RE.test(window.label);
}

function isFableWindow(window: UsageReportWindow): boolean {
  return FABLE_RE.test(window.id) || FABLE_RE.test(window.label);
}

function isUnscopedClaudeWindow(window: UsageReportWindow): boolean {
  return window.id === "five_hour" || window.id === "weekly";
}

function isExhausted(window: UsageReportWindow, nowMs: number): boolean {
  const remaining = resolveWindowRemainingPct(window);
  if (remaining === null || remaining > 0) return false;
  const resetMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  return !(Number.isFinite(resetMs) && resetMs <= nowMs);
}

function parsedResetMs(resetsAt: string | null | undefined): number {
  const ms = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function pickLatestExhausted(
  windows: readonly UsageReportWindow[],
  nowMs: number,
): QuotaWindow | null {
  const exhausted = windows.filter((window) => isExhausted(window, nowMs));
  if (exhausted.length === 0) return null;
  let latest = exhausted[0];
  if (!latest) return null;
  let latestMs = parsedResetMs(latest.resetsAt);
  for (let i = 1; i < exhausted.length; i++) {
    const window = exhausted[i];
    if (!window) continue;
    const resetMs = parsedResetMs(window.resetsAt);
    if (resetMs > latestMs) {
      latest = window;
      latestMs = resetMs;
    }
  }
  return {
    windowId: latest.id,
    resetsAt: Number.isFinite(latestMs) ? (latest.resetsAt ?? null) : null,
  };
}

export function findExhaustedQuotaWindow(
  reports: readonly UsageReportEntry[],
  nowMs: number,
  gemini = true,
): QuotaWindow | null {
  const report = reports.find(isAntigravitySource) ?? null;
  const available = report ? getEffectiveAvailableReport(report) : null;
  const windows = (available?.windows ?? []).filter(
    (window) => resolveWindowRemainingPct(window) !== null && isGeminiWindow(window) === gemini,
  );
  return pickLatestExhausted(windows, nowMs);
}

export function findExhaustedClaudeQuotaWindow(
  reports: readonly UsageReportEntry[],
  nowMs: number,
  model: string | null | undefined,
  options: ClaudeQuotaReportOptions = {},
): QuotaWindow | null {
  const report = findDefaultClaudeUsageReport(
    reports,
    options.accounts,
    options.parentHarnessByAccountId,
  );
  const available = report ? getEffectiveAvailableReport(report) : null;
  const fableModel = Boolean(model && FABLE_RE.test(model));
  const windows = (available?.windows ?? []).filter((window) => {
    if (resolveWindowRemainingPct(window) === null) return false;
    const fableWindow = isFableWindow(window);
    return fableModel
      ? fableWindow || isUnscopedClaudeWindow(window)
      : !fableWindow && isUnscopedClaudeWindow(window);
  });
  return pickLatestExhausted(windows, nowMs);
}

export function resolveOutOfQuotaCard(input: OutOfQuotaInput): OutOfQuotaCard | null {
  if (input.running || input.onKey) return null;
  const item = input.lastItem;
  const errText = turnErrorText(item);
  if (!item || errText === null) return null;

  if (input.harnessId === ANTIGRAVITY_HARNESS_ID) {
    const claude = isClaudeModel(input.model);
    const window = findExhaustedQuotaWindow(input.reports, input.nowMs, !claude);
    if (!window && !isQuotaErrorText(errText) && !isQuotaErrorText(input.lastError)) return null;
    return {
      harness: "antigravity",
      turnKey: item.key,
      claude,
      resetsAt: window?.resetsAt ?? null,
    };
  }

  if (input.harnessId === CLAUDE_HARNESS_ID) {
    const window = findExhaustedClaudeQuotaWindow(input.reports, input.nowMs, input.model, {
      accounts: input.accounts,
      parentHarnessByAccountId: input.parentHarnessByAccountId,
    });
    if (!window && !isClaudeQuotaErrorText(errText) && !isClaudeQuotaErrorText(input.lastError))
      return null;
    return {
      harness: "claude",
      turnKey: item.key,
      claude: false,
      resetsAt: window?.resetsAt ?? null,
    };
  }

  return null;
}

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
): ApiKeyStore {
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
  const currentEpoch = () => untrack(hostEpoch);
  const bumpEpoch = () => setHostEpoch((n) => n + 1);
  let loadSeq = 0;

  const isLive = (thread: T) =>
    isThread(thread) && !thread.archivedAt && thread.status !== "closed";

  type CredentialCall =
    | { method: "view" }
    | { method: "remove" }
    | { method: "save"; apiKey: string }
    | { method: "mode"; mode: HarnessKeyMode };

  const invokeCredential = (client: { admin: DaemonRpcClient }, req: CredentialCall) => {
    if (req.method === "view")
      return invokeRenAdminRpc(client, CREDENTIALS_PLUGIN_ID, "view", { harness: spec.harness });
    if (req.method === "remove")
      return invokeRenAdminRpc(client, CREDENTIALS_PLUGIN_ID, "remove", { harness: spec.harness });
    if (req.method === "save")
      return invokeRenAdminRpc(client, CREDENTIALS_PLUGIN_ID, "save", {
        harness: spec.harness,
        apiKey: req.apiKey,
      });
    return invokeRenAdminRpc(client, CREDENTIALS_PLUGIN_ID, "mode", {
      harness: spec.harness,
      mode: req.mode,
    });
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

  const commit = ({ hasKey, hint, mode, keySince }: HarnessKeyView) =>
    batch(() => {
      setView({ hasKey, hint, mode, keySince });
      setLoadError(null);
      setSwitchFailure((failure) => {
        if (failure?.target === mode) return failure;
        failedThreadIds = null;
        return null;
      });
    });

  const load = async (): Promise<HarnessKeyView | null> => {
    const epoch = currentEpoch();
    const seq = ++loadSeq;
    try {
      const next = await callCredentialRpc({ method: "view" }, parseKeyView);
      if (epoch === currentEpoch() && seq === loadSeq) commit(next);
      return next;
    } catch (err) {
      if (epoch === currentEpoch() && seq === loadSeq)
        setLoadError(errorText(err, { fallback: t("usage.apiKey.unreachable") }));
      throw err;
    }
  };

  const apply = (next: HarnessKeyView, epoch: number) => {
    if (epoch !== currentEpoch()) return;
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
  const continuing = (threadId: string) => continuations().get(threadId)?.busy === true;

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
    setContinuation(request.threadId, { turnKey: request.turnKey, busy: true, error: null });
    try {
      const ready = await exclusive(() => continueOnKey(request, epoch));
      if (!ready || epoch !== currentEpoch()) return;
      await options.sendText(request.threadId, CONTINUE_PROMPT);
      if (epoch === currentEpoch()) setContinuation(request.threadId, null);
    } catch (err) {
      if (epoch === currentEpoch()) {
        setContinuation(request.threadId, {
          turnKey: request.turnKey,
          busy: false,
          error: errorText(err, { fallback: t("usage.apiKey.continueFailed") }),
        });
      }
    }
  };

  const refresh = () => {
    const client = options.client();
    const connected = options.connected();
    if (client !== activeClient) {
      activeClient = client;
      bumpEpoch();
      loadSeq += 1;
      failedThreadIds = null;
      batch(() => {
        setView(null);
        setLoadError(null);
        setSwitchFailure(null);
        setContinuations(new Map());
      });
    } else if (!connected) {
      loadSeq += 1;
    }
    if (client && connected) void untrack(load).catch(() => {});
  };
  createEffect(refresh);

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
    continuation: (threadId) => continuations().get(threadId) ?? null,
    continueThread,
    dismissContinuation: (threadId) => {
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
  "planModeSwitch" | "switchMode" | "busy" | "switchFailure" | "retrySwitch" | "epoch"
>;

export function createModeSwitch(store: ModeSwitchStore, options: { harnessLabel?: string } = {}) {
  const harnessLabel = options.harnessLabel ?? "Antigravity";
  const [pending, setPending] = createSignal<PendingModeSwitch | null>(null);
  const [planningCount, setPlanningCount] = createSignal(0);
  const [error, setError] = createSignal<string | null>(null);
  let pendingEpoch: number | null = null;
  let planSeq = 0;

  const readEpoch = () => untrack(() => store.epoch?.() ?? 0);
  let lastEpoch = readEpoch();

  if (store.epoch) {
    createEffect(() => {
      const nextEpoch = store.epoch?.() ?? 0;
      if (nextEpoch === lastEpoch) return;
      lastEpoch = nextEpoch;
      planSeq += 1;
      pendingEpoch = null;
      batch(() => {
        setPending(null);
        setError(null);
      });
    });
  }

  const apply = (target: HarnessKeyMode, expectedEpoch: number) => {
    if (readEpoch() !== expectedEpoch) return Promise.resolve();
    planSeq += 1;
    pendingEpoch = null;
    setPending(null);
    return store.switchMode(target).catch((err) => {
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
      void store.retrySwitch().catch((err) => {
        if (readEpoch() !== reqEpoch) return;
        setError(errorText(err, { fallback: t("usage.apiKey.restartFailedFallback") }));
      });
    },
  };
}
