import { DaemonClient, DaemonConnectionError } from "@ren/client/internal/daemon-client";
import { execFileSync } from "node:child_process";
import { truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createTempDir } from "../../../test-utils/temp-dir.js";
import { MAX_UPLOADED_IMAGE_BYTES } from "../../file-upload/index.js";
import { RenToolInputError } from "../tools/types.js";

import {
  createHostObservationResolver,
  createHostResolver,
  createToolHosts,
  HostObservationError,
  HostOperationRejectedError,
  type HostOperations,
} from "./index.js";

type Handler = ((event?: unknown) => void) | null;

/** A connected host from before background agents: background workspaces, no background agents. */
class OlderHostSocket {
  readyState = 1;
  readonly requests: Array<Record<string, unknown>> = [];
  onopen: Handler = null;
  onmessage: Handler = null;
  onclose: Handler = null;
  onerror: Handler = null;
  private readonly createSent = Promise.withResolvers<Record<string, unknown>>();
  private readonly workspaceCreateSent = Promise.withResolvers<Record<string, unknown>>();

  constructor() {
    queueMicrotask(() => this.onopen?.());
  }

  createRequest(): Promise<Record<string, unknown>> {
    return this.createSent.promise;
  }

  workspaceCreateRequest(): Promise<Record<string, unknown>> {
    return this.workspaceCreateSent.promise;
  }

  send(data: string): void {
    const frame = JSON.parse(data);
    if (frame.type === "hello") {
      this.reply({
        type: "status",
        payload: {
          status: "server_info",
          serverId: "srv_older",
          hostname: null,
          version: null,
          features: {
            providerUsageList: true,
            providersSnapshotCwd: true,
            ownedSubscriptions: true,
            backgroundWorkspaces: true,
          },
        },
      });
      return;
    }
    if (frame.type !== "session") return;
    const message = frame.message;
    this.requests.push(message);
    if (message.type === "fetch_workspaces_request") {
      this.reply({
        type: "fetch_workspaces_response",
        payload: {
          requestId: message.requestId,
          entries: [workspace],
          pageInfo: emptyPage,
        },
      });
    }
    if (message.type === "agent.create.request") this.createSent.resolve(message);
    if (message.type === "workspace.create.request") this.workspaceCreateSent.resolve(message);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: "closed" });
  }

  private reply(message: object): void {
    this.onmessage?.({ data: JSON.stringify({ type: "session", message }) });
  }
}

const emptyPage = { nextCursor: null, prevCursor: null, hasMore: false };

const workspace = {
  id: "workspace_older",
  projectId: "project_older",
  projectDisplayName: "Older",
  projectRootPath: "/repo/older",
  workspaceDirectory: "/repo/older",
  projectKind: "git",
  workspaceKind: "directory",
  name: "older",
  archivingAt: null,
  status: "done",
  statusEnteredAt: null,
  activityAt: "2026-05-16T00:00:00.000Z",
  gitRuntime: null,
};

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function olderHost() {
  const socket = new OlderHostSocket();
  const client = new DaemonClient({
    url: "ws://older.test",
    clientId: "older-host-test",
    webSocketFactory: () => socket,
    reconnect: { enabled: false },
  });
  clients.push(client);
  await client.connect();
  return { client, socket };
}

function makeCompatAgentRecord(
  overrides: Partial<{
    id: string;
    cwd: string;
    workspaceId: string;
    title: string;
  }> = {},
) {
  return {
    id: overrides.id ?? "ag_compat_1",
    provider: "claude",
    cwd: overrides.cwd ?? "/repo/older",
    workspaceId: overrides.workspaceId ?? "workspace_older",
    model: "claude-sonnet-4-6",
    thinkingOptionId: null,
    effectiveThinkingOptionId: null,
    createdAt: "2026-05-01T00:00:00.000Z",
    updatedAt: "2026-05-01T00:00:00.000Z",
    lastUserMessageAt: null,
    status: "idle",
    activeTurn: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsSessionListing: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
      supportsNewProviderCapability: false,
    },
    currentModeId: "default",
    availableModes: [],
    controls: [],
    pendingPermissions: [],
    persistence: null,
    title: overrides.title ?? "Compat Agent",
    archivedAt: null,
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    background: false,
  };
}

function serverInfo(serverId: string, features: Record<string, boolean>) {
  return {
    type: "status",
    payload: { status: "server_info", serverId, hostname: null, version: null, features },
  };
}
function agentsResponse(requestId: unknown, entries: unknown[], subscriptionId?: string) {
  return {
    type: "fetch_agents_response",
    payload: { requestId, entries, pageInfo: emptyPage, subscriptionId },
  };
}
async function connectCompatDiscoveryHost(options: {
  serverId?: string;
  features?: Record<string, boolean>;
  workspaces?: Array<Record<string, unknown>>;
  agents?: Array<ReturnType<typeof makeCompatAgentRecord>>;
}) {
  const socket = new OlderHostSocket();
  const baseSend = socket.send.bind(socket);
  const serverId = options.serverId ?? "srv_older";
  const features = options.features ?? {
    providerUsageList: true,
    providersSnapshotCwd: true,
    ownedSubscriptions: true,
    backgroundWorkspaces: true,
  };
  socket.send = (data: string) => {
    const frame = JSON.parse(data);
    if (frame.type === "hello") {
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: serverInfo(serverId, features),
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "fetch_workspaces_request") {
      socket.requests.push(frame.message);
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "fetch_workspaces_response",
            payload: {
              requestId: frame.message.requestId,
              entries: options.workspaces ?? [workspace],
              pageInfo: emptyPage,
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "fetch_agent_request") {
      const { requestId, agentId } = frame.message;
      const agent = options.agents?.find((entry) => entry.id === agentId) ?? null;
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: { type: "fetch_agent_response", payload: { requestId, agent, project: null, error: null } },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "fetch_agents_request") {
      socket.requests.push(frame.message);
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: agentsResponse(
            frame.message.requestId,
            (options.agents ?? []).map((agent) => ({
              agent,
              project: {
                projectKey: "proj_compat",
                projectName: "Compat",
                workspaceName: "compat-ws",
                checkout: {
                  cwd: agent.cwd,
                  isGit: false,
                  currentBranch: null,
                  remoteUrl: null,
                  worktreeRoot: null,
                  isRenOwnedWorktree: false,
                  mainRepoRoot: null,
                },
              },
            })),
          ),
        }),
      });
      return;
    }
    baseSend(data);
  };
  const client = new DaemonClient({
    url: `ws://${serverId}.test`,
    clientId: `${serverId}-client`,
    webSocketFactory: () => socket,
    reconnect: { enabled: false },
  });
  clients.push(client);
  await client.connect();
  return { client, socket };
}

