import type { RenAgentHandle, RenApi } from "@ren/client";
import {
  createLimitSkips,
  limitKey,
  type SkipReason,
  skipReasonForError,
  skipReasonForIdleOutput,
} from "./limits.js";

export const SKIPPED_STATUS = "skipped";
export const IDLE_MS = 10 * 60_000;

interface WarmHelperSpec {
  key: string;
  provider: string;
  modeId?: string;
  thinkingOptionId?: string;
  systemPrompt: string;
  cwd: string;
  title: string;
  metadata: Record<string, string>;
  outputSchema: Record<string, unknown>;
}

interface WarmHelperOptions {
  logPrefix: string;
  timeoutMs: number;
  maxUses: number;
  deleteThread: (threadId: string) => Promise<void>;
  now?: () => number;
}

interface WarmHelperRunResult {
  status: string;
  lastMessage: string | null;
  error?: string | null;
}

export interface WarmHelper {
  run(
    ren: RenApi,
    spec: WarmHelperSpec,
    prompt: string,
    signal: AbortSignal,
    validate: (raw: string | null) => boolean,
  ): Promise<WarmHelperRunResult | null>;
  dispose(): Promise<void>;
  skippedUntil(provider: string): number | null;
}

interface WarmEntry {
  handle: RenAgentHandle;
  key: string;
  uses: number;
}

export function filterUnskipped<T extends { provider: string }>(
  candidates: readonly T[],
  helper: Pick<WarmHelper, "skippedUntil">,
): T[] {
  return candidates.filter((candidate) => helper.skippedUntil(candidate.provider) === null);
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.resolve(null);
  }
  let onAbort: (() => void) | undefined;
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
    }),
  ]).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
}

function buildCreateOptions(spec: WarmHelperSpec, prompt: string) {
  return {
    config: {
      provider: spec.provider,
      ...(spec.modeId ? { modeId: spec.modeId } : {}),
      ...(spec.thinkingOptionId ? { thinkingOptionId: spec.thinkingOptionId } : {}),
      systemPrompt: spec.systemPrompt,
      toolPolicy: {
        preapproved: [],
        unmatched: "deny" as const,
        denyMessage: "This helper may not run tools or actions.",
      },
    },
    cwd: spec.cwd,
    background: true,
    title: spec.title,
    metadata: spec.metadata,
    outputSchema: spec.outputSchema,
    prompt,
  };
}

function resultSkipReason(result: WarmHelperRunResult): SkipReason | null {
  if (result.error) return skipReasonForError(result.error);
  if (result.status === "idle") return skipReasonForIdleOutput(result.lastMessage);
  return null;
}

export function createWarmHelper(options: WarmHelperOptions): WarmHelper {
  const { logPrefix, timeoutMs, maxUses, deleteThread, now = Date.now } = options;
  const limits = createLimitSkips();
  const disposed = new AbortController();
  const inFlight = new Set<Promise<unknown>>();
  let warm: WarmEntry | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const track = <T>(promise: Promise<T>): Promise<T> => {
    inFlight.add(promise);
    void promise
      .finally(() => {
        inFlight.delete(promise);
      })
      .catch(() => undefined);
    return promise;
  };

  const teardown = async ({ handle }: WarmEntry): Promise<void> => {
    try {
      await deleteThread(handle.id);
    } catch (deleteError) {
      try {
        await handle.archive();
      } catch (archiveError) {
        console.error(
          `${logPrefix} Failed to clean up helper ${handle.id}:`,
          deleteError,
          archiveError,
        );
      }
    }
  };

  const takeWarm = (): WarmEntry | null => {
    clearTimeout(idleTimer);
    const entry = warm;
    warm = null;
    return entry;
  };

  const teardownWarm = async (): Promise<void> => {
    const entry = takeWarm();
    if (entry) await teardown(entry);
  };

  const keepOrTeardown = async (entry: WarmEntry, ok: boolean): Promise<void> => {
    if (!ok || warm || disposed.signal.aborted || entry.uses >= maxUses) {
      await teardown(entry);
      return;
    }
    warm = entry;
    idleTimer = setTimeout(() => void track(teardownWarm()), IDLE_MS);
    idleTimer.unref?.();
  };

  const execute = async (
    ren: RenApi,
    spec: WarmHelperSpec,
    prompt: string,
    signal: AbortSignal,
    isOk: (result: WarmHelperRunResult) => boolean,
  ): Promise<WarmHelperRunResult | null> => {
    const attempt = async (entry: WarmEntry, reply: Promise<WarmHelperRunResult>) => {
      let ok = false;
      try {
        const result = await raceAbort(reply, signal);
        if (!result || signal.aborted) return null;
        ok = isOk(result);
        return result;
      } catch (error) {
        if (signal.aborted) return null;
        throw error;
      } finally {
        await keepOrTeardown({ ...entry, uses: entry.uses + 1 }, ok);
      }
    };

    const held = takeWarm();
    if (held?.key === spec.key) {
      const result = await attempt(held, held.handle.run(prompt, { timeoutMs })).catch(
        (error: unknown) => ({
          status: "error",
          lastMessage: null,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      if (!result || isOk(result) || resultSkipReason(result) !== null) return result;
    } else if (held) {
      await teardown(held);
    }
    if (signal.aborted) return null;
    const handle = await ren.agents.create(buildCreateOptions(spec, prompt));
    return attempt({ handle, key: spec.key, uses: 0 }, handle.waitForFinish(timeoutMs));
  };

  const runChecked = async (
    ren: RenApi,
    spec: WarmHelperSpec,
    prompt: string,
    signal: AbortSignal,
    validate: (raw: string | null) => boolean,
  ): Promise<WarmHelperRunResult | null> => {
    const key = limitKey(spec.provider);
    const skipped = limits.skipped(key, now());
    if (skipped !== null) {
      return {
        status: SKIPPED_STATUS,
        lastMessage: null,
        error: `${skipped.reason} until ${new Date(skipped.until).toISOString()}`,
      };
    }
    const noteSkip = (reason: SkipReason | null) => {
      if (!reason) return;
      const until = limits.recordReason(key, reason, now());
      console.log(
        `${logPrefix} skipping ${key} until ${new Date(until).toISOString()} after a ${reason}`,
      );
    };
    const isOk = (result: WarmHelperRunResult) =>
      result.status === "idle" && validate(result.lastMessage);
    try {
      const result = await execute(ren, spec, prompt, signal, isOk);
      if (result && !isOk(result)) noteSkip(resultSkipReason(result));
      return result;
    } catch (error) {
      noteSkip(skipReasonForError(error instanceof Error ? error.message : String(error)));
      throw error;
    }
  };

  return {
    async run(ren, spec, prompt, callerSignal, validate) {
      const signal = AbortSignal.any([callerSignal, disposed.signal]);
      if (signal.aborted) return null;
      return track(runChecked(ren, spec, prompt, signal, validate));
    },
    async dispose() {
      disposed.abort();
      void track(teardownWarm());
      await Promise.allSettled(inFlight);
    },
    skippedUntil(provider) {
      return limits.skippedUntil(limitKey(provider), now());
    },
  };
}
