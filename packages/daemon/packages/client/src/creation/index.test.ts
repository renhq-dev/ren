import { expect, test } from "vitest";
import type {
  AgentSnapshotPayload,
  CreationSnapshot,
  WorkspaceDescriptorPayload,
} from "@ren/protocol/messages";
import { CreationClient, type CreationResult } from "./index.js";

const workspace: WorkspaceDescriptorPayload = {
  id: "wks_0123456789abcdef",
  projectId: "project",
  projectDisplayName: "Project",
  projectRootPath: "/project",
  workspaceDirectory: "/project/worktree",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "Worktree",
  status: "running",
  statusEnteredAt: null,
  activityAt: null,
  archivingAt: null,
};
const agent: AgentSnapshotPayload = {
  id: "00000000-0000-4000-8000-000000000001",
  workspaceId: workspace.id,
  provider: "codex",
  cwd: "/project/worktree",
  model: null,
  createdAt: "2026-09-11T00:00:00Z",
  updatedAt: "2026-09-11T00:00:00Z",
  lastUserMessageAt: null,
  status: "idle",
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: true,
    supportsRewindConversation: false,
    supportsRewindFiles: false,
    supportsRewindBoth: false,
  },
  currentModeId: null,
  availableModes: [],
  pendingPermissions: [],
  persistence: null,
  title: "Start once",
  labels: {},
};

function fixture() {
  const requests: Array<{ kind: string; input: Record<string, unknown> }> = [];
  let resolve!: (result: CreationResult) => void;
  const result = new Promise<CreationResult>((done) => {
    resolve = done;
  });
  const client = new CreationClient({
    requestId: () => "generated-key",
    request: async (kind, input) => {
      requests.push({ kind, input });
      return result;
    },
    observe: () => () => {},
  });
  const input = {
    idempotencyKey: "intent-one",
    source: { kind: "directory" as const, path: "/project" },
    agent: {
      config: { provider: "codex", cwd: "/project" },
      initialPrompt: "Start once",
      clientMessageId: "message-one",
    },
  };
  return { client, requests, resolve, input };
}

test("duplicate client submissions join one complete intent and cumulative updates never regress", async () => {
  const f = fixture();
  const phases: string[] = [];
  const first = f.client.createWorkspace({
    ...f.input,
    onEvent: (snapshot) => phases.push(snapshot.phase),
  });
  const duplicate = f.client.createWorkspace(f.input);
  expect(duplicate).toBe(first);
  expect(f.requests).toEqual([{ kind: "workspace", input: { ...f.input, subscribe: true } }]);
  await expect(
    f.client.createWorkspace({
      ...f.input,
      agent: { ...f.input.agent, initialPrompt: "Different intent" },
    }),
  ).rejects.toThrow("workspace_request_key_conflict");
  const snapshot: CreationSnapshot = {
    kind: "workspace",
    idempotencyKey: "intent-one",
    revision: 2,
    phase: "workspace_ready",
    workspaceId: workspace.id,
    agentId: agent.id,
    workspace,
    error: null,
  };
  f.client.receive(snapshot);
  f.client.receive({ ...snapshot, revision: 1, phase: "accepted" });
  expect(phases).toEqual(["workspace_ready"]);
  const late: string[] = [];
  f.client.createWorkspace({ ...f.input, onEvent: (update) => late.push(update.phase) });
  expect(late).toEqual(["workspace_ready"]);
  f.resolve({
    workspace,
    agent,
    error: null,
    setupSkippedReason: "Untrusted source",
    requestId: "response-one",
  });
  expect(await first).toMatchObject({
    workspace,
    agent,
    setupSkippedReason: "Untrusted source",
    requestId: "response-one",
  });
  expect(await duplicate).toEqual(await first);
  f.client.close();
});

test("a closed client rejects creations instead of waiting for a reconnect", async () => {
  const f = fixture();
  f.client.close();
  await expect(f.client.createWorkspace(f.input)).rejects.toThrow("Daemon client closed");
  expect(f.requests).toEqual([]);
});