interface Caller {
  background: boolean;
  provider: string;
  currentModeId: string | null;
}

function resolverFor(client: DaemonClient, caller: Caller | null, renHome?: string) {
  return createHostResolver({
    serverId: "origin",
    callerAgentId: caller ? "caller" : undefined,
    renHome,
    caller: () => caller,
    callerPolicy: { assertMutableLabels() {} },
    local: {} as HostOperations,
    hosts: () => ({
      directory: async () => ({ self: { serverId: "origin", label: "Origin" }, hosts: [] }),
      use: (_serverId, action) => action(client),
    }),
  });
}

const visibleCodexCaller: Caller = {
  background: false,
  provider: "codex",
  currentModeId: "full-access",
};

const createArgs = {
  workspaceId: workspace.id,
  provider: "codex/gpt-5.4",
  title: "Helper",
  initialPrompt: "Summarize",
};

test("remote tool inputs fail before any client method is called", async () => {
  const resolver = resolverFor({} as DaemonClient, visibleCodexCaller);
  const cases: [keyof HostOperations, Record<string, unknown>][] = [
    ["sendPrompt", { agentId: "a", prompt: "test", activeTurnBehavior: "bad" }],
    ["sendPrompt", { agentId: "a", prompt: "test", files: [42] }],
    ["archiveAgent", { agentId: 1 }],
    ["cancelAgent", { agentId: " " }],
    ["getStatus", {}],
    ["getActivity", { agentId: "a", afterSeq: -1 }],
    ["listAgents", { statuses: ["missing"] }],
    ["listAgents", { labels: { a: true } }],
    ["listWorkspaces", { limit: 101 }],
    ["inspectWorkspace", { workspaceId: [] }],
    ["createWorkspace", { isolation: "worktree", path: "/repo", prNumber: "3" }],
    ["archiveWorkspace", { workspaceId: "w", force: "true" }],
    ["updateWorkspace", { workspaceId: "w", title: false, metadata: { a: 1 } }],
    ["updateWorkspace", { workspaceId: "w", metadata: { value: BigInt(1) } }],
  ];
  for (const [operation, args] of cases) {
    await expect(
      resolver.use("peer", (host) => host[operation](args, {})),
    ).rejects.toBeInstanceOf(RenToolInputError);
  }
});

test("remote cancellation distinguishes an acknowledgement from prior activity and propagates failure", async () => {
  const agent = { id: "resolved", status: "idle" };
  const client = {
    fetchAgent: async () => ({ agent }),
    cancelAgent: vi.fn(async () => {}),
  };
  const resolver = resolverFor(client as unknown as DaemonClient, visibleCodexCaller);
  const cancel = () => resolver.use("peer", (host) => host.cancelAgent({ agentId: "res" }, {}));
  expect((await cancel()).structuredContent).toEqual({ success: true });
  expect(client.cancelAgent).toHaveBeenCalledWith(agent.id);
  client.cancelAgent.mockRejectedValueOnce(new Error("cancel failed"));
  await expect(cancel()).rejects.toThrow("cancel failed");
});

test("remote tools validate the entire file list and target before uploading or dispatching", async () => {
  const dir = await createTempDir("mcp-files-");
  const spec = join(dir, "spec.md");
  const large = join(dir, "large");
  await writeFile(spec, "spec");
  await writeFile(large, "");
  await truncate(large, MAX_UPLOADED_IMAGE_BYTES + 1);
  const client = {
    findWorkspace: async (id: string) => (id === workspace.id ? workspace : null),
    fetchAgent: async (id: string) => (id === "agent" ? { agent: { id } } : null),
    preflightAgentMessage: vi.fn(),
    uploadFile: vi.fn(),
    createAgent: vi.fn(),
    sendMessage: vi.fn(),
    setAgentMode: vi.fn(),
  };
  const renHome = await createTempDir("mcp-home-");
  const resolver = resolverFor(client as unknown as DaemonClient, visibleCodexCaller, renHome);
  const create = (files: string[], overrides = {}) =>
    resolver.use("peer", (host) => host.createAgent({ ...createArgs, files, ...overrides }, {}));
  const send = (files: string[], agentId = "agent") =>
    resolver.use("peer", (host) =>
      host.sendPrompt({ agentId, prompt: "Read", files, sessionMode: "default" }, {}),
    );
  const secret = join(renHome, "hosts.json");
  await writeFile(secret, "{}");
  const invalid = ["relative.md", join(dir, "missing"), dir, large, secret];
  if (process.platform !== "win32") {
    const fifo = join(dir, "fifo");
    execFileSync("mkfifo", [fifo]);
    invalid.push(fifo);
  }
  for (const path of invalid) {
    await expect(create([spec, path])).rejects.toBeInstanceOf(RenToolInputError);
    await expect(send([spec, path])).rejects.toBeInstanceOf(RenToolInputError);
  }
  await expect(create([spec], { workspaceId: "missing" })).rejects.toThrow("not found");
  await expect(create([spec], { provider: "codex" })).rejects.toThrow("<provider>/<model>");
  await expect(create(Array(17).fill(spec))).rejects.toThrow();
  await expect(send([spec], "missing")).rejects.toBeInstanceOf(HostOperationRejectedError);
  expect(client.uploadFile).not.toHaveBeenCalled();
  client.uploadFile.mockResolvedValueOnce({ file: null, error: "disk full" });
  await expect(send([spec])).rejects.toMatchObject({
    name: "HostOperationRejectedError",
    message: "disk full",
  });
  expect(client.createAgent).not.toHaveBeenCalled();
  expect(client.sendMessage).not.toHaveBeenCalled();
  expect(client.setAgentMode).not.toHaveBeenCalled();
});

