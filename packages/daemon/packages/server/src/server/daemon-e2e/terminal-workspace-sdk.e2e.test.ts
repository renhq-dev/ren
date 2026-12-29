import { resolveDaemonVersion } from "../daemon-version.js";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { createRenClient, type RenClient, type RenTerminal } from "@ren/client";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestRenDaemon, type TestRenDaemon } from "../test-utils/ren-daemon.js";

let daemon: TestRenDaemon;
let client: DaemonClient;
let cwd: string;
let sdk: RenClient;

beforeEach(async () => {
  cwd = await createTempDir("terminal-workspace-sdk-");
  const nextDaemon = await createTestRenDaemon();
  onTestFinished(() => nextDaemon.close());
  daemon = nextDaemon;

  const nextClient = new DaemonClient({ url: `ws://127.0.0.1:${nextDaemon.port}/ws` });
  onTestFinished(() => nextClient.close());
  await nextClient.connect();
  client = nextClient;

  const nextSdk = createRenClient({ url: `ws://127.0.0.1:${nextDaemon.port}/ws` });
  onTestFinished(() => nextSdk.close());
  await nextSdk.connect();
  sdk = nextSdk;
});

// A running process retitles its terminal whenever it likes, so ownership is compared without it.
function identity(terminal: RenTerminal | null) {
  if (!terminal) return terminal;
  const { title: _title, ...rest } = terminal;
  return rest;
}

test("SDK and workspace handles preserve ownership and actual process directories", async () => {
  const first = await createWorkspace("main");
  const second = await createWorkspace("feature-work");
  const nested = path.join(cwd, "nested");
  await mkdir(nested);
  const a = await sdk.terminals.create({ workspaceId: first, name: "Main" });
  const b = await sdk.workspaces.ref(second).terminals.create({ name: "Feature", cwd: nested });
  const c = await sdk.terminals.create({
    workspaceId: second,
    cwd: daemon.workDir,
    name: "Outside",
  });
  expect(identity(a.current())).toEqual({ id: a.id, workspaceId: first, cwd, name: "Main" });
  expect(identity(b.current())).toEqual({
    id: b.id,
    workspaceId: second,
    cwd: nested,
    name: "Feature",
  });
  expect(identity(c.current())).toEqual({
    id: c.id,
    workspaceId: second,
    cwd: daemon.workDir,
    name: "Outside",
  });
  const result = await sdk.workspaces.ref(second).terminals.list({ requestId: "feature-list" });
  expect(result.requestId).toBe("feature-list");
  expect(result.entries.map(identity)).toEqual(
    expect.arrayContaining([identity(b.current()), identity(c.current())]),
  );
  expect(result.entries).toHaveLength(2);
  expect((await sdk.terminals.list()).entries).toHaveLength(3);
  expect((await sdk.terminals.list({ cwd })).entries.map(identity)).toEqual([
    identity(a.current()),
    identity(b.current()),
  ]);
  const ref = sdk.terminals.ref(b.id);
  expect(ref.current()).toBeNull();
  expect(identity(await ref.refresh())).toEqual(identity(b.current()));
  await ref.kill();
  expect(await ref.refresh()).toBeNull();
  expect((await sdk.terminals.list({ workspaceId: second })).entries.map(identity)).toEqual([
    identity(c.current()),
  ]);
  expect((await sdk.terminals.list({ workspaceId: first })).entries.map(identity)).toEqual([
    identity(a.current()),
  ]);
});

test("SDK creates a command terminal and sends literal input and key tokens", async () => {
  const workspaceId = await createWorkspace("Input");
  const terminal = await sdk.terminals.create({
    workspaceId,
    command: process.execPath,
    args: [
      "-e",
      "process.stdin.setRawMode(true); process.stdin.resume(); console.log('READY'); let hex = ''; process.stdin.on('data', data => { hex += data.toString('hex'); console.log('HEX:' + hex); });",
    ],
    size: { rows: 35, cols: 120 },
  });
  const screen = async () => (await terminal.capture({ stripAnsi: true })).lines.join("\n");
  await expect.poll(screen).toContain("READY");
  expect(terminal.write("Enter")).toBe(5);
  await expect.poll(screen).toContain("HEX:456e746572");
  expect(terminal.sendKeys(["Enter", "Tab", "Escape", "C-c"])).toBe(4);
  await expect.poll(screen).toContain("HEX:456e7465720d091b03");
  const capture = await terminal.capture({
    start: 0,
    end: 0,
    stripAnsi: true,
    requestId: "capture-first",
  });
  expect(capture).toMatchObject({ terminalId: terminal.id, requestId: "capture-first" });
  expect(capture.lines).toHaveLength(1);
  await terminal.kill();
  expect(terminal.current()).toBeNull();
  expect((await sdk.terminals.list({ workspaceId })).entries).toEqual([]);
});

