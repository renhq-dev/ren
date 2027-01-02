import type { SandboxEvent } from "./sandbox.js";
import { Worker } from "node:worker_threads";
import { isRecord } from "@ren/protocol/ren/records";
import type { RunFiles } from "@ren/protocol/ren/run-origin";
import type { WorkflowMeta } from "@ren/protocol/ren/workflows";
import { errorText } from "../utils.js";
import { RunError } from "../run-host.js";

export class WorkflowScriptError extends Error {
  readonly rawMessage: string;
  readonly parallelErrors: readonly string[];
  constructor(rawMessage: string, parallelErrors: readonly string[]) {
    super(parallelErrors.length ? `${rawMessage} (${parallelErrors.join("; ")})` : rawMessage);
    this.rawMessage = rawMessage;
    this.parallelErrors = parallelErrors;
  }
}

export const budgets = {
  maxAgentCalls: 64,
  maxConcurrentAgents: 6,
  totalRunTimeoutMs: 7_200_000,
  callTimeoutMs: 3_600_000,
  cpuMs: 1000,
};

export interface Request {
  index: number;
  prompt: string;
  options: Record<string, unknown>;
}

export interface RuntimeHost {
  replayOrder?: number[];
  delivered?(index: number): void;
  agent(request: Request): Promise<unknown>;
  log(message: string): void;
  phase(title: string): void;
  summary(index: number, badge: unknown): void;
}

export async function executeScript(
  script: { body: string; meta: WorkflowMeta & { files?: RunFiles } },
  args: unknown,
  host: RuntimeHost,
  signal: AbortSignal,
  limits = budgets,
): Promise<unknown> {
  signal.throwIfAborted();
  const file = import.meta.url.endsWith(".ts") ? "./sandbox.ts" : "./sandbox.js";
  const worker = new Worker(new URL(file, import.meta.url), {
    workerData: { body: script.body, meta: script.meta, args, ...limits },
    resourceLimits: { maxOldGenerationSizeMb: 64 },
    execArgv: [],
  });
  const queue: Request[] = [];
  let active = 0;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const timeout = AbortSignal.timeout(limits.totalRunTimeoutMs);
  const stop = AbortSignal.any([signal, timeout]);
  let abort: (() => void) | undefined;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(new Error(errorText(stop.reason)));
      stop.addEventListener("abort", abort, { once: true });
      function arm() {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => reject(new Error("Workflow CPU timeout")), limits.cpuMs + 2000);
      }
      let waiting = false;
      const replies = new Map<number, object>();
      const busy = new Map<number, string>();
      const order = host.replayOrder?.slice() ?? [];
      function flush() {
        if (!waiting || replies.size === 0) return;
        const expected = order.at(0);
        if (expected !== undefined && !replies.has(expected) && active > 0) return;
        const index =
          expected !== undefined && replies.has(expected) ? expected : replies.keys().next().value;
        if (index === undefined) return;
        if (index === expected) order.shift();
        else order.length = 0;
        waiting = false;
        arm();
        busy.delete(index);
        host.delivered?.(index);
        worker.postMessage({ index, ...replies.get(index) }, []);
        replies.delete(index);
      }
      function drain() {
        while (queue.length && active < limits.maxConcurrentAgents && !stop.aborted) {
          const request = queue.shift();
          if (!request) return;
          active++;
          const reply = (data: object) => {
            if (stop.aborted) return;
            active--;
            replies.set(request.index, data);
            drain();
            flush();
          };
          void host
            .agent(request)
            .then(
              (value) => reply({ value }),
              (error: unknown) => reply({ error: errorText(error) }),
            )
            .catch(reject);
        }
      }
      arm();
      worker.once("error", reject);
      worker.once("exit", (code) => reject(new Error(`Workflow sandbox exited (${code})`)));
      worker.on("message", ({ kind, value }: SandboxEvent) => {
        try {
          switch (kind) {
            case "waiting":
              clearTimeout(watchdog);
              waiting = true;
              flush();
              break;
            case "agent": {
              const session = value.options.session;
              if (typeof session === "string" && session.trim()) {
                const name = session.trim();
                if ([...busy.values()].includes(name)) {
                  replies.set(value.index, {
                    error: new RunError("SESSION_BUSY", name).message,
                  });
                  flush();
                  break;
                }
                busy.set(value.index, name);
              }
              queue.push(value);
              drain();
              break;
            }
            case "log":
              host.log(value);
              break;
            case "phase":
              host.phase(value);
              break;
            case "summary":
              host.summary(value.index, value.badge);
              break;
            case "result":
              resolve(value);
              break;
            case "error":
              if (
                isRecord(value) &&
                typeof value.message === "string" &&
                Array.isArray(value.parallelErrors)
              ) {
                reject(
                  new WorkflowScriptError(
                    value.message,
                    value.parallelErrors.filter(
                      (entry): entry is string => typeof entry === "string",
                    ),
                  ),
                );
              } else {
                reject(new Error(typeof value === "string" ? value : JSON.stringify(value)));
              }
              break;
          }
        } catch (error) {
          reject(new Error(errorText(error)));
        }
      });
    });
  } finally {
    clearTimeout(watchdog);
    if (abort) stop.removeEventListener("abort", abort);
    worker.removeAllListeners("message");
    void worker.terminate();
  }
}