test("remote tools reject unsupported host options before uploading files", async () => {
  const spec = join(await createTempDir("mcp-files-"), "spec.md");
  await writeFile(spec, "spec");
  const { client } = await connectCompatDiscoveryHost({
    features: { agentMessageProvenance: true, agentMessageBatching: true },
    agents: [makeCompatAgentRecord()],
  });
  const upload = vi.spyOn(client, "uploadFile").mockRejectedValue(new Error("Unexpected upload"));
  const owner = resolverFor(client, null);
  const sender = resolverFor(client, visibleCodexCaller);
  await expect(
    owner.use("peer", (host) =>
      host.createAgent({ ...createArgs, files: [spec], background: true }, {}),
    ),
  ).rejects.toThrow("Update the host to use background agents");
  const message = { agentId: "ag_compat_1", prompt: "Read", files: [spec] };
  await expect(
    owner.use("peer", (host) => host.sendPrompt({ ...message, activeTurnBehavior: "queue" }, {})),
  ).rejects.toThrow("Update the ren host to queue");
  await expect(
    sender.use("peer", (host) => host.sendPrompt({ ...message, activeTurnBehavior: "steer" }, {})),
  ).rejects.toThrow("Update the ren host to steer");
  expect(upload).not.toHaveBeenCalled();
});

test("a visible caller still creates agents on a host without background agents", async () => {
  const { client, socket } = await olderHost();
  const creating = resolverFor(client, visibleCodexCaller).use("srv_older", (host) =>
    host.createAgent(createArgs, {} as never),
  );
  creating.catch(() => {});

  const request = await socket.createRequest();
  expect(request).toMatchObject({ workspaceId: workspace.id });
  expect(request).not.toHaveProperty("background");
});

test("a background caller's remote child asks the host to update instead of turning visible", async () => {
  const { client, socket } = await olderHost();

  await expect(
    resolverFor(client, { ...visibleCodexCaller, background: true }).use("srv_older", (host) =>
      host.createAgent(createArgs, {} as never),
    ),
  ).rejects.toThrow("Update the host to use background agents.");
  expect(socket.requests.map((request) => request.type)).not.toContain("agent.create.request");
});

async function forwardedMode(caller: Caller | null, args: Record<string, unknown> = createArgs) {
  const { client, socket } = await olderHost();
  const creating = resolverFor(client, caller).use("srv_older", (host) =>
    host.createAgent(args, {} as never),
  );
  creating.catch(() => {});
  const request = (await socket.createRequest()) as { config: { modeId?: string } };
  return request.config.modeId;
}

test("a remote child gets the profile's system prompt and provider options", async () => {
  const { client, socket } = await connectCompatDiscoveryHost({
    features: { ownedSubscriptions: true },
  });
  const creating = resolverFor(client, visibleCodexCaller).use("srv_older", (host) =>
    host.createAgent(
      {
        ...createArgs,
        settings: { systemPrompt: "  Review only.  ", features: { fast_mode: true } },
      },
      {} as never,
    ),
  );
  creating.catch(() => {});

  const request = await socket.createRequest();
  expect(request.config).toMatchObject({
    systemPrompt: "Review only.",
    providerOptions: { fast_mode: true },
  });
  expect(request.config).not.toHaveProperty("featureValues");
});

test("a remote child of the same provider starts in its caller's mode", async () => {
  expect(await forwardedMode(visibleCodexCaller)).toBe("full-access");
});

test("an explicit mode wins over the caller's mode on a remote host", async () => {
  expect(
    await forwardedMode(visibleCodexCaller, { ...createArgs, settings: { modeId: "auto" } }),
  ).toBe("auto");
});

test("a remote child of another provider leaves its mode to the host", async () => {
  expect(await forwardedMode({ ...visibleCodexCaller, provider: "claude" })).toBeUndefined();
});

test("a remote create without a caller agent leaves its mode to the host", async () => {
  expect(await forwardedMode(null)).toBeUndefined();
});

async function forwardedWorktreeSource(args: Record<string, unknown>) {
  const { client, socket } = await olderHost();
  const creating = resolverFor(client, null).use("srv_older", (host) =>
    host.createWorkspace({ isolation: "worktree", path: "/repo/older", ...args }, {} as never),
  );
  creating.catch(() => {});
  const request = (await socket.workspaceCreateRequest()) as { source: Record<string, unknown> };
  return request.source;
}

test("a remote worktree for a pull request without a mode checks the pull request out", async () => {
  expect(await forwardedWorktreeSource({ prNumber: 42 })).toMatchObject({
    action: "checkout",
    githubPrNumber: 42,
  });
});

