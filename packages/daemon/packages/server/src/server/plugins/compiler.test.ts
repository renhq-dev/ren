import { type ChildProcess, execFile, fork, type ForkOptions } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  PluginCompiler,
  compilePlugin,
  compileDirectoryPlugin,
} from "./compiler.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
      ),
  );
});

async function createSplitPlugin(): Promise<{ directory: string; server: string }> {
  // Keep the platform's original spelling (including Windows short names) in symlink
  // targets. Only diagnostic expectations use canonical paths.
  const directory = await mkdtemp(path.join(tmpdir(), "ren-plugin-compiler-"));
  temporaryDirectories.push(directory);
  await Promise.all([
    mkdir(path.join(directory, "client")),
    mkdir(path.join(directory, "server")),
    mkdir(path.join(directory, "shared")),
  ]);
  const server = path.join(directory, "index.server.ts");
  await Promise.all([
    writeFile(
      path.join(directory, "shared", "labels.ts"),
      `export const label = "Server contribution";`,
    ),
    writeFile(
      path.join(directory, "client", "surface.tsx"),
      `import { Text } from "react-native";
import { label } from "../shared/labels";
export function Surface() { return <Text>{label}</Text>; }`,
    ),
    writeFile(
      path.join(directory, "server", "handler.ts"),
      `import { label } from "../shared/labels";
export function handler() { return { label }; }`,
    ),
    writeFile(
      server,
      `import { handler } from "./server/handler";
export default function contribute(server) {
  server.handle({ name: "probe" }, handler);
  return () => undefined;
}`,
    ),
  ]);
  return { directory, server };
}

describe("plugin runtime entries", () => {
  it("builds the same server bundle from unrelated launch directories", async () => {
    const { directory, server } = await createSplitPlugin();
    const launchDirectory = path.join(directory, "unrelated", "cli");
    await mkdir(launchDirectory, { recursive: true });

    const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const compiler = new URL("./compiler.ts", import.meta.url).href;
    const script = `
      const { compilePlugin } = await import(${JSON.stringify(compiler)});
      process.stdout.write(await compilePlugin(process.argv[1]));
    `;
    const args = ["--import", tsx, "--input-type=module", "--eval", script, server];
    const run = promisify(execFile);
    const [fromPlugin, fromUnrelated] = await Promise.all([
      run(process.execPath, args, { cwd: directory }),
      run(process.execPath, args, { cwd: launchDirectory }),
    ]);

    expect(fromPlugin.stdout).toContain("Server contribution");
    expect(fromUnrelated.stdout).toBe(fromPlugin.stdout);
  }, 15_000);

  it("still requires local dependencies for protocol runtime imports", async () => {
    const entries = await createSplitPlugin();
    await writeFile(
      entries.server,
      'import { TOOL_CALL_ICON_NAMES } from "@ren/protocol/agent-types"; export default () => TOOL_CALL_ICON_NAMES;',
    );

    await expect(compilePlugin(entries.server)).rejects.toThrow(
      'Could not resolve "@ren/protocol/agent-types"',
    );
  });

  it.each(["main", "module"])(
    "builds a dependency that declares only %s",
    async (field) => {
      const entries = await createSplitPlugin();
      const dependency = path.join(entries.directory, "node_modules/legacy-entry");
      await mkdir(dependency, { recursive: true });
      await writeFile(
        path.join(dependency, "package.json"),
        JSON.stringify({ name: "legacy-entry", [field]: "lib/entry.js" }),
      );
      await mkdir(path.join(dependency, "lib"));
      await writeFile(
        path.join(dependency, "lib/entry.js"),
        'exports.label = "legacy entry contribution";',
      );
      await writeFile(
        path.join(entries.directory, "shared/labels.ts"),
        'import { label } from "legacy-entry"; export { label };',
      );

      await expect(compilePlugin(entries.server)).resolves.toContain("legacy entry contribution");
    },
  );

  it("imports an SVG file from a runtime directory as its markup", async () => {
    const entries = await createSplitPlugin();
    const svg = '<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" /></svg>';
    await writeFile(path.join(entries.directory, "server", "icon.svg"), svg);
    await writeFile(entries.server, 'export { default } from "./server/icon.svg";');
    const bundle = await compilePlugin(entries.server);
    expect(new Function(`return ${bundle}`)()(() => undefined).default).toBe(svg);
  });
});

