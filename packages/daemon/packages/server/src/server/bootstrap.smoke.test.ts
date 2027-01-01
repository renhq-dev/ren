import { hash } from "bcryptjs";
import { resolveDaemonVersion } from "./daemon-version.js";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { ChildProcess } from "node:child_process";
import type { Query } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeAgentClient } from "./agent/providers/claude/agent.js";
import http from "node:http";
import path from "node:path";
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import pino from "pino";
import { createSpeechService, type SpeechService } from "./speech/speech-runtime.js";
import { gate } from "./test-utils/gate.js";
import { afterEach, onTestFinished, describe, expect, test, vi } from "vitest";
import { WebSocket } from "ws";

import { createRenDaemon, parseListenString, type RenDaemonConfig } from "./bootstrap.js";
import { BuiltinPluginLoader } from "./plugins/builtin/index.js";
import { loadConfig } from "./config.js";
import {
  FileBackedProjectRegistry,
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { parseStoredAgentRecord, type StoredAgentRecord } from "./agent/agent-storage.js";
import { readAllHomeAgentRecords, withHomeAgentStorage } from "./test-utils/agent-storage.js";
import { ensureAgentLoaded, loadAgentHistory } from "./agent/agent-loading.js";
import { AgentManagerShuttingDownError } from "./agent/agent-manager.js";
import { ownerRequest } from "./test-utils/owner-request.js";
import { createTestRenDaemon } from "./test-utils/ren-daemon.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { isPlatform } from "../test-utils/platform.js";
import { findFreePort } from "../test-utils/free-port.js";
import { configureGitProcessPolicy, getGitProcessPolicy } from "../utils/run-git-command.js";
import { DEFAULT_GIT_PROCESS_POLICY } from "../utils/git-process-scheduler.js";

interface HeldAgentClose {
  started: Promise<void>;
  arm(): void;
  closeSession(): Promise<void>;
  finish(): void;
}

interface BlockedDaemonShutdown {
  probeReconnect(): Promise<WebSocketProbeResult>;
  tryCreateAgent(): Promise<"created" | "rejected">;
  finish(): Promise<void>;
}

type WebSocketProbeResult =
  | { status: "connected" }
  | { status: "rejected"; statusCode: number | null };

/** Speech starts last, so this fails a startup that has already done everything else. */
function speechFailingToStart(): SpeechService {
  return {
    ...createSpeechService({ logger: pino({ level: "silent" }) }),
    start: () => {
      throw new Error("speech failed to start");
    },
  };
}

describe("ren-daemon daemon bootstrap", () => {
  test.each(["a failed start", "stop"] as const)(
    "%s waits for the checkout read under way",
    async (ending) => {
      const renHomeRoot = await mkdtemp(path.join(os.tmpdir(), "ren-git-teardown-"));
      onTestFinished(() => rm(renHomeRoot, { recursive: true, force: true }));
      const renHome = path.join(renHomeRoot, ".ren-daemon");
      const createdAt = "2026-07-31T00:00:00.000Z";
      await new FileBackedProjectRegistry(
        path.join(renHome, "projects", "projects.json"),
        pino({ level: "silent" }),
      ).upsert(
        createPersistedProjectRecord({
          projectId: "existing-project",
          rootPath: renHomeRoot,
          kind: "non_git",
          displayName: "Existing",
          createdAt,
          updatedAt: createdAt,
        }),
      );
      const read = gate();
      const disposal = gate();
      const daemon = await createRenDaemon(
        {
          listen: "127.0.0.1:0",
          renHome,
          corsAllowedOrigins: [],
          mcpEnabled: false,
          agentClients: createTestAgentClients(),
          agentStoragePath: path.join(renHome, "agents"),
        },
        pino({ level: "silent" }),
        {
          builtinPlugins: new BuiltinPluginLoader(undefined, []),
          lazyTerminalWorker: true,
          reconciliationCheckouts: {
            getCheckout: async (cwd, options) => {
              options?.signal?.addEventListener("abort", () => disposal.enter());
              await read.pass();
              return {
                cwd,
                isGit: false,
                currentBranch: null,
                remoteUrl: null,
                worktreeRoot: null,
                isRenOwnedWorktree: false,
                mainRepoRoot: null,
              };
            },
          },
          speechService:
            ending === "stop"
              ? createSpeechService({ logger: pino({ level: "silent" }) })
              : speechFailingToStart(),
        },
      );
      onTestFinished(async () => {
        read.release();
        await Promise.allSettled([daemon.stop()]);
      });
      await read.entered;

      let ended = false;
      const teardown = (async () => {
        if (ending === "stop") {
          await daemon.start();
          await daemon.stop();
        } else {
          await expect(daemon.start()).rejects.toThrow("speech failed to start");
        }
        ended = true;
      })();
      // Teardown has asked for the read to stop. Give it time to finish if it is not waiting.
      await disposal.entered;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(ended).toBe(false);
      read.release();
      await teardown;
    },
  );

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("reload changes only the extra TCP listeners without replacing the main endpoint", async () => {
    const daemon = await createTestRenDaemon({ hostnames: [] });
    const local = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    const address = `127.0.0.2:${daemon.port}`;
    const configPath = path.join(daemon.renHome, "config.json");
    try {
      await local.connect();
      const persist = (listen: string) =>
        writeFile(
          configPath,
          JSON.stringify({ version: 1, daemon: { listen } }),
        );
      await persist(`${daemon.config.listen},${address}`);
      expect(await local.reloadDaemonConfig()).toMatchObject({
        appliedPaths: expect.arrayContaining(["daemon.listen"]),
        restartRequiredPaths: [],
      });
      expect((await fetch(`http://${address}/api/health`)).ok).toBe(true);
      const rejectedHost = await new Promise<number | undefined>((resolve, reject) => {
        const request = http.get(
          `http://${address}/api/health`,
          { headers: { host: "unlisted.example.test" } },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        );
        request.on("error", reject);
      });
      expect(rejectedHost).toBe(403);

      await persist("127.0.0.3:0");
      expect(await local.reloadDaemonConfig()).toMatchObject({
        appliedPaths: expect.arrayContaining(["daemon.listen"]),
        restartRequiredPaths: ["daemon.listen"],
      });
      expect((await local.getDaemonStatus()).listen).toBe(`127.0.0.1:${daemon.port}`);
      await expect(fetch(`http://${address}/api/health`)).rejects.toThrow();
    } finally {
      await local.close();
      await daemon.close();
    }
  });

  test("starts and serves health endpoint", async () => {
    const daemonHandle = await createTestRenDaemon();
    try {
      const response = await fetch(`http://127.0.0.1:${daemonHandle.port}/api/health`, {
        headers: daemonHandle.agentMcpAuthHeader
          ? { Authorization: daemonHandle.agentMcpAuthHeader }
          : undefined,
      });
      expect(response.ok).toBe(true);
      const payload = await response.json();
      expect(payload.status).toBe("ok");
      expect(typeof payload.timestamp).toBe("string");
    } finally {
      await daemonHandle.close();
    }
  });

  test("does not serve files from a /public static directory", async () => {
    const daemonHandle = await createTestRenDaemon();
    try {
      await writeFile(path.join(daemonHandle.workDir, "asset.txt"), "static asset", "utf8");

      const response = await fetch(`http://127.0.0.1:${daemonHandle.port}/public/asset.txt`);

      expect(response.status).toBe(404);
    } finally {
      await daemonHandle.close();
    }
  });

  test("reads and appends plugin items after a restart without loading the agent", async () => {
    const renHomeRoot = await mkdtemp(path.join(os.tmpdir(), "ren-timeline-restart-"));
    const renHome = path.join(renHomeRoot, ".ren-daemon");
    const agentCwd = await mkdtemp(path.join(os.tmpdir(), "ren-timeline-agent-"));
    try {
      const first = await createTestRenDaemon({ renHomeRoot, cleanup: false });
      let agentId: string;
      try {
        const agent = await first.daemon.agentManager.createAgent(
          { provider: "codex", cwd: agentCwd },
          undefined,
          { workspaceId: undefined },
        );
        agentId = agent.id;
        await first.daemon.agentManager.appendTimelineItem(agent.id, {
          type: "assistant_message",
          text: "kept across the restart",
        });
        await first.daemon.agentManager.flush();
      } finally {
        await first.close();
      }
      await access(path.join(renHome, "ren.db"));

      const second = await createTestRenDaemon({ renHomeRoot, cleanup: false });
      try {
        const { agentManager, agentStorage } = second.daemon;
        const source = await loadAgentHistory(agentId, {
          agentManager,
          agentStorage,
          logger: pino({ level: "silent" }),
          purpose: "history",
        });
        expect(source.kind).toBe("stored");
        const report = {
          type: "plugin",
          id: "report-1",
          pluginId: "example",
          kind: "report",
          version: 1,
          data: { status: "completed" },
        } as const;
        const { seq } = await agentManager.appendTimelineItem(agentId, report);
        const page = await agentManager.fetchTimeline(agentId, { direction: "tail" });
        expect(page.rows.map((row) => row.item)).toContainEqual({
          type: "assistant_message",
          text: "kept across the restart",
        });
        expect(page.rows.find((row) => row.seq === seq)?.item).toEqual(report);
        expect(agentManager.getAgent(agentId)).toBeNull();
        await expect(agentManager.appendTimelineItem(randomUUID(), report)).rejects.toThrow(
          "Unknown agent",
        );
        await agentManager.archiveAgent(agentId);
        await expect(agentManager.appendTimelineItem(agentId, report)).rejects.toThrow(
          "Unknown agent",
        );
      } finally {
        await second.close();
      }
    } finally {
      // Windows can hold a closed daemon's directory handles briefly, as in `removeDirs`.
      const retry = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 };
      await Promise.all([rm(renHomeRoot, retry), rm(agentCwd, retry)]);
    }
  });

  test("reload applies live HTTP, MCP, Git, and provider policies", async () => {
    const renHomeRoot = await mkdtemp(path.join(os.tmpdir(), "ren-config-reload-runtime-"));
    const renHome = path.join(renHomeRoot, ".ren-daemon");
    const agentCwd = await mkdtemp(path.join(os.tmpdir(), "ren-config-reload-agent-"));
    await mkdir(renHome, { recursive: true });
    const configPath = path.join(renHome, "config.json");
    const initialPersisted = {
      version: 1 as const,
      daemon: {
        listen: "127.0.0.1:0",
        hostnames: ["127.0.0.1", "before.example.test"],
        cors: { allowedOrigins: ["https://before.example.test"] },
        trustedProxies: [],
        mcp: { enabled: true },
        git: { maxProcessesPerSecond: 64, maxProcessConcurrency: 8 },
      },
    };
    await writeFile(configPath, `${JSON.stringify(initialPersisted, null, 2)}\n`, "utf-8");
    const config = loadConfig(renHome, { env: {} });
    config.agentClients = createTestAgentClients();
    config.agentStoragePath = path.join(renHome, "agents");
    config.isDev = true;
    config.speech = {
      dictationEnabled: false,
      local: {
        modelsDir: path.join(renHome, "models"),
        dictationSttModel: "parakeet-tdt-0.6b-v2-int8",
      },
    };
    const daemon = await createRenDaemon(config, pino({ level: "silent" }), {
      builtinPlugins: new BuiltinPluginLoader(undefined, []),
      lazyTerminalWorker: true,
    });
    let client: DaemonClient | null = null;

    try {
      await daemon.start();
      const target = daemon.getListenTarget();
      if (!target || target.type !== "tcp") throw new Error("Expected a TCP listener");
      client = new DaemonClient({
        url: `ws://127.0.0.1:${target.port}/ws`,
        appVersion: "0.4.0",
      });
      await client.connect();

      expect(
        (await httpGetWithHost(target.port, "before.example.test", "/api/health")).status,
      ).toBe(200);
      expect((await httpGetWithHost(target.port, "after.example.test", "/api/health")).status).toBe(
        403,
      );
      const beforeCors = await fetch(`http://127.0.0.1:${target.port}/api/health`, {
        headers: { Origin: "https://before.example.test" },
      });
      expect(beforeCors.headers.get("access-control-allow-origin")).toBe(
        "https://before.example.test",
      );
      const localRequest = ownerRequest(daemon.getOwnerEndpoint()!);
      const beforeMcp = await fetch(`http://127.0.0.1:${target.port}/_internal/mcp/agents`, {
        method: "POST",
        ...localRequest,
      });
      // Any answer from the agent MCP handler proves the route is live; the handler
      // rejects a body-less POST as an unsupported media type.
      expect(beforeMcp.status).toBe(415);

      const reloadedPersisted = {
        ...initialPersisted,
        daemon: {
          ...initialPersisted.daemon,
          hostnames: ["127.0.0.1", "after.example.test"],
          cors: { allowedOrigins: ["https://after.example.test"] },
          trustedProxies: true as const,
          mcp: { enabled: false },
          git: { maxProcessesPerSecond: 5, maxProcessConcurrency: 1 },
        },
        agents: {
          catalogRefreshTimeoutMs: 5_000,
          providers: { codex: { enabled: false } },
        },
      };
      await writeFile(configPath, `${JSON.stringify(reloadedPersisted, null, 2)}\n`, "utf-8");

      const result = await client.reloadDaemonConfig("runtime-policies");

      expect(result).toEqual({
        requestId: "runtime-policies",
        appliedPaths: [
          "agents.catalogRefreshTimeoutMs",
          "agents.providers",
          "daemon.cors.allowedOrigins",
          "daemon.git.maxProcessConcurrency",
          "daemon.git.maxProcessesPerSecond",
          "daemon.hostnames",
          "daemon.mcp.enabled",
          "daemon.trustedProxies",
        ],
        restartRequiredPaths: [],
        overrideControlledPaths: [],
      });
      expect(
        (await httpGetWithHost(target.port, "before.example.test", "/api/health")).status,
      ).toBe(403);
      expect((await httpGetWithHost(target.port, "after.example.test", "/api/health")).status).toBe(
        200,
      );
      const afterCors = await fetch(`http://127.0.0.1:${target.port}/api/health`, {
        headers: { Origin: "https://after.example.test" },
      });
      expect(afterCors.headers.get("access-control-allow-origin")).toBe(
        "https://after.example.test",
      );
      const beforeCorsAfterReload = await fetch(`http://127.0.0.1:${target.port}/api/health`, {
        headers: { Origin: "https://before.example.test" },
      });
      expect(beforeCorsAfterReload.headers.get("access-control-allow-origin")).toBeNull();
      await expect(
        probeWebSocketConnection(`ws://127.0.0.1:${target.port}/ws`, {
          host: "after.example.test",
          origin: "https://after.example.test",
        }),
      ).resolves.toEqual({ status: "connected" });
      await expect(
        probeWebSocketConnection(`ws://127.0.0.1:${target.port}/ws`, {
          host: "after.example.test",
          origin: "https://before.example.test",
        }),
      ).resolves.toEqual({ status: "rejected", statusCode: 403 });
      expect(
        (
          await fetch(`http://127.0.0.1:${target.port}/_internal/mcp/agents`, {
            method: "POST",
            ...localRequest,
          })
        ).status,
      ).toBe(404);
      expect(getGitProcessPolicy()).toMatchObject({
        maxProcessConcurrency: 1,
        maxProcessesPerSecond: 5,
      });
      await expect(
        daemon.agentManager.createAgent({ provider: "codex", cwd: agentCwd }, undefined, {
          workspaceId: undefined,
        }),
      ).rejects.toThrow(/disabled/i);
    } finally {
      configureGitProcessPolicy(DEFAULT_GIT_PROCESS_POLICY);
      await client?.close().catch(() => undefined);
      await daemon.stop().catch(() => undefined);
      await Promise.all([
        rm(renHomeRoot, { recursive: true, force: true }),
        rm(agentCwd, { recursive: true, force: true }),
      ]);
    }
  });

  function httpGetWithHost(
    port: number,
    host: string,
    requestPath: string,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return new Promise((resolve, reject) => {
      const req = http.get(
        { hostname: "127.0.0.1", port, path: requestPath, headers: { host, ...headers } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            resolve(
              new Response(Buffer.concat(chunks), {
                status: res.statusCode ?? 0,
                headers: res.headers as HeadersInit,
              }),
            );
          });
        },
      );
      req.on("error", reject);
    });
  }

  // SQLite removes ren.db's WAL file when the last connection closes cleanly.
  test("closes ren.db when the daemon fails to start", async () => {
    const renHomeRoot = await mkdtemp(path.join(os.tmpdir(), "ren-failed-start-"));
    const renHome = path.join(renHomeRoot, ".ren-daemon");
    const configPath = path.join(renHome, "config.json");
    await mkdir(path.join(configPath, "blocked"), { recursive: true });
    const config: RenDaemonConfig = {
      listen: "127.0.0.1:0",
      renHome,
      corsAllowedOrigins: [],
      hostnames: true,
      mcpEnabled: false,
      mcpDebug: false,
      agentClients: createTestAgentClients(),
      agentStoragePath: path.join(renHome, "agents"),
      speech: undefined,
    };
    try {
      await expect(
        createRenDaemon(config, pino({ level: "silent" }), {
          builtinPlugins: new BuiltinPluginLoader(undefined, []),
          lazyTerminalWorker: true,
        }),
      ).rejects.toThrow();
      await access(path.join(renHome, "ren.db"));
      await expect(access(path.join(renHome, "ren.db-wal"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await chmod(configPath, 0o700).catch(() => undefined);
      await rm(renHomeRoot, { recursive: true, force: true });
    }
  });

  test("removes the owner socket on shutdown", async () => {
    const daemon = await createTestRenDaemon();
    const endpoint = daemon.ownerEndpoint!;
    await daemon.daemon.stop();
    if (process.platform !== "win32") {
      await expect(access(endpoint)).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
    await daemon.close();
  });

  test("daemon websocket upgrades cleanly on /ws", async () => {
    const daemonHandle = await createTestRenDaemon();
    const ws = new WebSocket(`ws://127.0.0.1:${daemonHandle.port}/ws`);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      expect(ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      ws.close();
      await daemonHandle.close();
    }
  });

  test("rejects cross-origin .localhost subdomain and sibling 127.x.y.z origins on /ws and HTTP CORS", async () => {
    const daemonHandle = await createTestRenDaemon();
    const { port } = daemonHandle;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;
    try {
      for (const host of [`localhost:${port}`, `127.0.0.1:${port}`]) {
        for (const badOrigin of [`http://evil.localhost:${port}`, `http://127.0.0.2:${port}`]) {
          await expect(
            probeWebSocketConnection(wsUrl, { host, origin: badOrigin }),
          ).resolves.toEqual({ status: "rejected", statusCode: 403 });

          const corsRes = await httpGetWithHost(port, host, "/api/health", { Origin: badOrigin });
          expect(corsRes.status).toBe(200);
          expect(corsRes.headers.get("access-control-allow-origin")).toBeNull();
        }
      }

      // Canonical loopback aliases and exact same-origin requests remain allowed.
      const allowedCases = [
        { host: `localhost:${port}`, origin: `http://127.0.0.1:${port}` },
        { host: `127.0.0.1:${port}`, origin: `http://localhost:${port}` },
        { host: `localhost:${port}`, origin: `http://[::1]:${port}` },
        { host: `evil.localhost:${port}`, origin: `http://evil.localhost:${port}` },
        { host: `127.0.0.2:${port}`, origin: `http://127.0.0.2:${port}` },
      ];
      for (const { host, origin } of allowedCases) {
        await expect(probeWebSocketConnection(wsUrl, { host, origin })).resolves.toEqual({
          status: "connected",
        });

        const corsRes = await httpGetWithHost(port, host, "/api/health", { Origin: origin });
        expect(corsRes.status).toBe(200);
        expect(corsRes.headers.get("access-control-allow-origin")).toBe(origin);
      }
    } finally {
      await daemonHandle.close();
    }
  });

  test("stops new connections and agent registrations before closing agents", async () => {
    const shutdown = await beginDaemonShutdownWithAgentClosing();
    try {
      await expect(
        Promise.all([shutdown.probeReconnect(), shutdown.tryCreateAgent()]),
      ).resolves.toEqual([{ status: "rejected", statusCode: 503 }, "rejected"]);
    } finally {
      await shutdown.finish();
    }
  });

  test("does not start plugins when main listen fails", async () => {
    const mainPort = await findFreePort();
    const occupiedMain = http.createServer((_req, res) => {
      res.end("occupied-main");
    });
    await new Promise<void>((resolve) => occupiedMain.listen(mainPort, "127.0.0.1", resolve));

    const renHomeRoot = await mkdtemp(path.join(os.tmpdir(), "ren-main-rollback-"));
    const renHome = path.join(renHomeRoot, ".ren-daemon");
    const pluginDirectory = path.join(renHomeRoot, "plugin");
    const pluginPidPath = path.join(pluginDirectory, "plugin.pid");
    await mkdir(renHome, { recursive: true });
    if (!isPlatform("win32")) {
      await mkdir(pluginDirectory);
      await writeFile(
        path.join(pluginDirectory, "ren-plugin.json"),
        JSON.stringify({
          id: "startup-rollback",
          requirements: { ren: `>=${resolveDaemonVersion(import.meta.url)}` },
        }),
      );
      await writeFile(
        path.join(pluginDirectory, "index.server.ts"),
        `import { writeFileSync } from "node:fs";
export default function contribute(plugin: unknown) {
  void plugin;
  writeFileSync(${JSON.stringify(pluginPidPath)}, String(process.pid));
}`,
      );
    }
    const config: RenDaemonConfig = {
      listen: `127.0.0.1:${mainPort}`,
      renHome,
      corsAllowedOrigins: [],
      hostnames: true,
      mcpEnabled: false,
      mcpDebug: false,
      agentClients: createTestAgentClients(),
      agentStoragePath: path.join(renHome, "agents"),
      speech: undefined,
      pluginsEnabled: !isPlatform("win32"),
      plugins: isPlatform("win32")
        ? {}
        : { "startup-rollback": { source: "directory", path: pluginDirectory } },
    };
    const daemon = await createRenDaemon(config, pino({ level: "silent" }), {
      builtinPlugins: new BuiltinPluginLoader(undefined, []),
      lazyTerminalWorker: true,
    });

    try {
      await expect(daemon.start()).rejects.toThrow();
      if (!isPlatform("win32")) {
        await expect(readFile(pluginPidPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      }
    } finally {
      await daemon.stop().catch(() => undefined);
      await new Promise<void>((resolve) => occupiedMain.close(() => resolve()));
      await rm(renHomeRoot, { recursive: true, force: true });
    }
  });

  test("redacts Agent MCP debug request credentials and bodies", async () => {
    const logLines: string[] = [];
    const logger = pino(
      { level: "debug" },
      {
        write: (line: string) => {
          logLines.push(line);
        },
      },
    );
    const daemonHandle = await createTestRenDaemon({
      logger,
      mcpDebug: true,
      auth: { password: await hash("test-owner-password", 4) },
    });

    try {
      const response = await fetch(`http://127.0.0.1:${daemonHandle.port}/_internal/mcp/agents`, {
        method: "POST",
        headers: {
          Authorization: "Bearer test-owner-password",
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            apiKey: "secret-body-token",
          },
        }),
      });

      await response.text();
      const logs = logLines.join("\n");
      expect(logs).toContain("Agent MCP request");
      expect(logs).toContain("[redacted]");
      expect(logs).toContain('"method":"tools/call"');
      expect(logs).toContain('"hasParams":true');
      expect(logs).not.toContain("secret-body-token");
      expect(logs).not.toContain("test-owner-password");
      expect(logs).not.toContain("apiKey");
    } finally {
      await daemonHandle.close();
    }
  });

  test("does not block daemon start on local speech model downloads", async () => {
    const originalFetch = globalThis.fetch;
    let releaseFetch: ((value: Response) => void) | null = null;
    const fetchGate = new Promise<Response>((resolve) => {
      releaseFetch = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => fetchGate),
    );

    const daemonHandle = await createTestRenDaemon({
      speech: {
        dictationEnabled: true,
        local: {
          modelsDir: path.join(os.tmpdir(), `ren-missing-models-${Date.now()}`),
          dictationSttModel: "parakeet-tdt-0.6b-v2-int8",
        },
      },
    });

    try {
      const response = await originalFetch(`http://127.0.0.1:${daemonHandle.port}/api/health`);
      expect(response.ok).toBe(true);
    } finally {
      releaseFetch?.(
        new Response(null, {
          status: 500,
          statusText: "test cleanup",
        }),
      );
      vi.unstubAllGlobals();
      globalThis.fetch = originalFetch;
      await daemonHandle.close();
    }
  });

  test("parses whitespace-padded numeric port strings", () => {
    expect(parseListenString(" 6767 ")).toEqual({
      type: "tcp",
      host: "127.0.0.1",
      port: 6767,
    });
  });

  test("parses IPv6 listen targets correctly", () => {
    expect(parseListenString("[::1]:6767")).toEqual({
      type: "tcp",
      host: "::1",
      port: 6767,
    });
    expect(parseListenString("[::]:6767")).toEqual({
      type: "tcp",
      host: "::",
      port: 6767,
    });
  });

  test("rejects Windows absolute paths that are not named pipes", () => {
    // A Windows drive path like C:\daemon must NOT be silently parsed as TCP
    // (split(":") would yield host="C" and port="\\daemon" which is nonsensical).
    expect(() => parseListenString(String.raw`C:\daemon`)).toThrow();
    expect(() => parseListenString(String.raw`D:\Users\foo\.ren-daemon\daemon.sock`)).toThrow();
    // Single-letter "host" with no valid port is not a valid listen string
    expect(() => parseListenString(String.raw`C:\some\path`)).toThrow();
  });

  test("parses Windows named pipes as managed IPC listen targets", () => {
    expect(parseListenString(String.raw`\\.\pipe\ren-managed-test`)).toEqual({
      type: "pipe",
      path: String.raw`\\.\pipe\ren-managed-test`,
    });
    expect(parseListenString(`pipe://${String.raw`\\.\pipe\ren-managed-test`}`)).toEqual({
      type: "pipe",
      path: String.raw`\\.\pipe\ren-managed-test`,
    });
  });

  test.skipIf(isPlatform("win32"))(
    "keeps network listeners closed when a socket daemon reloads a staged TCP main address",
    async () => {
      const renHome = await mkdtemp(path.join(os.tmpdir(), "ren-socket-listen-"));
      const socketPath = path.join(renHome, "daemon.sock");
      const configPath = path.join(renHome, "config.json");
      const persist = (listen: string) =>
        writeFile(
          configPath,
          JSON.stringify({ version: 1, daemon: { listen } }),
        );
      await persist(socketPath);
      const config = loadConfig(renHome, { env: {} });
      config.agentClients = createTestAgentClients();
      const daemon = await createRenDaemon(config, pino({ level: "silent" }), {
        builtinPlugins: new BuiltinPluginLoader(undefined, []),
        lazyTerminalWorker: true,
      });
      const client = new DaemonClient({ url: `ws+unix://${socketPath}:/ws` });
      try {
        await daemon.start();
        await client.connect();
        const extra = `127.0.0.1:${await findFreePort()}`;
        await persist(`127.0.0.1:6767,${extra}`);
        expect(await client.reloadDaemonConfig()).toMatchObject({
          appliedPaths: [],
          restartRequiredPaths: ["daemon.listen"],
        });
        expect(await client.getDaemonStatus({ includeProviders: false })).toMatchObject({
          listen: socketPath,
          extraListeners: [],
        });
        await expect(fetch(`http://${extra}/api/health`)).rejects.toThrow();
      } finally {
        await client.close();
        await daemon.stop();
        await rm(renHome, { recursive: true, force: true });
      }
    },
  );
});

function holdAgentClose(): HeldAgentClose {
  let armed = false;
  let markStarted = () => {};
  let finish = () => {};
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return {
    started,
    arm() {
      armed = true;
    },
    async closeSession() {
      if (!armed) {
        return;
      }
      markStarted();
      await finished;
    },
    finish: () => finish(),
  };
}

async function beginDaemonShutdownWithAgentClosing(): Promise<BlockedDaemonShutdown> {
  const heldAgentClose = holdAgentClose();
  const daemonHandle = await createTestRenDaemon({
    cleanup: false,
    agentClients: createTestAgentClients({ closeSession: heldAgentClose.closeSession }),
  });
  const agentCwd = await mkdtemp(path.join(os.tmpdir(), "ren-shutdown-agent-"));
  await daemonHandle.daemon.agentManager.createAgent(
    {
      provider: "codex",
      cwd: agentCwd,
    },
    undefined,
    { workspaceId: undefined },
  );

  heldAgentClose.arm();
  const stopPromise = daemonHandle.daemon.stop();
  await heldAgentClose.started;

  return {
    probeReconnect: () => probeWebSocketConnection(`ws://127.0.0.1:${daemonHandle.port}/ws`),
    async tryCreateAgent() {
      try {
        await daemonHandle.daemon.agentManager.createAgent(
          {
            provider: "codex",
            cwd: agentCwd,
          },
          undefined,
          { workspaceId: undefined },
        );
        return "created";
      } catch (error) {
        if (error instanceof AgentManagerShuttingDownError) {
          return "rejected";
        }
        throw error;
      }
    },
    async finish() {
      heldAgentClose.finish();
      await stopPromise;
      await daemonHandle.daemon.agentManager.flush().catch(() => undefined);
      await Promise.all([
        rm(path.dirname(daemonHandle.renHome), { recursive: true, force: true }),
        rm(daemonHandle.workDir, { recursive: true, force: true }),
        rm(agentCwd, { recursive: true, force: true }),
      ]);
    },
  };
}

function probeWebSocketConnection(
  url: string,
  headers?: { host?: string; origin?: string },
): Promise<WebSocketProbeResult> {
  const ws = new WebSocket(url, {
    headers: {
      ...(headers?.host ? { Host: headers.host } : {}),
      ...(headers?.origin ? { Origin: headers.origin } : {}),
    },
  });
  return new Promise((resolve) => {
    ws.once("open", () => {
      ws.close();
      resolve({ status: "connected" });
    });
    ws.once("error", () => resolve({ status: "rejected", statusCode: null }));
    ws.once("unexpected-response", (_request, response) => {
      response.resume();
      resolve({ status: "rejected", statusCode: response.statusCode ?? null });
    });
  });
}

test("disabled recovery closes stale active records without resuming sessions", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ren-stale-status-"));
  const logger = pino({ level: "silent" });
  const renHome = path.join(root, ".ren-daemon");
  const timestamp = "2025-01-01T00:00:00.000Z";
  const registryDir = path.join(root, ".ren-daemon", "projects");
  await new FileBackedProjectRegistry(path.join(registryDir, "projects.json"), logger).upsert(
    createPersistedProjectRecord({
      projectId: "existing-project",
      rootPath: root,
      kind: "non_git",
      displayName: "Existing",
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
  );
  await writeFile(
    path.join(registryDir, "workspaces.json"),
    JSON.stringify([
      createPersistedWorkspaceRecord({
        workspaceId: "existing-workspace",
        projectId: "existing-project",
        cwd: root,
        kind: "directory",
        displayName: "Existing",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    ]),
  );
  const records: StoredAgentRecord[] = ["running", "initializing", "idle", "error", "closed"].map(
    (status, index) => ({
      id: randomUUID(),
      workspaceId: "existing-workspace",
      provider: "codex",
      cwd: root,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-02T00:00:00.000Z",
      lastActivityAt: "2025-01-02T00:00:00.000Z",
      lastStatus: status as StoredAgentRecord["lastStatus"],
      title: `Keep ${status}`,
      labels: { "ren.parent-agent-id": "parent", custom: "keep" },
      metadata: {},
      persistence: { provider: "codex", sessionId: `session-${index}` },
      config: { modeId: "full-access" },
      requiresAttention: true,
      attentionReason: "permission",
      attentionTimestamp: "2025-01-02T00:00:00.000Z",
      archivedAt: index === 1 ? "2025-01-03T00:00:00.000Z" : null,
    }),
  );
  await withHomeAgentStorage(renHome, async (storage) => {
    for (const record of records) await storage.upsert(record);
  });
  let sessionsCreated = 0;
  let sessionsResumed = 0;
  const handle = await createTestRenDaemon({
    renHomeRoot: root,
    agentClients: createTestAgentClients({
      beforeResumeSession: async () => {
        sessionsResumed++;
      },
      beforeCreateSession: async () => {
        sessionsCreated++;
      },
    }),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${handle.port}/ws` });
  try {
    const expected = records.map((record) =>
      record.lastStatus === "running" || record.lastStatus === "initializing"
        ? { ...record, lastStatus: "closed" as const }
        : record,
    );
    const sortedExpected = expected.sort((a, b) => a.id.localeCompare(b.id));
    expect(await handle.daemon.agentStorage.countAll()).toBe(sortedExpected.length);
    expect(
      Array.from(
        (await handle.daemon.agentStorage.getMany(records.map((record) => record.id))).values(),
      ).sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual(sortedExpected);
    // A fresh reader proves the repaired states were written, rather than projected only in memory.
    expect(
      (await readAllHomeAgentRecords(renHome)).sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual(sortedExpected);
    expect(handle.daemon.agentManager.listAgents()).toEqual([]);
    expect(sessionsCreated).toBe(0);
    expect(sessionsResumed).toBe(0);
    await client.connect();
    const snapshot = await client.fetchAgents({ filter: { includeArchived: true } });
    expect(
      Object.fromEntries(snapshot.entries.map((entry) => [entry.agent.id, entry.agent.status])),
    ).toEqual(Object.fromEntries(expected.map((record) => [record.id, record.lastStatus])));
    const closedId = records.find((record) => record.lastStatus === "closed")!.id;
    const beforeStop = structuredClone(await handle.daemon.agentStorage.get(closedId));
    await expect(client.cancelAgent(closedId)).resolves.toBeUndefined();
    await expect(client.cancelAgent(closedId)).resolves.toBeUndefined();
    expect(await handle.daemon.agentStorage.get(closedId)).toEqual(beforeStop);
    expect(handle.daemon.agentManager.listAgents()).toEqual([]);
    expect(sessionsCreated).toBe(0);
    expect(sessionsResumed).toBe(0);
    await expect(client.cancelAgent("missing-agent")).rejects.toThrow("not found");
    const opened = await ensureAgentLoaded(records[0]!.id, {
      agentManager: handle.daemon.agentManager,
      agentStorage: handle.daemon.agentStorage,
      logger,
    });
    expect(opened.id).toBe(records[0]!.id);
    expect(opened.persistence?.sessionId).toBe("session-0");
    expect(sessionsResumed).toBe(1);
    expect(opened.lifecycle).toBe("idle");
    await handle.daemon.agentManager.runAgent(opened.id, "hello");
    expect(handle.daemon.agentManager.getAgent(opened.id)?.lifecycle).toBe("idle");
  } finally {
    await client.close();
    await handle.close();
  }
}, 30_000);

test.each(["reject", "stall"] as const)(
  "shutdown closes Claude and its process despite a %s peer and stalled SDK handshake",
  async (failure) => {
    let child: ChildProcess | undefined;
    let ready!: () => void;
    const processReady = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let finishStream!: () => void;
    const streamFinished = new Promise<void>((resolve) => {
      finishStream = resolve;
    });
    const never = new Promise<never>(() => {});
    const claude = new ClaudeAgentClient({
      logger: pino({ level: "silent" }),
      resolveBinary: async () => process.execPath,
      queryFactory: ({ options }) => {
        child = options.spawnClaudeCodeProcess!({
          command: process.execPath,
          args: [
            "-e",
            "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)",
          ],
          cwd: process.cwd(),
          env: process.env,
          signal: new AbortController().signal,
        }) as ChildProcess;
        child.stdout!.once("data", ready);
        let initialized = false;
        // An injected SDK adapter leaves an active turn and both close requests unanswered.
        return {
          async next() {
            if (!initialized) {
              initialized = true;
              return {
                done: false,
                value: {
                  type: "system",
                  subtype: "init",
                  session_id: "shutdown-session",
                  permissionMode: "default",
                },
              };
            }
            await streamFinished;
            return { done: true, value: undefined };
          },
          interrupt: () => never,
          return: () => never,
          close() {},
          async supportedModels() {
            return [];
          },
          async supportedCommands() {
            return [];
          },
          async setPermissionMode() {},
          async setModel() {},
          async applyFlagSettings() {},
          [Symbol.asyncIterator]() {
            return this;
          },
        } as Query;
      },
    });
    let armed = false;
    let peerRunning!: () => void;
    const peerReady = new Promise<void>((resolve) => {
      peerRunning = resolve;
    });
    const peers = createTestAgentClients({
      beforeTurnComplete: async () => {
        peerRunning();
        await streamFinished;
      },
      closeSession: async () => {
        if (!armed) return;
        if (failure === "reject") throw new Error("peer close rejected");
        await never;
      },
    });
    const handle = await createTestRenDaemon({ agentClients: { claude, codex: peers.codex } });
    let run: Promise<unknown> | undefined;
    let peerRun: Promise<unknown> | undefined;
    try {
      const agent = await handle.daemon.agentManager.createAgent(
        { provider: "claude", cwd: handle.renHome },
        undefined,
        { workspaceId: undefined },
      );
      run = handle.daemon.agentManager.runAgent(agent.id, "keep working").catch(() => undefined);
      await processReady;
      expect(handle.daemon.agentManager.getAgent(agent.id)?.lifecycle).toBe("running");
      const peer = await handle.daemon.agentManager.createAgent(
        { provider: "codex", cwd: handle.renHome, modeId: "full-access" },
        undefined,
        { workspaceId: undefined },
      );
      peerRun = handle.daemon.agentManager.runAgent(peer.id, "keep working").catch(() => undefined);
      await peerReady;
      armed = true;
      await handle.daemon.stop();
      // Windows taskkill is forceful on the first signal; POSIX escalates after SIGTERM.
      expect(child!.exitCode !== null || child!.signalCode !== null).toBe(true);
      expect((await handle.daemon.agentStorage.get(agent.id))?.lastStatus).toBe("closed");
      expect(handle.daemon.agentManager.getAgent(agent.id)).toBeNull();
      expect((await handle.daemon.agentStorage.get(peer.id))?.lastStatus).toBe("running");
    } finally {
      finishStream();
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
      }
      await handle.close();
      await Promise.all([run, peerRun]);
    }
  },
  30_000,
);

test("shutdown finishes promptly when a persisted ACP plugin reopen is still streaming history replay", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ren-shutdown-acp-replay-"));
  const pluginDirectory = path.join(root, "plugin");
  const agentScriptPath = path.join(root, "streaming-acp-agent.mjs");
  const replayStartedPath = path.join(root, "replay-started.pid");
  const workspace = path.join(root, "workspace");
  await mkdir(pluginDirectory, { recursive: true });
  await mkdir(workspace, { recursive: true });
  const pluginId = "streaming-replay-plugin";
  const providerId = "streaming-replay-acp";

  await writeFile(
    agentScriptPath,
    `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
let stream;
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ id: msg.id, result: { sessionId: "new-session", configOptions: [] } });
  } else if (msg.method === "session/load") {
    const sid = msg.params.sessionId;
    send({ id: msg.id, result: { configOptions: [] } });
    writeFileSync(${JSON.stringify(replayStartedPath)}, String(process.pid));
    let count = 0;
    stream = setInterval(() => {
      count += 1;
      send({
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "chunk-" + count,
            content: { type: "text", text: "replayed message " + count },
          },
        },
      });
    }, 20);
  } else if (msg.method === "session/close") {
    clearInterval(stream);
    send({ id: msg.id, result: {} });
  }
});
process.on("SIGTERM", () => {
  clearInterval(stream);
  process.exit(0);
});
`,
  );
  await writeFile(
    path.join(pluginDirectory, "ren-plugin.json"),
    JSON.stringify({
      id: pluginId,
      requirements: { ren: `>=${resolveDaemonVersion(import.meta.url)}` },
    }),
  );
  await writeFile(
    path.join(pluginDirectory, "index.server.ts"),
    `import { runAcpProvider } from "@ren/plugin/server/acp";
import type { ProviderRegistration } from "@ren/plugin/server/provider";

const provider: ProviderRegistration = runAcpProvider({
  id: ${JSON.stringify(providerId)},
  label: "Streaming replay ACP",
  command: [${JSON.stringify(process.execPath)}, ${JSON.stringify(agentScriptPath)}],
  // Replay must still be streaming when the daemon stops. The agent sends a chunk every 20 ms, so
  // only a runner stall longer than this period can end replay first and let the reopen finish.
  acpOptions: { loadReplayQuietPeriodMs: 1_000 },
});

export default function contribute(server: { registerProvider(p: ProviderRegistration): void }) {
  server.registerProvider(provider);
  return () => undefined;
}
`,
  );

  const renHomeRoot = path.join(root, "home");
  const renHome = path.join(renHomeRoot, ".ren-daemon");
  const agentId = randomUUID();
  const persistence = { version: 1, data: { sessionId: "persisted-acp-session" } };
  await withHomeAgentStorage(renHome, (storage) =>
    storage.upsert({
      id: agentId,
      workspaceId: "workspace-1",
      provider: providerId,
      cwd: workspace,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-02T00:00:00.000Z",
      lastActivityAt: "2025-01-02T00:00:00.000Z",
      lastStatus: "closed",
      title: "Streaming replay agent",
      labels: {},
      metadata: {},
      persistence: {
        provider: providerId,
        sessionId: `plugin:${JSON.stringify(persistence)}`,
        metadata: { pluginProviderPersistence: persistence },
      },
      config: {},
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
      archivedAt: null,
    }),
  );

  const handle = await createTestRenDaemon({
    renHomeRoot,
    workDir: path.join(root, "static"),
    pluginsEnabled: true,
    plugins: {
      [pluginId]: { source: "directory", path: pluginDirectory, enabled: true },
    },
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${handle.port}/ws` });
  let stopped = false;
  let childPid: number | null = null;
  try {
    await client.connect();
    const timelineRequest = client
      .fetchAgentTimeline(agentId, { direction: "tail", limit: 20 })
      .catch(() => "rejected");

    await expect
      .poll(
        async () => {
          try {
            const raw = (await readFile(replayStartedPath, "utf8")).trim();
            const pid = Number(raw);
            if (Number.isInteger(pid) && pid > 0) {
              childPid = pid;
              return pid;
            }
            return null;
          } catch {
            return null;
          }
        },
        { timeout: 10_000 },
      )
      .not.toBeNull();

    const outcome = await Promise.race([
      handle.daemon.stop().then(() => {
        stopped = true;
        return "stopped";
      }),
      new Promise<string>((resolve) => setTimeout(() => resolve("timed_out"), 12_000)),
    ]);
    expect(outcome).toBe("stopped");
    await expect(timelineRequest).resolves.toBe("rejected");
    // The ACP child process must be terminated when provider shutdown cancels replay.
    await expect
      .poll(
        () => {
          if (!childPid) return false;
          try {
            process.kill(childPid, 0);
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 3_000 },
      )
      .toBe(false);
  } finally {
    await client.close().catch(() => undefined);
    if (!stopped && childPid) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {
        // already exited
      }
    }
    if (!stopped) await handle.daemon.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