test("a remote worktree without a mode or pull request branches off", async () => {
  expect(await forwardedWorktreeSource({ baseBranch: "main" })).toMatchObject({
    action: "branch-off",
  });
});

test("a remote worktree that branches off a pull request is refused, as on the local host", async () => {
  const { client, socket } = await olderHost();

  await expect(
    resolverFor(client, null).use("srv_older", (host) =>
      host.createWorkspace(
        { isolation: "worktree", path: "/repo/older", mode: "branch-off", prNumber: 42 },
        {} as never,
      ),
    ),
  ).rejects.toThrow("branch, prNumber, and forge require a checkout mode");
  expect(socket.requests.map((request) => request.type)).not.toContain("workspace.create.request");
});

test("unforced workspace archive requires remote warning support before sending", async () => {
  const { client, socket } = await olderHost();
  await expect(
    resolverFor(client, null).use("srv_older", (host) =>
      host.archiveWorkspace({ workspaceId: "wks_older" }, {}),
    ),
  ).rejects.toThrow(/archive warnings/);
  expect(socket.requests.map((request) => request.type)).not.toContain("archive_workspace_request");
});

test("remote archive preserves a leftover directory and defaults missing removal details", async () => {
  const directoryLeftBehind = { path: "/repo", reason: "busy" };
  const client = {
    getLastServerInfoMessage: () => ({ features: { workspaceArchiveWarnings: true } }),
    archiveWorkspace: async () => ({
      archivedAt: new Date().toISOString(),
      error: null,
      directoryLeftBehind,
    }),
  } as unknown as DaemonClient;
  const response = await resolverFor(client, null).use("srv_remote", (host) =>
    host.archiveWorkspace({ workspaceId: "wks_remote" }, {}),
  );
  expect(response.structuredContent).toEqual({
    workspaceId: "wks_remote",
    removedDirectory: false,
    directoryLeftBehind,
  });
});

test("remote updateWorkspace requires an explicit workspaceId and forwards metadata and title", async () => {
  const socket = new OlderHostSocket();
  const baseSend = socket.send.bind(socket);
  let storedTitle: string | null = null;
  let storedMetadata: Record<string, unknown> = { keep: true, drop: 1 };
  socket.send = (data: string) => {
    const frame = JSON.parse(data);
    if (frame.type === "hello") {
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv_modern",
              hostname: null,
              version: null,
              features: {
                providerUsageList: true,
                providersSnapshotCwd: true,
                ownedSubscriptions: true,
                backgroundWorkspaces: true,
                entityMetadata: true,
              },
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "workspace.metadata.update.request") {
      socket.requests.push(frame.message);
      const next = { ...storedMetadata };
      for (const [k, v] of Object.entries(frame.message.patch as Record<string, unknown>)) {
        if (v === null) delete next[k];
        else next[k] = v;
      }
      storedMetadata = next;
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "workspace.metadata.update.response",
            payload: {
              requestId: frame.message.requestId,
              workspaceId: frame.message.workspaceId,
              accepted: true,
              metadata: storedMetadata,
              error: null,
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "workspace.title.set.request") {
      socket.requests.push(frame.message);
      storedTitle = frame.message.title;
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "workspace.title.set.response",
            payload: {
              requestId: frame.message.requestId,
              workspaceId: frame.message.workspaceId,
              accepted: true,
              title: storedTitle,
              error: null,
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "fetch_workspaces_request") {
      socket.requests.push(frame.message);
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "fetch_workspaces_response",
            payload: {
              requestId: frame.message.requestId,
              entries: [{ ...workspace, title: storedTitle, metadata: storedMetadata }],
              pageInfo: emptyPage,
            },
          },
        }),
      });
      return;
    }
    baseSend(data);
  };
  const client = new DaemonClient({
    url: "ws://modern.test",
    clientId: "modern-host-test",
    webSocketFactory: () => socket,
    reconnect: { enabled: false },
  });
  clients.push(client);
  await client.connect();

  await expect(
    resolverFor(client, visibleCodexCaller).use("srv_modern", (host) =>
      host.updateWorkspace({ metadata: { issues: ["#1"] } }, {} as never),
    ),
  ).rejects.toThrow("workspaceId is required when targeting a remote host");

  const updated = await resolverFor(client, visibleCodexCaller).use("srv_modern", (host) =>
    host.updateWorkspace(
      {
        workspaceId: workspace.id,
        title: "Remote title",
        metadata: { issues: ["#1", "#2"], drop: null },
      },
      {} as never,
    ),
  );
  expect(updated.structuredContent).toMatchObject({
    workspaceId: workspace.id,
    title: "Remote title",
    metadata: { keep: true, issues: ["#1", "#2"] },
  });
});

test("remote createWorkspace strips null metadata keys before forwarding", async () => {
  const socket = new OlderHostSocket();
  const baseSend = socket.send.bind(socket);
  socket.send = (data: string) => {
    const frame = JSON.parse(data);
    if (frame.type === "hello") {
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv_modern",
              hostname: null,
              version: null,
              features: {
                providerUsageList: true,
                providersSnapshotCwd: true,
                ownedSubscriptions: true,
                backgroundWorkspaces: true,
                entityMetadata: true,
              },
            },
          },
        }),
      });
      return;
    }
    baseSend(data);
  };
  const client = new DaemonClient({
    url: "ws://modern-create.test",
    clientId: "modern-create-test",
    webSocketFactory: () => socket,
    reconnect: { enabled: false },
  });
  clients.push(client);
  await client.connect();

  const creating = resolverFor(client, null).use("srv_modern", (host) =>
    host.createWorkspace(
      {
        isolation: "local",
        path: "/repo/modern",
        metadata: { issues: ["#1"], body: null },
      },
      {} as never,
    ),
  );
  creating.catch(() => {});

  const request = (await socket.workspaceCreateRequest()) as {
    metadata?: Record<string, unknown>;
  };
  expect(request.metadata).toEqual({ issues: ["#1"] });
});

