import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  buildWorktreeSetupDetail,
  runWorktreeAutoTerminals,
} from "./worktree-bootstrap.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import {
  createWorktree as createWorktreePrimitive,
  type WorktreeConfig,
  resolveWorktreeRuntimeEnv,
} from "../utils/worktree.js";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import type { TerminalSession } from "../terminal/terminal.js";

interface CreateAgentWorktreeTestOptions {
  cwd: string;
  branchName: string;
  baseBranch: string;
  worktreeSlug: string;
  renHome?: string;
}

interface CreateAgentWorktreeTestResult {
  worktree: WorktreeConfig;
  shouldBootstrap: boolean;
}

async function cleanupTerminalManager(terminalManager: TerminalManager): Promise<void> {
  const terminalsByCwd = await Promise.all(
    terminalManager.listDirectories().map((cwd) => terminalManager.getTerminals(cwd)),
  );
  const terminals = terminalsByCwd.flat();
  await Promise.all(terminals.map((terminal) => killTerminal(terminalManager, terminal)));
  terminalManager.killAll();
}

function killTerminal(terminalManager: TerminalManager, terminal: TerminalSession): Promise<void> {
  return terminalManager.killTerminalAndWait(terminal.id, {
    gracefulTimeoutMs: 100,
    forceTimeoutMs: 100,
  });
}

async function createBootstrapWorktreeForTest(
  options: CreateAgentWorktreeTestOptions,
): Promise<CreateAgentWorktreeTestResult> {
  const worktree = await createWorktreePrimitive({
    cwd: options.cwd,
    worktreeSlug: options.worktreeSlug,
    source: {
      kind: "branch-off",
      baseBranch: options.baseBranch,
      branchName: options.branchName,
    },

    renHome: options.renHome,
  });
  return { worktree, shouldBootstrap: true };
}

describe("workspace setup detail", () => {
  it("serializes output only in command logs while retaining the legacy string field", () => {
    const detail = buildWorktreeSetupDetail({
      worktree: { worktreePath: "/workspace", branchName: "feature" },
      results: [
        {
          command: "echo ready",
          cwd: "/workspace",
          stdout: "ready\n",
          stderr: "",
          exitCode: 0,
          durationMs: 10,
        },
      ],
    });
    const serialized = JSON.stringify(detail);
    expect(JSON.parse(serialized)).toMatchObject({
      log: "",
      commands: [{ log: "ready\n", status: "completed", exitCode: 0 }],
    });
    expect(serialized.split("ready\\n")).toHaveLength(2);
  });
  it("retains bounded per-command output and truncation without an aggregate copy", () => {
    const detail = buildWorktreeSetupDetail({
      worktree: { worktreePath: "/workspace", branchName: "feature" },
      results: [
        {
          command: "large-output",
          cwd: "/workspace",
          stdout: "prefix-" + "x".repeat(100000) + "-suffix",
          stderr: "",
          exitCode: 0,
          durationMs: 10,
        },
      ],
    });
    expect(detail.log).toBe("");
    expect(detail.truncated).toBe(true);
    expect(detail.commands[0]?.log).toContain("prefix-");
    expect(detail.commands[0]?.log).toContain("-suffix");
    expect(detail.commands[0]?.log).toContain("...<output truncated in the middle>...");
    expect(Buffer.byteLength(detail.commands[0]!.log)).toBeLessThanOrEqual(64 * 1024);
  });
});

