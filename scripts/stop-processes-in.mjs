import { spawnSync } from "node:child_process";

function list(command, args) {
  const { stdout, error } = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (error) throw error;
  return stdout.split("\n");
}

function findWritersIn(dir) {
  const found = new Set();
  let pid;
  let writable = false;
  for (const line of list("lsof", ["-nPw", "-u", String(process.getuid()), "-Fpan"])) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("f")) writable = false;
    else if (line.startsWith("a")) writable = /^a[wu]/.test(line);
    else if (writable && line.startsWith(`n${dir}/`)) found.add(pid);
  }
  return found;
}

function findProcessesIn(dir) {
  const found = findWritersIn(dir);
  const children = new Map();
  const commands = new Map();
  for (const line of list("ps", ["axww", "-o", "pid=,ppid=,command="])) {
    const match = /^\s*(\d+)\s+(\d+) (.*)$/.exec(line);
    if (!match) continue;
    const [pid, parent] = [Number(match[1]), Number(match[2])];
    commands.set(pid, match[3]);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  for (const line of list("ps", ["axeww", "-o", "pid=,command="])) {
    const match = /^\s*(\d+) (.*)$/.exec(line);
    const command = match && commands.get(Number(match[1]));
    if (!command || !match[2].startsWith(command)) continue;
    const env = match[2].substring(command.length);
    if (env.includes(` HOME=${dir}/`) || env.includes(` TMPDIR=${dir}/`))
      found.add(Number(match[1]));
  }
  for (const pid of found) for (const child of children.get(pid) ?? []) found.add(child);
  return found;
}

function signal(pid, name) {
  try {
    process.kill(pid, name);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

export function stopProcessesIn(dir) {
  const paused = new Set();
  let found;
  try {
    do {
      found = [...findProcessesIn(dir)].filter((pid) => !paused.has(pid));
      for (const pid of found) {
        signal(pid, "SIGSTOP");
        paused.add(pid);
      }
    } while (found.length);
    return paused.size;
  } finally {
    for (const pid of paused) signal(pid, "SIGKILL");
  }
}