test("capable remote host routes listWorkspaces, inspectWorkspace, and listAgents with server-side filters and parity", async () => {
  const socket = new OlderHostSocket();
  const baseSend = socket.send.bind(socket);
  const remoteAgent = {
    id: "ag_remote_1",
    provider: "codex",
    cwd: "/repo/modern/sub",
    workspaceId: "wks_remote_1",
    model: "gpt-5.4",
    thinkingOptionId: null,
    effectiveThinkingOptionId: null,
    createdAt: "2026-05-16T00:00:00.000Z",
    updatedAt: "2026-05-16T01:00:00.000Z",
    lastUserMessageAt: null,
    status: "running",
    activeTurn: null,
    capabilities: {
      supportsStreaming: false,
      supportsSessionPersistence: false,
      supportsSessionListing: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
      supportsNewProviderCapability: false,
    },
    currentModeId: null,
    availableModes: [],
    controls: [],
    pendingPermissions: [],
    persistence: null,
    title: "Relay Lead",
    labels: {
      role: "lead",
      "ren.open-agent-tab.client-1": "true",
    },
    archivedAt: null,
    requiresAttention: true,
    attentionReason: "permission",
    attentionTimestamp: "2026-05-16T01:00:00.000Z",
  };
  const remoteWorkspace = {
    ...workspace,
    id: "wks_remote_1",
    name: "feat/remote",
    title: "Remote Feature",
    branch: "feat/remote",
    baseBranch: "origin/main",
    workspaceKind: "worktree",
    workspaceDirectory: "/repo/modern/sub",
    updatedAt: "2026-05-16T02:00:00.000Z",
    metadata: { issues: ["#99"] },
  };
  const projectPlacement = {
    projectKey: "project_older",
    projectName: "Older",
    workspaceName: "feat/remote",
    checkout: {
      cwd: "/repo/modern/sub",
      isGit: true,
      currentBranch: "feat/remote",
      remoteUrl: null,
      worktreeRoot: "/repo/modern/sub",
      isRenOwnedWorktree: true,
      mainRepoRoot: "/repo/modern",
    },
  };
  socket.send = (data: string) => {
    const frame = JSON.parse(data);
    if (frame.type === "hello") {
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv_modern",
              hostname: null,
              version: null,
              features: {
                providerUsageList: true,
                providersSnapshotCwd: true,
                ownedSubscriptions: true,
                backgroundWorkspaces: true,
                backgroundAgents: true,
                entityMetadata: true,
                discoveryQuery: true,
              },
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "fetch_workspaces_request") {
      socket.requests.push(frame.message);
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "fetch_workspaces_response",
            payload: {
              requestId: frame.message.requestId,
              entries: [remoteWorkspace],
              pageInfo: { nextCursor: null, prevCursor: null, hasMore: true, totalCount: 25 },
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "fetch_workspace_request") {
      socket.requests.push(frame.message);
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "fetch_workspace_response",
            payload: {
              requestId: frame.message.requestId,
              workspace: frame.message.workspaceId === "wks_remote_1" ? remoteWorkspace : null,
              error: null,
            },
          },
        }),
      });
      return;
    }
    if (frame.type === "session" && frame.message.type === "fetch_agents_request") {
      socket.requests.push(frame.message);
      socket.onmessage?.({
        data: JSON.stringify({
          type: "session",
          message: {
            type: "fetch_agents_response",
            payload: {
              requestId: frame.message.requestId,
              entries: [{ agent: remoteAgent, project: projectPlacement }],
              pageInfo: { nextCursor: null, prevCursor: null, hasMore: true, totalCount: 42 },
            },
          },
        }),
      });
      return;
    }
    baseSend(data);
  };
  const client = new DaemonClient({
    url: "ws://modern-discovery.test",
    clientId: "modern-discovery-test",
    webSocketFactory: () => socket,
    reconnect: { enabled: false },
  });
  clients.push(client);
  await client.connect();

  const listedWorkspaces = await resolverFor(client, null).use("srv_modern", (host) =>
    host.listWorkspaces({ query: "remote", cwd: "~/repo", limit: 10 }, {} as never),
  );
  expect(socket.requests.find((r) => r.type === "fetch_workspaces_request")).toMatchObject({
    filter: { query: "remote", cwd: "~/repo" },
    page: { limit: 10 },
  });
  expect(listedWorkspaces.structuredContent).toEqual({
    workspaces: [
      {
        workspaceId: "wks_remote_1",
        projectId: "project_older",
        project: "Older",
        name: "feat/remote",
        branch: "feat/remote",
        cwd: "/repo/modern/sub",
        isolation: "worktree",
        updatedAt: "2026-05-16T02:00:00.000Z",
        hasMetadata: true,
      },
    ],
    totalCount: 25,
    hasMore: true,
  });

  const inspected = await resolverFor(client, null).use("srv_modern", (host) =>
    host.inspectWorkspace({ workspaceId: "wks_remote_1" }, {} as never),
  );
  expect(socket.requests.find((r) => r.type === "fetch_workspace_request")).toMatchObject({
    workspaceId: "wks_remote_1",
  });
  expect(inspected.structuredContent).toMatchObject({
    workspaceId: "wks_remote_1",
    baseBranch: "origin/main",
    metadata: { issues: ["#99"] },
  });

  const listedAgents = await resolverFor(client, null).use("srv_modern", (host) =>
    host.listAgents(
      { query: "Relay", workspaceId: "wks_remote_1", cwd: "~/repo", limit: 5 },
      {} as never,
    ),
  );
  expect(socket.requests.find((r) => r.type === "fetch_agents_request")).toMatchObject({
    order: "attention",
    filter: {
      query: "Relay",
      workspaceId: "wks_remote_1",
      cwd: "~/repo",
      includeArchived: false,
    },
    page: { limit: 5 },
  });
  expect(listedAgents.structuredContent).toEqual({
    agents: [
      {
        agentId: "ag_remote_1",
        title: "Relay Lead",
        status: "running",
        provider: "codex/gpt-5.4",
        workspaceId: "wks_remote_1",
        cwd: "/repo/modern/sub",
        updatedAt: "2026-05-16T01:00:00.000Z",
        requiresAttention: true,
        attentionReason: "permission",
        labels: { role: "lead" },
      },
    ],
    totalCount: 42,
    hasMore: true,
  });
});