describe("runWorktreeAutoTerminals", () => {
  let tempDir: string;
  let repoDir: string;
  let renHome: string;
  let realTerminalManagers: TerminalManager[];

  beforeEach(() => {
    realTerminalManagers = [];
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "worktree-bootstrap-test-")));
    repoDir = join(tempDir, "repo");
    renHome = join(tempDir, "ren-home");

    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "pipe" });
    writeFileSync(join(repoDir, "file.txt"), "hello\n");
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "pipe" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "initial"], {
      cwd: repoDir,
      stdio: "pipe",
    });
  });

  afterEach(async () => {
    await Promise.all(realTerminalManagers.map(cleanupTerminalManager));
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("waits for terminal output before sending bootstrap commands", async () => {
    writeFileSync(
      join(repoDir, "ren.json"),
      JSON.stringify({
        worktree: {
          terminals: [
            {
              name: "Ready Terminal",
              command: "echo ready",
            },
          ],
        },
      }),
    );
    execFileSync("git", ["add", "ren.json"], { cwd: repoDir, stdio: "pipe" });
    execFileSync(
      "git",
      ["-c", "commit.gpgsign=false", "commit", "-m", "add terminal bootstrap config"],
      {
        cwd: repoDir,
        stdio: "pipe",
      },
    );

    const worktreeBootstrap = await createBootstrapWorktreeForTest({
      cwd: repoDir,
      branchName: "feature-terminal-readiness",
      baseBranch: "main",
      worktreeSlug: "feature-terminal-readiness",
      renHome,
    });

    let readyAt = 0;
    let sendAt = 0;
    let outputListener: ((chunk: { data: string }) => void) | null = null;

    await runWorktreeAutoTerminals({
      workspaceId: "ws-terminal-readiness",
      worktree: worktreeBootstrap.worktree,
      workspaceCwd: worktreeBootstrap.worktree.worktreePath,
      runtimeEnv: await resolveWorktreeRuntimeEnv(worktreeBootstrap.worktree),
      projectConfigStore: createTestProjectConfigStore(),
      terminalManager: {
        async getTerminals() {
          return [];
        },
        async createTerminal(options) {
          setTimeout(() => {
            readyAt = Date.now();
            outputListener?.({ data: "$ " });
          }, 25);
          return {
            id: "term-ready",
            name: options.name ?? "Terminal",
            cwd: options.cwd,
            send: () => {
              sendAt = Date.now();
            },
            subscribe: (listener) => {
              outputListener = (chunk) => listener({ type: "output", data: chunk.data });
              return () => {
                outputListener = null;
              };
            },
            onExit: () => () => {},
            onCommandFinished: () => () => {},
            onTitleChange: () => () => {},
            getSize: () => ({ rows: 0, cols: 0 }),
            getTitle: () => undefined,
            getExitInfo: () => null,
            hasOutput: () => false,

            kill: () => {},
            killAndWait: async () => {},
          };
        },
        registerCwdEnv() {},
        getTerminal() {
          return undefined;
        },
        killTerminal() {},
        async killTerminalAndWait() {},
        listDirectories() {
          return [];
        },
        killAll() {},
        subscribeTerminalsChanged() {
          return () => {};
        },
      },
    });

    expect(readyAt).toBeGreaterThan(0);
    expect(sendAt).toBeGreaterThan(0);
    expect(sendAt).toBeGreaterThanOrEqual(readyAt);
  });

  interface CreateTerminalCall {
    cwd: string;
    name?: string;
    title?: string;
    env?: Record<string, string>;
  }

  interface StubTerminalRecord {
    id: string;
    triggerExit: (exitCode: number) => void;
    triggerCommandFinished: (exitCode: number) => void;
    sentInputs: string[];
  }

  function createStubTerminalManager(
    createTerminalCalls: CreateTerminalCall[],
    terminalRecords: StubTerminalRecord[] = [],
  ): TerminalManager {
    let terminalCounter = 0;
    const sessionsById = new Map<string, TerminalSession>();

    return {
      async getTerminals() {
        return [];
      },
      async createTerminal(options: CreateTerminalCall): Promise<TerminalSession> {
        createTerminalCalls.push(options);
        terminalCounter += 1;
        const terminalId = `term-${terminalCounter}`;
        let exitHandler: ((info: { exitCode: number | null }) => void) | null = null;
        let commandFinishedHandler: ((info: { exitCode: number | null }) => void) | null = null;
        const sentInputs: string[] = [];
        terminalRecords.push({
          id: terminalId,
          sentInputs,
          triggerCommandFinished: (exitCode) => {
            commandFinishedHandler?.({ exitCode });
          },
          triggerExit: (exitCode) => {
            if (exitHandler) {
              exitHandler({ exitCode });
            }
          },
        });

        const session: TerminalSession = {
          id: terminalId,
          name: options.name ?? "Terminal",
          cwd: options.cwd,
          send: (message) => {
            if (message.type === "input") {
              sentInputs.push(message.data);
            }
          },
          subscribe: () => () => {},
          onExit: (handler) => {
            exitHandler = handler;
            return () => {
              if (exitHandler === handler) {
                exitHandler = null;
              }
            };
          },
          onCommandFinished: (handler) => {
            commandFinishedHandler = handler;
            return () => {
              if (commandFinishedHandler === handler) {
                commandFinishedHandler = null;
              }
            };
          },
          hasOutput: () => true,

          kill: () => {},
          onTitleChange: () => () => {},
          getSize: () => ({ rows: 1, cols: 1 }),
          getTitle: () => undefined,
          getReplayPreamble: () => "",
          getExitInfo: () => null,
          killAndWait: async () => {},
        };
        sessionsById.set(terminalId, session);
        return session;
      },
      registerCwdEnv() {},
      getTerminal(id) {
        return sessionsById.get(id);
      },
      async replayTerminal() {
        return null;
      },
      async setTerminalTitle() {
        return false;
      },
      killTerminal() {},
      async killTerminalAndWait() {},
      async captureTerminal() {
        return { lines: [], totalLines: 0 };
      },
      listDirectories() {
        return [];
      },
      killAll() {},
      subscribeTerminalsChanged() {
        return () => {};
      },
    };
  }

});