test("terminal creation rejects unknown and archived owners, including explicit cwd overrides", async () => {
  const workspaceId = await createWorkspace("Archived");
  await sdk.workspaces.ref(workspaceId).archive();
  for (const id of [workspaceId, "wks_missing"]) {
    await expect(sdk.terminals.create({ workspaceId: id })).rejects.toThrow(/not active/);
    await expect(sdk.terminals.create({ workspaceId: id, cwd })).rejects.toThrow(/not active/);
    const raw = await client.createTerminal(cwd, undefined, undefined, { workspaceId: id });
    expect(raw).toMatchObject({
      terminal: null,
      error: `Workspace ${id} is not active or does not exist`,
    });
  }
  expect((await sdk.terminals.list()).entries).toEqual([]);
  expect((await client.fetchWorkspaces()).entries).toEqual([]);
});

test("plugin handlers operate terminals through their host-owned ren API", async () => {
  const workspaceId = await createWorkspace("Plugin workspace");
  const pluginDirectory = path.join(cwd, "plugin");
  await mkdir(pluginDirectory);
  await writeFile(
    path.join(pluginDirectory, "ren-plugin.json"),
    JSON.stringify({
      id: "terminal-sdk",
      requirements: { ren: `>=${resolveDaemonVersion(import.meta.url)}` },
    }),
  );
  await writeFile(
    path.join(pluginDirectory, "index.server.ts"),
    `
import { defineRpc } from "@ren/plugin";
import { z } from "zod";
const operate = defineRpc({ name: "operate", input: z.object({ workspaceId: z.string(), command: z.string() }), output: z.object({ workspaceIds: z.array(z.string()), lines: z.array(z.string()), remaining: z.number() }) });
async function waitForTerminalOutput(terminal, text) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const capture = await terminal.capture({ stripAnsi: true });
    if (capture.lines.some(line => line.includes(text))) return capture.lines;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for plugin terminal output: " + text);
}
export default function contribute(server) {
  server.handle(operate, async ({ workspaceId, command }, { ren }) => {
    const workspace = ren.workspaces.ref(workspaceId);
    const terminal = await workspace.terminals.create({ command, args: ["-e", "process.stdin.setRawMode(true); process.stdin.resume(); console.log('PLUGIN READY'); let hex = ''; process.stdin.on('data', data => { hex += data.toString('hex'); console.log('PLUGIN:' + hex); });"] });
    try {
      await waitForTerminalOutput(terminal, "PLUGIN READY");
      terminal.write("Enter");
      await waitForTerminalOutput(terminal, "PLUGIN:456e746572");
      terminal.sendKeys(["Enter"]);
      const lines = await waitForTerminalOutput(terminal, "PLUGIN:456e7465720d");
      const listed = await workspace.terminals.list();
      await ren.terminals.ref(terminal.id).kill();
      return { workspaceIds: listed.entries.map(entry => entry.workspaceId), lines, remaining: (await workspace.terminals.list()).entries.length };
    } finally {
      await terminal.kill();
    }
  });
  return () => {};
}`,
  );
  await client.patchDaemonConfig({ pluginsEnabled: true });
  await client.installDirectoryPlugin(pluginDirectory);
  try {
    const result = await client.invokePluginRpc("terminal-sdk", "operate", {
      workspaceId,
      command: process.execPath,
    });
    expect(result).toMatchObject({
      workspaceIds: [workspaceId],
      remaining: 0,
      lines: expect.arrayContaining([expect.stringContaining("PLUGIN:456e7465720d")]),
    });
  } finally {
    await client.removePlugin("terminal-sdk");
  }
}, 30_000);

async function createWorkspace(title: string): Promise<string> {
  const result = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title });
  if (!result.workspace) throw new Error(result.error ?? "Workspace creation failed");
  return result.workspace.id;
}

test("listing by workspace ID keeps terminals in a shared directory separate", async () => {
  const first = await createWorkspace("main");
  const second = await createWorkspace("feature-work");
  await client.createTerminal(cwd, "main terminal", undefined, { workspaceId: first });
  const created = await client.createTerminal(cwd, "feature terminal", undefined, {
    workspaceId: second,
  });
  expect(created.error).toBeNull();

  const result = await client.listTerminals(undefined, undefined, { workspaceId: second });
  expect(result.terminals).toEqual([
    expect.objectContaining({ id: created.terminal?.id, workspaceId: second, cwd }),
  ]);
});

