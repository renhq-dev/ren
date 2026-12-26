import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createIsolatedGitEnv } from "../../../utils/git-test-env.js";
import { DaemonClient, waitForAgentState } from "../../test-utils/daemon-client.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { createTestRenDaemon, type TestRenDaemon } from "../../test-utils/ren-daemon.js";

let root: string;
let writer: string;
let main: string;
let daemon: TestRenDaemon;
let client: DaemonClient;
let headAtLaunch: string | null;
let turnGate: { promise: Promise<void>; resolve: () => void } | null;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    env: createIsolatedGitEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

function publish(content: string): string {
  writeFileSync(path.join(writer, "README.md"), content);
  git(writer, "add", ".");
  git(writer, "commit", "-qm", content);
  git(writer, "push", "-q", "origin", "main");
  return git(writer, "rev-parse", "HEAD");
}

const head = () => git(main, "rev-parse", "HEAD");

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "ren-main-checkout-daemon-")));
  writer = path.join(root, "writer");
  main = path.join(root, "main");
  const origin = path.join(root, "origin.git");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", writer);
  git(writer, "remote", "add", "origin", origin);
  publish("one");
  git(root, "clone", "-q", origin, main);

  headAtLaunch = null;
  turnGate = null;
  const claude = createTestAgentClient("claude", {
    beforeTurnComplete: async () => {
      await turnGate?.promise;
    },
  });
  const createSession = claude.createSession.bind(claude);
  claude.createSession = (...args) => {
    headAtLaunch = head();
    return createSession(...args);
  };
  daemon = await createTestRenDaemon({ pluginsEnabled: false, agentClients: { claude } });
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.21.4" });
  await client.connect();
});

afterEach(async () => {
  turnGate?.resolve();
  turnGate = null;
  await client.close();
  await daemon.close();
  rmSync(root, { recursive: true, force: true });
});

it("updates the main checkout before a thread launches in it, unless turned off", async () => {
  await client.openProject(main);
  const second = publish("two");
  git(main, "fetch", "-q");
  await client.createAgent({ provider: "claude", cwd: main });
  expect(headAtLaunch).toBe(second);

  const { config } = await client.patchDaemonConfig({
    ren: { mainCheckoutAutoUpdate: { enabled: false } },
  });
  expect(config.ren.mainCheckoutAutoUpdate).toEqual({ enabled: false });
  publish("three");
  git(main, "fetch", "-q");
  await client.createAgent({ provider: "claude", cwd: main });
  expect(headAtLaunch).toBe(second);
}, 60_000);

it("updates the main checkout after a background fetch", async () => {
  const second = publish("two");
  await client.openProject(main);
  await client.fetchWorkspaces({ subscribe: {} });
  await expect.poll(head, { timeout: 30_000 }).toBe(second);
  await expect
    .poll(
      async () => {
        const { entries } = await client.fetchWorkspaces();
        return entries.map(({ gitRuntime }) => gitRuntime?.behindOfOrigin);
      },
      { timeout: 15_000 },
    )
    .toEqual([0]);
}, 60_000);

it("updates the main checkout once the last running agent finishes", async () => {
  const first = head();
  const { workspace } = await client.openProject(main);
  await client.fetchWorkspaces({ subscribe: {} });
  await expect
    .poll(
      async () => {
        const { entries } = await client.fetchWorkspaces();
        return entries.map(({ gitRuntime }) => gitRuntime?.behindOfOrigin);
      },
      { timeout: 15_000 },
    )
    .toEqual([0]);

  const agent = await client.createAgent({
    provider: "claude",
    cwd: main,
    ...(workspace ? { workspaceId: workspace.id } : {}),
  });
  turnGate = Promise.withResolvers<void>();
  try {
    await client.sendMessage(agent.id, "Hold main checkout");
    await waitForAgentState(client, agent.id, (snapshot) => snapshot.status === "running");

    const second = publish("two");
    git(main, "fetch", "-q");
    await expect
      .poll(
        async () => {
          const { entries } = await client.fetchWorkspaces();
          return entries.map(({ gitRuntime }) => gitRuntime?.behindOfOrigin);
        },
        { timeout: 15_000 },
      )
      .toEqual([1]);
    expect(head()).toBe(first);

    turnGate.resolve();
    turnGate = null;
    await waitForAgentState(client, agent.id, (snapshot) => snapshot.status === "idle");

    await expect.poll(head, { timeout: 15_000 }).toBe(second);
    await expect
      .poll(
        async () => {
          const { entries } = await client.fetchWorkspaces();
          return entries.map(({ gitRuntime }) => gitRuntime?.behindOfOrigin);
        },
        { timeout: 15_000 },
      )
      .toEqual([0]);
  } finally {
    turnGate?.resolve();
    turnGate = null;
  }
}, 60_000);
