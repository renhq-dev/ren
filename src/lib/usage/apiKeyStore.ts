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
import { isRemoteHostKey } from "../daemon/hostRef";
import type { TimelineItem } from "../timeline/timeline";
import { findDefaultClaudeUsageReport, isAntigravitySource } from "./usagePrefs";
import {
  formatUsageReset,
  resolveWindowRemainingPct,
  type UsageResetFormatOptions,
} from "./usageFormat";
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
  accounts?: readonly UsageAccountRef[];
  parentHarnessByAccountId?: ReadonlyMap<string, string>;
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
  accounts?: readonly UsageAccountRef[];
  parentHarnessByAccountId?: ReadonlyMap<string, string>;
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
  document?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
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
  return Boolean(
    thread &&
    thread.provider === CLAUDE_HARNESS_ID &&
    !isRemoteHostKey(thread.id) &&
    !thread.background &&
    !thread.internal &&
    Boolean(thread.workspaceId),
  );
}

export function formatResetPhrase(
  resetsAt: string | null | undefined,
  nowMs: number,
  options?: UsageResetFormatOptions,
): string | null {
  const reset = formatUsageReset(resetsAt, nowMs, options);
  return reset ? reset.label.replace(/^Resets/, "resets") : null;
}

function isGeminiWindow(window: UsageReportWindow): boolean {
  return GEMINI_RE.test(window.id) || GEMINI_RE.test(window.label ?? "");
}