test.runIf(process.platform !== "win32")(
  "a missing command fails creation without leaving a terminal listed",
  async () => {
    const workspaceId = await createWorkspace("Missing command");
    await expect(
      sdk.terminals.create({
        workspaceId,
        name: "Missing command",
        command: "ren-test-absent-terminal-command",
      }),
    ).rejects.toThrow("ren-test-absent-terminal-command: command not found");
    expect((await sdk.terminals.list({ workspaceId })).entries).toEqual([]);
    const control = await sdk.terminals.create({
      workspaceId,
      command: process.execPath,
      args: ["-e", "process.stdin.resume()"],
    });
    expect((await sdk.terminals.list({ workspaceId })).entries.map((entry) => entry.id)).toEqual([
      control.id,
    ]);
    await control.kill();
    expect((await sdk.terminals.list({ workspaceId })).entries).toEqual([]);
  },
);

test("a terminal without a workspace outlives the workspace in its directory", async () => {
  const workspaceId = await createWorkspace("Archived around it");
  const command = {
    command: process.execPath,
    args: ["-e", "console.log('READY'); process.stdin.resume()"],
  };
  const owned = await client.createTerminal(cwd, "owned", undefined, { workspaceId, ...command });
  const standalone = await client.createTerminal(cwd, "standalone", undefined, command);
  expect(standalone.error).toBeNull();
  expect(standalone.terminal?.workspaceId).toBeUndefined();

  await client.archiveWorkspace(workspaceId);

  await expect
    .poll(async () => (await client.listTerminals()).terminals.map((terminal) => terminal.id))
    .not.toContain(owned.terminal?.id);
  expect((await client.listTerminals(cwd)).terminals.map((terminal) => terminal.id)).toEqual([
    standalone.terminal?.id,
  ]);
  await client.killTerminal(standalone.terminal!.id);
});

test("an attached viewer answers a program's queries and the host does otherwise", async () => {
  const program = `
    process.stdin.setRawMode(true);
    process.stdin.on("data", (data) => {
      if (String(data) === "q") process.stdout.write("\\x1b[c");
      else console.log("GOT" + JSON.stringify(String(data)));
    });
    console.log("READY");
  `;
  const created = await client.createTerminal(cwd, "queries", undefined, {
    command: process.execPath,
    args: ["-e", program],
  });
  const terminalId = created.terminal!.id;
  const screen = async () => (await client.captureTerminal(terminalId)).lines.join("\n");
  await expect.poll(screen).toContain("READY");

  let live = "";
  const observation = client.observeTerminal(
    terminalId,
    (event) => {
      if (event.type === "output") live += new TextDecoder().decode(event.data);
    },
    { restore: { mode: "full-snapshot" }, answersQueries: true },
  );
  await observation.ready;
  client.sendTerminalInput(terminalId, { type: "input", data: "q" });
  await expect.poll(() => live).toContain("\x1b[c");
  client.sendTerminalInput(terminalId, { type: "query_reply", data: "\x1b[?1;2c" });
  await expect.poll(screen).toContain('GOT"\\u001b[?1;2c"');
  expect(await screen()).not.toContain("62;4;22c");

  await observation.release();
  client.sendTerminalInput(terminalId, { type: "input", data: "q" });
  await expect.poll(screen).toContain('GOT"\\u001b[?62;4;22c"');
  await client.killTerminal(terminalId);
});

test("host-wide terminal observation tracks every workspace, metadata and release", async () => {
  const first = await createWorkspace("Observe first");
  const second = await createWorkspace("Observe second");
  expect(client.getLastServerInfoMessage()?.features?.terminalCollection).toBe(true);
  const observation = client.observeTerminals({});
  let terminals = (await observation.ready).terminals;
  const update = observation.subscribe({
    snapshot: (value) => {
      terminals = value.terminals;
    },
    update: (value) => {
      terminals = value.terminals;
    },
  });
  try {
    expect(terminals).toEqual([]);
    const scoped = client.observeTerminals({ workspaceId: first });
    const scopedSnapshot = await scoped.ready;
    let owned = scopedSnapshot.terminals;
    const releaseScoped = scoped.subscribe({
      snapshot: (value) => {
        owned = value.terminals;
      },
      update: (value) => {
        owned = value.terminals;
      },
    });
    // Use a controlled process: interactive shells publish their own OSC title on startup.
    const command = {
      command: process.execPath,
      args: ["-e", "console.log('READY'); process.stdin.resume()"],
    };
    const a = await sdk.terminals.create({
      workspaceId: first,
      name: "First terminal",
      ...command,
    });
    const b = await sdk.terminals.create({
      workspaceId: second,
      name: "Second terminal",
      ...command,
    });
    await expect
      .poll(async () => (await a.capture({ stripAnsi: true })).lines.join("\n"))
      .toContain("READY");
    await expect
      .poll(async () => (await b.capture({ stripAnsi: true })).lines.join("\n"))
      .toContain("READY");
    await expect.poll(() => terminals.map((item) => item.id).sort()).toEqual([a.id, b.id].sort());
    expect(terminals.every((item) => item.cwd === cwd && item.createdAt)).toBe(
      true,
    );
    expect(terminals.map((item) => item.workspaceId).sort()).toEqual([first, second].sort());
    await expect.poll(() => owned.map((item) => item.id)).toEqual([a.id]);
    releaseScoped();
    await scoped.release();
    await client.renameTerminal({ terminalId: a.id, title: "Renamed terminal" });
    await expect
      .poll(() => terminals.find((item) => item.id === a.id)?.title)
      .toBe("Renamed terminal");
    await b.kill();
    await expect.poll(() => terminals.map((item) => item.id)).toEqual([a.id]);
    await a.kill();
    await expect.poll(() => terminals).toEqual([]);
  } finally {
    update();
    await observation.release();
  }
}, 60_000);

