import { spawn } from "node:child_process";
import type { Env } from "./layout.ts";

export const TIMED_OUT = 124;

export function bin(env: Env, name: string, fallback: string): string {
  return env[name]?.trim() || fallback;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function run(
  command: readonly string[],
  options: {
    env?: Env;
    cwd?: string;
    inherit?: boolean;
    echoStderr?: boolean;
    timeoutMs?: number;
    stopWhen?: (output: string) => boolean;
  } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const [file, ...args] = command;
    if (!file) {
      resolve({ code: 127, stdout: "", stderr: "missing command" });
      return;
    }
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        code: 127,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    let phase: "running" | "stopping" | "done" = "running";
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (code: number) => {
      if (phase === "done") return;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({ code: phase === "stopping" ? TIMED_OUT : code, stdout, stderr });
      phase = "done";
    };
    const stop = () => {
      if (phase !== "running") return;
      phase = "stopping";
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (child.kill()) killTimer = setTimeout(() => child.kill("SIGKILL"), 250);
    };
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(stop, options.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (options.stopWhen?.(stdout)) stop();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (options.echoStderr) process.stderr.write(chunk);
      if (options.stopWhen?.(stderr)) stop();
    });
    child.once("error", (error) => {
      stderr ||= error.message;
      finish(127);
    });
    child.once("close", (code, signal) => finish(code ?? (signal ? 128 : 1)));
  });
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function seconds(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  const value = raw ? Number(raw) : Number.NaN;
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export async function waitFor(
  check: () => Promise<boolean>,
  timeoutSeconds: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (!(await check())) {
    if (Date.now() >= deadline) return false;
    await sleep(1000);
  }
  return true;
}
