import type { ConnectionState } from "../daemon-client-core.js";
import { DaemonConnectionError } from "../daemon-connection-error.js";

export const SEND_RECONNECT_RECOVERY_TIMEOUT_MS = 15_000;
const MAX_SEND_RECONNECT_ATTEMPTS = 5;

export interface SendReconnectRecoveryDeps {
  readonly totalTimeoutMs: number;
  readonly reconnectTimeoutMs?: number;
  readonly getStatus: () => ConnectionState["status"];
  readonly getGeneration: () => number;
  readonly canReconnect: () => boolean;
  readonly getTerminalError?: () => Error | null;
  readonly subscribeStatus: (listener: (state: ConnectionState) => void) => () => void;
  readonly subscribeReconnectDisabled: (listener: () => void) => () => void;
}

function isRecoverableConnectionLoss(error: unknown): error is DaemonConnectionError {
  return error instanceof DaemonConnectionError && error.code === "DAEMON_CONNECTION_LOST";
}

function waitForReconnect(
  deps: SendReconnectRecoveryDeps,
  afterGeneration: number,
  timeoutMs: number,
  lastError: Error,
): Promise<void> {
  const status = deps.getStatus();
  if (status === "connected" && deps.getGeneration() > afterGeneration) return Promise.resolve();
  if (status === "disposed") {
    return Promise.reject(
      new DaemonConnectionError("Daemon client closed", "DAEMON_CONNECTION_LOST", {
        cause: lastError,
      }),
    );
  }
  if (!deps.canReconnect()) return Promise.reject(deps.getTerminalError?.() ?? lastError);

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let unsubscribeStatus = () => {};
    let unsubscribeDisabled = () => {};
    const timer = setTimeout(() => {
      fail(lastError);
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      unsubscribeStatus();
      unsubscribeDisabled();
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const checkState = (nextStatus: ConnectionState["status"]) => {
      if (nextStatus === "connected" && deps.getGeneration() > afterGeneration) {
        succeed();
      } else if (nextStatus === "disposed") {
        fail(
          new DaemonConnectionError("Daemon client closed", "DAEMON_CONNECTION_LOST", {
            cause: lastError,
          }),
        );
      } else if (!deps.canReconnect()) {
        fail(deps.getTerminalError?.() ?? lastError);
      }
    };

    unsubscribeStatus = deps.subscribeStatus((next) => checkState(next.status));
    unsubscribeDisabled = deps.subscribeReconnectDisabled(() => checkState(deps.getStatus()));
    checkState(deps.getStatus());
  });
}

export async function runWithSendReconnectRecovery<T>(
  deps: SendReconnectRecoveryDeps,
  attempt: (timeoutMs: number) => Promise<T>,
): Promise<T> {
  const deadline = Date.now() + deps.totalTimeoutMs;
  let recoveryBudgetMs = deps.reconnectTimeoutMs ?? SEND_RECONNECT_RECOVERY_TIMEOUT_MS;
  let retries = 0;
  let lastConnectionError: DaemonConnectionError | null = null;

  for (;;) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new DaemonConnectionError(
        "Timed out waiting for message send",
        "DAEMON_REQUEST_TIMEOUT",
      );
    }
    const attemptGeneration = deps.getGeneration();
    try {
      return await attempt(remainingMs);
    } catch (error) {
      if (
        deps.getStatus() === "disposed" &&
        error instanceof Error &&
        error.message === "Daemon client closed" &&
        !(error instanceof DaemonConnectionError)
      ) {
        throw new DaemonConnectionError("Daemon client closed", "DAEMON_CONNECTION_LOST", {
          cause: lastConnectionError ?? error,
        });
      }
      if (
        !isRecoverableConnectionLoss(error) ||
        !deps.canReconnect() ||
        retries >= MAX_SEND_RECONNECT_ATTEMPTS
      ) {
        throw error;
      }
      lastConnectionError = error;
      const waitBudgetMs = Math.min(recoveryBudgetMs, deadline - Date.now());
      if (waitBudgetMs <= 0) {
        throw error;
      }
      const waitStartedAt = Date.now();
      await waitForReconnect(deps, attemptGeneration, waitBudgetMs, error);
      recoveryBudgetMs -= Date.now() - waitStartedAt;
      retries += 1;
    }
  }
}
