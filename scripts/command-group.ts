import { spawn, type ChildProcess } from "node:child_process";

export function watchCommands(cwd: string, env: NodeJS.ProcessEnv) {
  const children = new Set<ChildProcess>();
  const detached = process.platform !== "win32";
  let signal: NodeJS.Signals | null = null;
  const forward = (sig: NodeJS.Signals) => {
    signal ??= sig;
    for (const child of children) {
      try {
        if (detached && child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch (error) {
        if (!(
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "ESRCH"
        )) {
          throw error;
        }
      }
    }
  };
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);

  return {
    interrupted: () => signal,
    start(cmd: string, args: string[]) {
      const child = spawn(cmd, args, { cwd, env, detached, stdio: ["ignore", "pipe", "pipe"] });
      children.add(child);
      child.once("close", () => children.delete(child));
      return child;
    },
    dispose() {
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
    },
  };
}