test("routed host client advertises projectless_workspaces and rounds-trip isolation managed", async () => {
  const hellos: Array<Record<string, unknown>> = [];
  const workspacesOnRemote: Array<Record<string, unknown>> = [];
  const agentsOnRemote: Array<Record<string, unknown>> = [];
  const makeRemoteRoute = () => {
    const messageListeners = new Set<(data: Uint8Array) => void>();
    const closeListeners = new Set<(event: { code: number; reason: string }) => void>();
    const reply = (message: object) => {
      const bytes = new TextEncoder().encode(JSON.stringify({ type: "session", message }));
      for (const listener of messageListeners) {
        listener(bytes);
      }
    };
    return {
      send(data: Uint8Array) {
        const frame = JSON.parse(new TextDecoder().decode(data)) as {
          type: string;
          capabilities?: Record<string, unknown>;
          message?: Record<string, unknown>;
        };
        if (frame.type === "hello") {
          hellos.push(frame.capabilities ?? {});
          reply({
            type: "status",
            payload: {
              status: "server_info",
              serverId: "srv_modern_projectless",
              hostname: null,
              version: null,
              features: {
                ownedSubscriptions: true,
                discoveryQuery: true,
                projectlessWorkspaces: true,
              },
            },
          });
          return;
        }
        if (frame.type !== "session" || !frame.message) return;
        const msg = frame.message;
        const supportsProjectless = hellos.at(-1)?.projectless_workspaces === true;
        if (msg.type === "workspace.create.request") {
          const source = msg.source as { kind: string };
          if (source.kind === "managed_directory") {
            const created = {
              id: "wks_managed_remote_1",
              projectId: null,
              projectDisplayName: null,
              projectRootPath: null,
              workspaceDirectory: "/remote/ren/workspaces/wks_managed_remote_1",
              projectKind: null,
              workspaceKind: "directory",
              name: (msg.title as string | undefined) ?? "New workspace",
              title: (msg.title as string | undefined) ?? null,
              archivingAt: null,
              status: "done",
              statusEnteredAt: null,
              activityAt: null,
              updatedAt: "2026-07-01T00:00:00.000Z",
              createdAt: "2026-07-01T00:00:00.000Z",
              lastUserMessageAt: null,
              diffStat: { additions: 0, deletions: 0 },
              labels: [],
              metadata: {},
              gitRuntime: null,
            };
            workspacesOnRemote.push(created);
            agentsOnRemote.push({
              agent: {
                ...makeCompatAgentRecord({
                  id: "ag_managed_remote_1",
                  cwd: created.workspaceDirectory,
                  workspaceId: created.id,
                  title: "Remote task",
                }),
                provider: "codex",
                model: "gpt-5.4",
              },
              project: null,
            });
            reply({
              type: "workspace.create.response",
              payload: {
                requestId: msg.requestId,
                workspace: created,
                error: null,
                setupTerminalId: null,
              },
            });
          }
          return;
        }
        if (msg.type === "fetch_workspaces_request") {
          reply({
            type: "fetch_workspaces_response",
            payload: {
              requestId: msg.requestId,
              entries: supportsProjectless
                ? workspacesOnRemote
                : workspacesOnRemote.filter((w) => w.projectId !== null),
              pageInfo: {
                ...emptyPage,
                totalCount: supportsProjectless ? workspacesOnRemote.length : 0,
              },
            },
          });
          return;
        }
        if (msg.type === "fetch_workspace_request") {
          const found =
            (supportsProjectless
              ? workspacesOnRemote.find((w) => w.id === msg.workspaceId)
              : undefined) ?? null;
          reply({
            type: "fetch_workspace_response",
            payload: { requestId: msg.requestId, workspace: found, error: null },
          });
          return;
        }
        if (msg.type === "fetch_agents_request") {
          reply({
            type: "fetch_agents_response",
            payload: {
              requestId: msg.requestId,
              entries: supportsProjectless
                ? agentsOnRemote
                : agentsOnRemote.filter((e) => e.project !== null),
              pageInfo: {
                ...emptyPage,
                totalCount: supportsProjectless ? agentsOnRemote.length : 0,
              },
            },
          });
        }
      },
      close() {
        for (const listener of closeListeners) {
          listener({ code: 1000, reason: "closed" });
        }
      },
      onMessage(listener: (data: Uint8Array) => void) {
        messageListeners.add(listener);
        return () => {
          messageListeners.delete(listener);
        };
      },
      onClose(listener: (event: { code: number; reason: string }) => void) {
        closeListeners.add(listener);
        return () => {
          closeListeners.delete(listener);
        };
      },
    };
  };

  const toolHosts = createToolHosts({
    list: async () => ({
      self: { serverId: "origin", label: "Origin" },
      hosts: [{ serverId: "srv_modern_projectless", label: "Remote", status: "connected" }],
    }),
    openRoute: async ({ frame, ended }) => {
      const route = makeRemoteRoute();
      const unsubMsg = route.onMessage((bytes) => frame(new TextDecoder().decode(bytes)));
      const unsubClose = route.onClose((ev) => ended(ev.code, ev.reason));
      return {
        send: (data: Uint8Array | string) =>
          route.send(typeof data === "string" ? new TextEncoder().encode(data) : data),
        close: () => {
          unsubMsg();
          unsubClose();
          route.close();
        },
      };
    },
  } as never);

  const routedResolver = createHostResolver({
    serverId: "origin",
    caller: () => null,
    callerPolicy: { assertMutableLabels() {} },
    local: {} as HostOperations,
    hosts: () => toolHosts,
  });

  const created = await routedResolver.use("srv_modern_projectless", (host) =>
    host.createWorkspace({ isolation: "managed", title: "Remote standalone" }, {} as never),
  );
  expect(hellos.at(-1)?.projectless_workspaces).toBe(true);
  expect(hellos.at(-1)?.workspace_archive_warnings).toBe(true);
  expect(created.structuredContent).toMatchObject({
    workspaceId: "wks_managed_remote_1",
    projectId: null,
    isolation: "managed",
  });

  const listed = await routedResolver.use("srv_modern_projectless", (host) =>
    host.listWorkspaces({}, {} as never),
  );
  expect(listed.structuredContent).toMatchObject({
    totalCount: 1,
    workspaces: [
      {
        workspaceId: "wks_managed_remote_1",
        projectId: null,
        project: null,
        isolation: "managed",
      },
    ],
  });

  const inspected = await routedResolver.use("srv_modern_projectless", (host) =>
    host.inspectWorkspace({ workspaceId: "wks_managed_remote_1" }, {} as never),
  );
  expect(inspected.structuredContent).toMatchObject({
    workspaceId: "wks_managed_remote_1",
    projectId: null,
    isolation: "managed",
  });

  const listedAgents = await routedResolver.use("srv_modern_projectless", (host) =>
    host.listAgents({ workspaceId: "wks_managed_remote_1" }, {} as never),
  );
  expect(listedAgents.structuredContent).toMatchObject({
    totalCount: 1,
    agents: [{ agentId: "ag_managed_remote_1", workspaceId: "wks_managed_remote_1" }],
  });
});