// A terminal under an id the client chose. Creates without one are what the rest of this file does.
const echoProgram = {
  command: process.execPath,
  args: ["-e", "process.stdin.on('data', (chunk) => process.stdout.write('echo:' + chunk))"],
};

function createEchoTerminal(input: { workspaceId: string; terminalId: string; name?: string }) {
  const { workspaceId, terminalId, name } = input;
  return client.createTerminal(cwd, name, undefined, { ...echoProgram, workspaceId, terminalId });
}

/** Subscribes, types `input` and waits for the program to answer it. */
async function expectEcho(terminalId: string, input: string): Promise<void> {
  let output = "";
  const observation = client.observeTerminal(terminalId, (event) => {
    if (event.type === "output") {
      output += new TextDecoder().decode(event.data);
    }
  });
  try {
    await observation.ready;
    client.sendTerminalInput(terminalId, { type: "input", data: `${input}\r` });
    await expect.poll(() => output, { timeout: 10_000 }).toContain(`echo:${input}`);
  } finally {
    await observation.release();
  }
}

test.each([
  ["a UUID", randomUUID()],
  ["an opaque string", "term_custom_1"],
])(
  "a terminal created with %s as its id is listed, subscribed to and killed under it",
  async (_, terminalId) => {
    expect(client.getLastServerInfoMessage()?.features?.terminalCreateWithId).toBe(true);
    const workspaceId = await createWorkspace("Client-chosen id");

    const created = await createEchoTerminal({ workspaceId, terminalId });

    expect(created.error).toBeNull();
    expect(created.terminal?.id).toBe(terminalId);
    const listed = await client.listTerminals(cwd);
    expect(listed.terminals.map((terminal) => terminal.id)).toEqual([terminalId]);
    await expectEcho(terminalId, "ping");
    expect((await client.killTerminal(terminalId)).success).toBe(true);
    await expect.poll(async () => (await client.listTerminals(cwd)).terminals).toEqual([]);
  },
);

test("a create without a terminal id is given a trm_ id", async () => {
  const workspaceId = await createWorkspace("Host-chosen id");

  const created = await client.createTerminal(cwd, undefined, undefined, {
    ...echoProgram,
    workspaceId,
  });

  expect(created.terminal?.id).toMatch(/^trm_[0-9a-f]{16}$/);
});

test("a second create with a taken terminal id is refused and leaves the first running", async () => {
  const workspaceId = await createWorkspace("Taken id");
  const terminalId = "my-opaque-id";
  await createEchoTerminal({ workspaceId, terminalId, name: "First" });

  const second = await createEchoTerminal({ workspaceId, terminalId, name: "Second" });

  expect(second).toMatchObject({ terminal: null, error: "terminal_id_in_use" });
  const listed = await client.listTerminals(cwd);
  expect(listed.terminals.map((terminal) => [terminal.id, terminal.name])).toEqual([
    [terminalId, "First"],
  ]);
  await expectEcho(terminalId, "still-here");
});

test("concurrent creates with one terminal id start exactly one terminal", async () => {
  const workspaceId = await createWorkspace("Concurrent id");
  const terminalId = "term_custom_2";

  const results = await Promise.all([
    createEchoTerminal({ workspaceId, terminalId }),
    createEchoTerminal({ workspaceId, terminalId }),
  ]);

  expect(results.map((result) => result.error).sort()).toEqual([null, "terminal_id_in_use"]);
  const listed = await client.listTerminals(cwd);
  expect(listed.terminals.map((terminal) => terminal.id)).toEqual([terminalId]);
  await expectEcho(terminalId, "one");
});

test("a blank terminal id is refused and starts nothing", async () => {
  const workspaceId = await createWorkspace("Blank id");

  await expect(createEchoTerminal({ workspaceId, terminalId: "   " })).rejects.toThrow(
    "terminalId",
  );

  expect((await client.listTerminals(cwd)).terminals).toEqual([]);
});