it("preserves esbuild diagnostics across the compiler boundary", async () => {
  const { server } = await createSplitPlugin();
  await writeFile(server, "export default function contribute( {");
  const error = await compilePlugin(server).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({
    name: "Error",
    message: expect.stringContaining("Expected identifier but found end of file"),
    errors: [
      expect.objectContaining({
        text: "Expected identifier but found end of file",
        location: expect.objectContaining({
          line: 1,
          lineText: "export default function contribute( {",
        }),
      }),
    ],
    warnings: [],
  });
  // A failed task does not poison the next build.
  await writeFile(server, 'export default () => "recovered";');
  await expect(compilePlugin(server)).resolves.toContain("recovered");
});

it("preserves manifest validation errors across the compiler boundary", async () => {
  const { directory } = await createSplitPlugin();
  await writeFile(path.join(directory, "ren-plugin.json"), JSON.stringify({ id: 42 }));
  const error = await compileDirectoryPlugin(directory, "0.13.2").catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ZodError);
  expect(error).toMatchObject({
    name: "ZodError",
    issues: [expect.objectContaining({ path: ["id"], code: "invalid_type" })],
  });
  await writeFile(path.join(directory, "ren-plugin.json"), "{");
  await expect(compileDirectoryPlugin(directory, "0.13.2")).rejects.toBeInstanceOf(SyntaxError);
});

it("runs the server entry of a dual plugin without reading its client entry", async () => {
  const { directory } = await createSplitPlugin();
  await writeFile(path.join(directory, "ren-plugin.json"), JSON.stringify({ id: "dual" }));
  for (const name of ["index.client.ts", "index.client.tsx"]) {
    await writeFile(path.join(directory, name), 'import "missing-ui-kit"; export default <;');
  }
  const { manifest, serverBundle } = await compileDirectoryPlugin(directory, "0.7.0");
  expect(manifest.id).toBe("dual");
  expect(serverBundle).toContain("Server contribution");
});

it.each(["index.client.ts", "index.client.tsx"])(
  "refuses a plugin whose only entry is %s",
  async (name) => {
    const { directory, server } = await createSplitPlugin();
    await rm(server);
    await writeFile(path.join(directory, "ren-plugin.json"), JSON.stringify({ id: "ui-only" }));
    await writeFile(path.join(directory, name), "export default () => () => {};");
    await expect(compileDirectoryPlugin(directory, "0.7.0")).rejects.toThrow(
      "ren runs server-only plugins and does not render plugin UI",
    );
  },
);

it("preserves filesystem error metadata for a missing entry", async () => {
  const { server } = await createSplitPlugin();
  await rm(server);
  await expect(compilePlugin(server)).rejects.toMatchObject({
    code: "ENOENT",
    errno: expect.any(Number),
    syscall: "realpath",
    path: server,
  });
});

it("forks the compiler worker with windowsHide enabled", async () => {
  const entries = await createSplitPlugin();
  const observedOptions: Array<ForkOptions | undefined> = [];
  const isolatedCompiler = new PluginCompiler({
    forkWorker: (modulePath, args, options) => {
      observedOptions.push(options);
      return fork(modulePath, args, options);
    },
  });

  const bundle = await isolatedCompiler.run({ kind: "entry", entryPath: entries.server });

  expect(bundle).toContain("Server contribution");
  expect(observedOptions).toEqual([
    expect.objectContaining({
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      windowsHide: true,
    }),
  ]);
});

