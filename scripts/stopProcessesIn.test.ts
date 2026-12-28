import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stopProcessesIn } from "./stop-processes-in.mjs";

const LIFETIME = "setTimeout(() => {}, 60_000);";
const READY = `console.log("ready"); ${LIFETIME}`;
const children: ChildProcess[] = [];
let work: string;
let elsewhere: string;

async function startDetached({
  script = READY,
  home = elsewhere,
  cwd = elsewhere,
  args = [] as string[],
}) {
  const child = spawn(process.execPath, ["-e", script, ...args], {
    cwd,
    detached: true,
    env: { HOME: home },
    stdio: ["ignore", "pipe", "ignore"],
  });
  children.push(child);
  const [output] = await once(child.stdout, "data");
  return { child, output: String(output).trim() };
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

beforeEach(() => {
  const tmp = fs.realpathSync(os.tmpdir());
  work = fs.mkdtempSync(path.join(tmp, "stop-processes-"));
  elsewhere = fs.mkdtempSync(path.join(tmp, "stop-processes-"));
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const dir of [work, elsewhere]) fs.rmSync(dir, { recursive: true, force: true });
});

describe("stopProcessesIn", () => {
  it("stops a detached process whose home is in the directory", async () => {
    const { child } = await startDetached({ home: path.join(work, "home") });
    const exited = once(child, "exit");

    expect(stopProcessesIn(work)).toBe(1);

    expect(await exited).toEqual([null, "SIGKILL"]);
  });

  it("reaps already paused workers if stopping a later worker fails", async () => {
    const home = path.join(work, "home");
    const workers = await Promise.all([startDetached({ home }), startDetached({ home })]);
    const kill = process.kill.bind(process);
    const paused: number[] = [];
    const spy = vi.spyOn(process, "kill").mockImplementation((pid, sig) => {
      if (sig === "SIGSTOP") {
        if (paused.length) throw new Error("failed to stop worker");
        paused.push(pid);
      }
      return kill(pid, sig);
    });
    try {
      expect(() => stopProcessesIn(work)).toThrow("failed to stop worker");
    } finally {
      spy.mockRestore();
    }
    const stopped = workers.find(({ child }) => child.pid === paused[0]);
    await expect.poll(() => stopped?.child.signalCode).toBe("SIGKILL");
  });

  it("stops a process known only by a file it writes in the directory", async () => {
    const log = JSON.stringify(path.join(work, "daemon.log"));
    const { child } = await startDetached({
      script: `require("node:fs").openSync(${log}, "a"); ${READY}`,
    });
    const exited = once(child, "exit");

    expect(stopProcessesIn(work)).toBe(1);

    expect(await exited).toEqual([null, "SIGKILL"]);
  });

  it("stops detached descendants whose environment no longer names the directory", async () => {
    const parent = await startDetached({
      home: path.join(work, "home"),
      script: `const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(LIFETIME)}], { detached: true, env: {}, stdio: "ignore" });
        child.once("spawn", () => console.log(child.pid)); ${LIFETIME}`,
    });

    expect(stopProcessesIn(work)).toBe(2);

    await expect.poll(() => isRunning(Number(parent.output))).toBe(false);
  });

  it("leaves processes that only look at the directory running", async () => {
    const log = path.join(work, "daemon.log");
    fs.writeFileSync(log, "");
    const observers = [
      await startDetached({
        script: `require("node:fs").openSync(${JSON.stringify(log)}, "r"); ${READY}`,
      }),
      await startDetached({ cwd: work }),
      await startDetached({ args: ["grep", ` HOME=${work}/home`] }),
    ];

    expect(stopProcessesIn(work)).toBe(0);

    for (const { child } of observers) expect(isRunning(child.pid!)).toBe(true);
  });
});
