import type { ConnectionState } from "../daemon-client-core.js";
import { DaemonConnectionError } from "../daemon-connection-error.js";

const SEND_RECONNECT_RECOVERY_TIMEOUT_MS = 15_000;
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribeStatus: (() => void) | undefined;
  let unsubscribeDisabled: (() => void) | undefined;
  return new Promise<void>((resolve, reject) => {
    const checkState = (status: ConnectionState["status"]) => {
      if (status === "connected" && deps.getGeneration() > afterGeneration) {
        resolve();
      } else if (status === "disposed") {
        reject(
          new DaemonConnectionError("Daemon client closed", "DAEMON_CONNECTION_LOST", {
            cause: lastError,
          }),
        );
      } else if (!deps.canReconnect()) {
        reject(deps.getTerminalError?.() ?? lastError);
      }
    };

    timer = setTimeout(() => reject(lastError), timeoutMs);
    unsubscribeStatus = deps.subscribeStatus((next) => checkState(next.status));
    unsubscribeDisabled = deps.subscribeReconnectDisabled(() => checkState(deps.getStatus()));
    checkState(deps.getStatus());
  }).finally(() => {
    clearTimeout(timer);
    unsubscribeStatus?.();
    unsubscribeDisabled?.();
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