test.each([
  { callerCanSteer: true, expected: "Do not poll for status", forbidden: "current turn ends" },
  { callerCanSteer: false, expected: "current turn ends", forbidden: "Do not poll for status" },
])(
  "a remote send tells a subscribed caller who can steer: $callerCanSteer how to wait",
  async ({ callerCanSteer, expected, forbidden }) => {
    const hostClient = {
      fetchAgent: async () => ({ agent: { id: "remote-agent", status: "running" } }),
      sendMessage: async () => ({ deliveryStatus: "queued", guidance: "Queued." }),
    } as unknown as DaemonClient;

    const response = await resolverFor(hostClient, visibleCodexCaller).use("srv_older", (host) =>
      host.sendPrompt(
        { agentId: "remote-agent", prompt: "Follow up" },
        { remoteCaller: { canSteer: callerCanSteer, isSubscribed: () => true } },
      ),
    );

    const guidance = (response.structuredContent as { guidance: string }).guidance;
    expect(guidance).toContain(expected);
    expect(guidance).not.toContain(forbidden);
  },
);

function remoteRoute(
  features: Record<string, boolean>,
  receive: (
    msg: Record<string, unknown>,
    reply: (message: object) => void,
    disconnect: () => void,
  ) => void,
  onClose?: () => void,
): Parameters<typeof createToolHosts>[0]["openRoute"] {
  return async ({ frame, ended }) => {
    let closed = false;
    const reply = (message: object) => {
      if (!closed) void frame(JSON.stringify({ type: "session", message }));
    };
    const disconnect = () => {
      if (closed) return;
      closed = true;
      ended("host_offline", "Host srv_remote disconnected");
    };
    return {
      send(data: string | Uint8Array) {
        if (closed) return;
        const envelope = JSON.parse(
          typeof data === "string" ? data : new TextDecoder().decode(data),
        ) as { type: string; message?: Record<string, unknown> };
        if (envelope.type === "hello") {
          reply(serverInfo("srv_remote", features));
          return;
        }
        const msg = envelope.message;
        if (!msg) return;
        receive(msg, reply, disconnect);
      },
      close() {
        closed = true;
        onClose?.();
      },
    };
  };
}