function isFableWindow(window: UsageReportWindow): boolean {
  return FABLE_RE.test(window.id) || FABLE_RE.test(window.label ?? "");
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

function pickLatestExhausted(
  windows: readonly UsageReportWindow[],
  nowMs: number,
): QuotaWindow | null {
  const exhausted = windows.filter((window) => isExhausted(window, nowMs));
  if (exhausted.length === 0) return null;
  const latest = exhausted.reduce((best, window) =>
    Date.parse(window.resetsAt ?? "") > Date.parse(best.resetsAt ?? "") ? window : best,
  );
  return { windowId: latest.id, resetsAt: latest.resetsAt ?? null };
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
  const credential = target === "key" ? "the API key" : "your subscription";
  return `${count} ${count === 1 ? "thread" : "threads"} couldn't restart on ${credential}.`;
}

function readable<T>(value: T | null): T {
  if (!value) throw new Error("This host sent settings ren can't read.");
  return value;
}

function createApiKeyStore<T extends ApiKeyThread>(
  spec: HarnessKeySpec,
  options: ApiKeyStoreOptions<T>,
  hooks: ApiKeyStoreHooks<T>,
): ApiKeyStore {
  const { isThread } = hooks;
  const doc = options.document ?? (typeof document === "undefined" ? null : document);
  const now = options.now ?? Date.now;
  const [view, setView] = createSignal<HarnessKeyView | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [switching, setSwitching] = createSignal(false);
  const [running, setRunning] = createSignal(0);
  const [switchFailure, setSwitchFailure] = createSignal<ModeSwitchFailure | null>(null);
  const [continuations, setContinuations] = createSignal<ReadonlyMap<string, ContinuationState>>(
    new Map(),
  );
  let queue: Promise<unknown> = Promise.resolve();
  let failedThreadIds: readonly string[] | null = null;
  let loadSeq = 0;

  const isLive = (thread: T) =>
    isThread(thread) && !thread.archivedAt && thread.status !== "closed";

  const runRpc = async <R>(
    call: (client: { admin: DaemonRpcClient }) => Promise<R>,
  ): Promise<R> => {
    const client = options.client();
    if (!client || !options.connected()) throw new Error("Not connected to this host.");
    try {
      return await call(client);
    } catch (err) {
      throw new Error(daemonErrorText(err), { cause: err });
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
    const seq = ++loadSeq;
    try {
      const next = readable(
        parseKeyView(
          await runRpc((client) =>
            invokeRenAdminRpc(client, CREDENTIALS_PLUGIN_ID, "view", { harness: spec.harness }),
          ),
        ),
      );
      if (seq === loadSeq) commit(next);
      return next;
    } catch (err) {
      if (seq === loadSeq) setLoadError(errorText(err, { fallback: "Couldn't reach this host." }));
      throw err;
    }
  };

  const apply = (next: HarnessKeyView) => {
    loadSeq += 1;
    commit(next);
  };

  const putMode = async (mode: HarnessKeyMode) =>
    apply(
      readable(
        parseKeyChange(
          await runRpc((client) =>
            invokeRenAdminRpc(client, CREDENTIALS_PLUGIN_ID, "mode", {
              harness: spec.harness,
              mode,
            }),
          ),
        ),
      ),
    );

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

  const putKey = async (apiKey: string) =>
    apply(
      readable(
        parseKeyView(
          await runRpc((client) =>
            invokeRenAdminRpc(client, CREDENTIALS_PLUGIN_ID, "save", {
              harness: spec.harness,
              apiKey,
            }),
          ),
        ),
      ),
    );

  const planModeSwitch = async (): Promise<ModeSwitchPlan> => {
    const live = (await options.listThreads()).filter(isLive);
    return { restart: live.length, busy: live.filter(isBusy).length };
  };

  const putKeyMode = async () => {
    const current = await load();
    if (!current?.hasKey) throw new Error("Save an API key first.");
    await putMode("key");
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

  const restartThreads = async (target: HarnessKeyMode, retryIds?: readonly string[] | null) => {
    setSwitchFailure(null);
    let threads: readonly T[];
    try {
      threads = await options.listThreads();
    } catch (err) {
      failedThreadIds = retryIds ?? null;
      setSwitchFailure({ target, message: `Couldn't list threads to restart. ${errorText(err)}` });
      return;
    }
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
      const shouldRefresh = activeRetryIds !== null ? !thread.archivedAt : isLive(thread);
      if (shouldRefresh) {
        try {
          await options.refreshThread(thread.id);
        } catch {
          nextFailed.push(thread.id);
          continue;
        }
      }
      if (shouldRefresh || target === "subscription")
        await markSpan(thread, target, thread.updatedAt);
    }
    failedThreadIds = nextFailed.length > 0 ? nextFailed : null;
    if (nextFailed.length > 0)
      setSwitchFailure({ target, message: restartFailure(nextFailed.length, target) });
  };

  const runSwitch = async (
    target: HarnessKeyMode,
    write: () => Promise<unknown>,
    retryIds?: readonly string[] | null,
  ) => {
    if (switching()) return;
    setSwitching(true);
    try {
      await exclusive(async () => {
        await write();
        await restartThreads(target, retryIds);
      });
    } finally {
      setSwitching(false);
    }
  };

  const switchMode = (target: HarnessKeyMode) =>
    runSwitch(target, target === "key" ? putKeyMode : () => putMode("subscription"));

  const retrySwitch = async () => {
    const target = switchFailure()?.target;
    if (!target) return;
    await runSwitch(
      target,
      async () => {
        const current = await load();
        if (current && current.mode !== target) {
          throw new Error(
            current.mode === "key"
              ? `${spec.name} is on the API key again.`
              : `${spec.name} is on your subscription again.`,
          );
        }
      },
      failedThreadIds,
    );
  };

  const removeKey = async () => {
    const result = await exclusive(async () => {
      const removed = readable(
        parseKeyChange(
          await runRpc((client) =>
            invokeRenAdminRpc(client, CREDENTIALS_PLUGIN_ID, "remove", { harness: spec.harness }),
          ),
        ),
      );
      apply(removed);
      return removed;
    });
    if (result.changed) await runSwitch("subscription", () => Promise.resolve());
  };

  const assertEligibleContinue = (threadId: string) => {
    const thread = options.threads().find((candidate) => candidate.id === threadId);
    if (isRemoteHostKey(threadId) || !thread || !isThread(thread))
      throw new Error(spec.ineligibleMessage);
  };

  const continueOnKey = async (request: ContinueRequest) => {
    assertEligibleContinue(request.threadId);
    await putKeyMode();
    await options.refreshThread(request.threadId);
    const thread = options.threads().find((candidate) => candidate.id === request.threadId);
    await markSpan({ id: request.threadId, labels: thread?.labels ?? {} }, "key", request.after);
    const report = hooks.findUsageReport(options.reports());
    if (report) void options.refreshUsage(report.id);
  };

  const continueThread = async (request: ContinueRequest) => {
    assertEligibleContinue(request.threadId);
    if (continuing(request.threadId)) return;
    setContinuation(request.threadId, { turnKey: request.turnKey, busy: true, error: null });
    try {
      await exclusive(() => continueOnKey(request));
      await options.sendText(request.threadId, CONTINUE_PROMPT);
      setContinuation(request.threadId, null);
    } catch (err) {
      setContinuation(request.threadId, {
        turnKey: request.turnKey,
        busy: false,
        error: errorText(err, { fallback: "Couldn't continue on the API key." }),
      });
    }
  };

  const refresh = () => {
    if (options.client() && options.connected()) void untrack(load).catch(() => {});
  };
  const onVisibility = () => {
    if (doc?.visibilityState === "visible") refresh();
  };
  doc?.addEventListener("visibilitychange", onVisibility);
  createEffect(refresh);

  return {
    view,
    loadError,
    switching,
    busy: () => running() > 0,
    switchFailure,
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
    dispose: () => doc?.removeEventListener("visibilitychange", onVisibility),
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
>;

export function createModeSwitch(store: ModeSwitchStore, options: { harnessLabel?: string } = {}) {
  const harnessLabel = options.harnessLabel ?? "Antigravity";
  const [pending, setPending] = createSignal<PendingModeSwitch | null>(null);
  const [planning, setPlanning] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const apply = (target: HarnessKeyMode) => {
    setPending(null);
    return store.switchMode(target).catch((err) =>
      setError(
        errorText(err, {
          fallback: target === "key" ? "Couldn't use the API key." : "Couldn't switch back.",
        }),
      ),
    );
  };

  const request = async (target: HarnessKeyMode) => {
    setError(null);
    setPending(null);
    setPlanning(true);
    let plan: ModeSwitchPlan;
    try {
      plan = await store.planModeSwitch();
    } catch (err) {
      setError(`Couldn't list ${harnessLabel} threads. ${errorText(err)}`);
      return;
    } finally {
      setPlanning(false);
    }
    if (plan.restart === 0) await apply(target);
    else setPending({ target, ...plan });
  };

  return {
    pending,
    busy: () => planning() || store.busy(),
    failure: () => store.switchFailure(),
    error,
    dismissError: () => setError(null),
    request,
    confirm: async () => {
      const current = pending();
      if (current) await apply(current.target);
    },
    cancel: () => setPending(null),
    retry: () => {
      setError(null);
      store
        .retrySwitch()
        .catch((err) => setError(errorText(err, { fallback: "Couldn't restart the threads." })));
    },
  };
}