describe("compiler worker pool", () => {
  // Says which task it took, then holds it until the test releases it. Draining releases the held
  // task and every later one.
  const holdingWorker = `
let holding = false;
let draining = false;
process.on("message", (message) => {
  if (message === "drain") draining = true;
  else if (message !== "release") {
    holding = true;
    const data = { pid: process.pid, task: message.directory };
    process.send({ kind: "log", data, message: "accepted" });
  }
  if (holding && (draining || message === "release")) {
    holding = false;
    process.send({ kind: "result" });
  }
});
`;

  async function createHeldCompiler() {
    const directory = await mkdtemp(path.join(tmpdir(), "ren-compiler-worker-"));
    temporaryDirectories.push(directory);
    const modulePath = path.join(directory, "worker.mjs");
    await writeFile(modulePath, holdingWorker);
    const workers: ChildProcess[] = [];
    const accepted: { pid: number; task: string }[] = [];
    let draining = false;
    const compiler = new PluginCompiler({
      forkWorker: (_modulePath, args, options) => {
        const worker = fork(modulePath, args, { ...options, execArgv: [] });
        if (draining) worker.send("drain");
        workers.push(worker);
        return worker;
      },
    });
    const run = (name: string) =>
      compiler.run({ kind: "prepare", directory: name, commands: [], environment: {} }, (data) =>
        accepted.push(data as { pid: number; task: string }),
      );
    const workerHolding = (name: string) => {
      const pid = accepted.find(({ task }) => task === name)?.pid;
      return workers.find((worker) => worker.pid === pid)!;
    };
    const tasks = () => accepted.map(({ task }) => task);
    // Releases everything first, so a failed assertion never leaves close() waiting on a held task.
    const close = async () => {
      draining = true;
      for (const worker of workers) if (worker.connected) worker.send("drain");
      await compiler.close();
    };
    return { workers, run, tasks, workerHolding, close };
  }

  // Records every real worker the compiler forks.
  function observeCompiler(options: { poolSize?: number } = {}) {
    const workers: ChildProcess[] = [];
    const compiler = new PluginCompiler({
      poolSize: options.poolSize,
      forkWorker: (modulePath, args, forkOptions) => {
        const worker = fork(modulePath, args, forkOptions);
        workers.push(worker);
        return worker;
      },
    });
    return { compiler, workers };
  }

  async function clientTask() {
    const entries = await createSplitPlugin();
    return { kind: "entries" as const, entries: { client: entries.client, server: null } };
  }

  const compiled = expect.objectContaining({
    clientBundle: expect.stringContaining("Client contribution"),
  });

  function hasExited(worker: ChildProcess): boolean {
    return worker.exitCode !== null || worker.signalCode !== null;
  }

  it("runs two tasks in parallel by default and queues the rest", async () => {
    const held = await createHeldCompiler();
    try {
      const names = ["one", "two", "three"];
      const results = names.map((name) => held.run(name));

      await expect.poll(held.tasks, { timeout: 10_000 }).toHaveLength(2);
      expect(held.workers).toHaveLength(2);
      expect(held.tasks()).not.toContain("three");

      held.workerHolding("one").send("release");
      await expect.poll(held.tasks, { timeout: 10_000 }).toContain("three");
      held.workerHolding("two").send("release");
      held.workerHolding("three").send("release");

      await expect(Promise.all(results)).resolves.toHaveLength(3);
      expect(held.workers).toHaveLength(2);
    } finally {
      await held.close();
    }
  }, 30_000);

  it("reuses one worker for tasks that do not overlap", async () => {
    const observed = observeCompiler({ poolSize: 3 });
    const task = await clientTask();
    try {
      expect(await observed.compiler.run(task)).toEqual(compiled);
      expect(await observed.compiler.run(task)).toEqual(compiled);

      expect(observed.workers).toHaveLength(1);
    } finally {
      await observed.compiler.close();
    }
  }, 30_000);

  it("fails only the task of a worker that crashes and drains the rest", async () => {
    const held = await createHeldCompiler();
    try {
      const crashed = expect(held.run("crashed")).rejects.toThrow("Plugin compiler worker");
      const survivor = held.run("survivor");
      const queued = held.run("queued");
      await expect.poll(held.tasks, { timeout: 10_000 }).toHaveLength(2);

      held.workerHolding("crashed").kill("SIGKILL");
      await crashed;
      await expect.poll(held.tasks, { timeout: 10_000 }).toContain("queued");
      held.workerHolding("survivor").send("release");
      held.workerHolding("queued").send("release");

      await expect(Promise.all([survivor, queued])).resolves.toHaveLength(2);
    } finally {
      await held.close();
    }
  }, 30_000);

  it("finishes accepted tasks and leaves no worker running once closed", async () => {
    const observed = observeCompiler();
    const task = await clientTask();
    const results = Promise.all(Array.from({ length: 3 }, () => observed.compiler.run(task)));

    await observed.compiler.close();

    // Read before anything else is awaited: close() itself has to leave no worker running.
    expect(observed.workers).toHaveLength(2);
    expect(observed.workers.map(hasExited)).toEqual([true, true]);
    expect(await results).toEqual([compiled, compiled, compiled]);
  }, 30_000);
});
