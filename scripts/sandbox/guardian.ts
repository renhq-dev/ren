import fsp from "node:fs/promises";
import { isRecord } from "@ren/protocol/ren/records";
import { reapTerminalWorkers } from "@ren/server/sandbox";

interface TrackedChild {
  pid: number;
  detached: boolean;
  kind: "daemon" | "web";
}

const roots = new Set<string>();
const renHomes = new Set<string>();
const children: TrackedChild[] = [];
let disarmed = false;
let cleaning = false;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalProcess(child: TrackedChild, signal: NodeJS.Signals): void {
  if (child.detached && process.platform !== "win32") {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      try {
        process.kill(child.pid, signal);
      } catch {
        return;
      }
      return;
    }
  }
  try {
    process.kill(child.pid, signal);
  } catch {
    return;
  }
}

async function waitUntilExited(pids: readonly number[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pids.every((pid) => !isAlive(pid))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function parseLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;
  if (parsed.type === "disarm") {
    disarmed = true;
    return;
  }
  if (parsed.type === "root" && typeof parsed.rootDir === "string") {
    roots.add(parsed.rootDir);
    return;
  }
  if (parsed.type === "renHome" && typeof parsed.renHome === "string") {
    renHomes.add(parsed.renHome);
    return;
  }
  if (
    parsed.type === "child" &&
    typeof parsed.pid === "number" &&
    Number.isInteger(parsed.pid) &&
    parsed.pid > 0 &&
    (parsed.kind === "daemon" || parsed.kind === "web")
  ) {
    children.push({
      pid: parsed.pid,
      detached: parsed.detached === true,
      kind: parsed.kind,
    });
  }
}

async function cleanupAndExit(): Promise<void> {
  if (cleaning) return;
  cleaning = true;
  if (disarmed) {
    process.exit(0);
  }
  const hardDeadline = setTimeout(() => {
    process.exit(0);
  }, 20_000);
  hardDeadline.unref();

  const ordered = [
    ...children.filter((c) => c.kind === "web"),
    ...children.filter((c) => c.kind === "daemon"),
  ];
  for (const child of ordered) {
    signalProcess(child, "SIGTERM");
  }
  await waitUntilExited(
    ordered.map((c) => c.pid),
    3_500,
  );
  const survivors = ordered.filter((c) => isAlive(c.pid));
  for (const child of survivors) {
    signalProcess(child, "SIGKILL");
  }
  if (survivors.length > 0) {
    await waitUntilExited(
      survivors.map((c) => c.pid),
      1_000,
    );
  }
  for (const renHome of renHomes) {
    await reapTerminalWorkers({ renHome, gracefulMs: 500, confirmMs: 1_500 }).catch(
      () => undefined,
    );
  }
  for (const rootDir of roots) {
    await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
  }
  clearTimeout(hardDeadline);
  process.exit(0);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  for (;;) {
    const nl = buffer.indexOf("\n");
    if (nl === -1) break;
    parseLine(buffer.slice(0, nl));
    buffer = buffer.slice(nl + 1);
  }
});
process.stdin.once("end", () => {
  if (buffer) parseLine(buffer);
  void cleanupAndExit();
});
process.stdin.once("close", () => {
  if (buffer) parseLine(buffer);
  void cleanupAndExit();
});
process.stdin.resume();