function remoteObservationHarness(holdTimelineSubscription = false) {
  let directoryReads = 0;
  const unexpectedLocal = () => {
    throw new Error("Unexpected local observation");
  };
  let hostStatus: "online" | "offline" | "connecting" | "removed" = "online";
  let dropRoute: () => void = () => {};
  const timelineRequested = Promise.withResolvers<void>();
  const agent = makeCompatAgentRecord({ id: "ag_remote_1", title: "Remote Worker" });

  const toolHosts = createToolHosts(
    {
      list: async () => {
        directoryReads++;
        return {
          self: { serverId: "origin", label: "Origin" },
          hosts:
            hostStatus === "removed"
              ? []
              : [
                  {
                    registrationId: "remote",
                    serverId: "srv_remote",
                    status: hostStatus,
                    label: null,
                    source: { id: "manual", key: "remote" },
                    metadata: {},
                    enabled: true,
                    targetDescription: "Remote",
                    lastOnlineAt: null,
                    nextRetryAt: null,
                    error: null,
                  },
                ],
        };
      },
      openRoute: remoteRoute(
        { ownedSubscriptions: true, backgroundWorkspaces: true },
        (msg, reply, disconnect) => {
          dropRoute = disconnect;
          if (msg.type === "agent.timeline.set_subscription.request") {
            timelineRequested.resolve();
            if (!holdTimelineSubscription) {
              reply({
                type: "agent.timeline.set_subscription.response",
                payload: {
                  requestId: msg.requestId,
                  subscriptionId: "sub_timeline_1",
                  agentIds: msg.agentIds,
                },
              });
            }
          } else if (msg.type === "fetch_agents_request") {
            reply(agentsResponse(msg.requestId, [], "sub_agents_1"));
          } else if (msg.type === "fetch_agent_request") {
            reply({
              type: "fetch_agent_response",
              payload: { requestId: msg.requestId, agent, project: null, error: null },
            });
          } else if (msg.type === "wait_for_finish_request") {
            reply({
              type: "wait_for_finish_response",
              payload: {
                requestId: msg.requestId,
                status: "idle",
                final: agent,
                error: null,
                lastMessage: "Initial idle",
              },
            });
          } else if (msg.type === "subscription.release.request") {
            reply({
              type: "subscription.release.response",
              payload: { requestId: msg.requestId, subscriptionId: msg.subscriptionId },
            });
          }
        },
      ),
    },
    [],
  );

  return {
    resolver: createHostObservationResolver({
      serverId: "origin",
      local: { wait: unexpectedLocal, observe: unexpectedLocal },
      hosts: () => toolHosts,
    }),
    directoryReads: () => directoryReads,
    timelineRequested: timelineRequested.promise,
    setHostStatus: (next: typeof hostStatus) => {
      hostStatus = next;
    },
    dropRoute: () => dropRoute(),
  };
}

test.each([
  { status: "offline", reason: "unreachable" },
  { status: "connecting", reason: "connecting" },
  { status: "removed", reason: "removed" },
] as const)(
  "remote observation reports HostObservationError ($reason) when the routed connection drops after setup",
  async ({ status, reason }) => {
    const h = remoteObservationHarness();
    const lifetime = new AbortController();
    const errors: unknown[] = [];
    const firstError = Promise.withResolvers<unknown>();

    const error = await h.resolver.use(
      "srv_remote",
      async (host) => {
        const release = await host.observe(
          "ag_remote_1",
          () => {},
          lifetime.signal,
          (observed) => {
            errors.push(observed);
            firstError.resolve(observed);
          },
        );
        expect((await host.wait("ag_remote_1", lifetime.signal)).status).toBe("idle");
        h.setHostStatus(status);
        h.dropRoute();
        const result = await firstError.promise;
        await release();
        return result;
      },
      lifetime.signal,
    );

    expect(error).toBeInstanceOf(HostObservationError);
    expect(error).toMatchObject({ reason });
    expect(errors).toHaveLength(1);
  },
);

test("remote observation rejects when the routed connection drops during subscription bootstrap", async () => {
  const h = remoteObservationHarness(true);
  const lifetime = new AbortController();

  const outcome = await h.resolver.use(
    "srv_remote",
    async (host) => {
      const observing = host.observe(
        "ag_remote_1",
        () => {},
        lifetime.signal,
        () => {},
      );
      await h.timelineRequested;
      h.setHostStatus("offline");
      h.dropRoute();
      return observing.catch((error: unknown) => error);
    },
    lifetime.signal,
  );

  expect(outcome).toBeInstanceOf(HostObservationError);
  expect(outcome).toMatchObject({ reason: "unreachable" });
});

test("remote observation does not report an error when aborted cleanly", async () => {
  const h = remoteObservationHarness();
  const lifetime = new AbortController();
  const errors: unknown[] = [];

  let readsBeforeAbort = 0;
  await h.resolver.use(
    "srv_remote",
    async (host) => {
      const release = await host.observe(
        "ag_remote_1",
        () => {},
        lifetime.signal,
        (error) => errors.push(error),
      );
      readsBeforeAbort = h.directoryReads();
      lifetime.abort();
      h.dropRoute();
      await release();
    },
    lifetime.signal,
  );

  expect(h.directoryReads()).toBe(readsBeforeAbort);
  expect(errors).toEqual([]);
});

for (const kind of ["agent", "workspace"] as const) {
  test.each(["during send", "after send", "on a closed route"])(
    `rejects remote ${kind} creation on disconnect %s without retry`,
    async (when) => {
      const reason = "Host srv_remote disconnected";
      const requests: string[] = [];
      let clientClosed = false;
      const hosts = createToolHosts(
        {
          list: async () => ({ self: { serverId: "origin", label: "Origin" }, hosts: [] }),
          openRoute: remoteRoute(
            { creationLifecycle: true, ownedSubscriptions: true, projectlessWorkspaces: true },
            (msg, _reply, disconnect) => {
              if (msg.type !== kind + ".create.request") return;
              requests.push(String(msg.type));
              if (when === "on a closed route")
                throw Object.assign(new Error(reason), { code: "host_offline" });
              if (when === "during send")
                throw new DaemonConnectionError(reason, "DAEMON_CONNECTION_LOST");
              queueMicrotask(disconnect);
            },
            () => {
              clientClosed = true;
            },
          ),
        },
        [],
      );
      await expect(
        hosts.use("srv_remote", async (client) => {
          if (kind === "agent") return client.createAgent({ provider: "claude", cwd: "/project" });
          return client.createWorkspace({ source: { kind: "directory", path: "/project" } });
        }),
      ).rejects.toMatchObject({ code: "DAEMON_CONNECTION_LOST", message: reason });
      expect(requests).toEqual([kind + ".create.request"]);
      expect(clientClosed).toBe(true);
    },
  );
}
