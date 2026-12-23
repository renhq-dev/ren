import { describe, expect, it } from "vitest";
import {
  KNOWN_HELLO_REJECTED_REASONS,
  SessionInboundMessageSchema,
  WSOutboundMessageSchema,
  parseServerInfoStatusPayload,
} from "@ren/protocol/messages";
import { leanProtocolCodec } from "./daemon-protocol-codec-lean.js";

describe("leanProtocolCodec", () => {
  it("matches the protocol schema on server info for valid and invalid payloads", () => {
    const validCases: unknown[] = [
      {
        status: "server_info",
        serverId: "  srv_123  ",
        hostname: "  dev-box  ",
        version: " 0.18.1 ",
        protocolVersion: 2,
        features: { ownedSubscriptions: true, connectedHosts: true },
        capabilities: {
          voice: {
            dictation: { enabled: true, reason: "ok" },
          },
          extraCapability: true,
        },
        extraField: "kept",
      },
      {
        status: "server_info",
        serverId: "srv_minimal",
        hostname: "   ",
        version: null,
        capabilities: { voice: { dictation: "bad" } },
      },
    ];
    for (const payload of validCases) {
      expect(leanProtocolCodec.parseServerInfo(payload)).toEqual(
        parseServerInfoStatusPayload(payload),
      );
    }

    const invalidCases: unknown[] = [
      null,
      { status: "other", serverId: "srv_1" },
      { status: "server_info", serverId: "   " },
      { status: "server_info", serverId: "srv_1", protocolVersion: 1.5 },
    ];
    for (const payload of invalidCases) {
      expect(leanProtocolCodec.parseServerInfo(payload)).toBeNull();
      expect(parseServerInfoStatusPayload(payload)).toBeNull();
    }
  });

  it("validates outbound WS envelopes and matches the protocol schema on open hello.rejected frames", () => {
    expect(leanProtocolCodec.validateOutbound({ type: "pong" }).success).toBe(true);
    const validHelloRejectedFrames: unknown[] = [
      ...KNOWN_HELLO_REJECTED_REASONS.map((reason) => ({
        type: "hello.rejected",
        reason,
        accepts: reason === "incompatible_protocol" ? [] : ["password"],
      })),
      {
        type: "hello.rejected",
        reason: "pairing_required",
        accepts: ["invite"],
        message: "Pair again.",
      },
      { type: "hello.rejected", reason: "maintenance", accepts: [] },
      { type: "hello.rejected", reason: "rate_limited" },
    ];
    for (const frame of validHelloRejectedFrames) {
      expect(leanProtocolCodec.validateOutbound(frame).success).toBe(true);
      expect(WSOutboundMessageSchema.safeParse(frame).success).toBe(true);
    }

    const invalidHelloRejectedFrames: unknown[] = [
      { type: "hello.rejected" },
      { type: "hello.rejected", reason: "" },
      { type: "hello.rejected", reason: 42 },
      { type: "hello.rejected", reason: "pairing_required", accepts: "invite" },
      { type: "hello.rejected", reason: "pairing_required", accepts: [""] },
      { type: "hello.rejected", reason: "pairing_required", message: 123 },
    ];
    for (const frame of invalidHelloRejectedFrames) {
      expect(leanProtocolCodec.validateOutbound(frame).success).toBe(false);
      expect(WSOutboundMessageSchema.safeParse(frame).success).toBe(false);
    }

    expect(
      leanProtocolCodec.validateOutbound({
        type: "session",
        message: { type: "status", payload: { status: "server_info", serverId: "srv_1" } },
      }).success,
    ).toBe(true);
    expect(leanProtocolCodec.validateOutbound({ type: "session", message: {} }).success).toBe(
      false,
    );
    expect(leanProtocolCodec.validateOutbound({ type: "unknown" }).success).toBe(false);
  });

  it("applies protocol schema defaults matching the protocol schemas on outbound responses", () => {
    const legacyOutboundFrames: unknown[] = [
      {
        type: "session",
        message: {
          type: "get_providers_snapshot_response",
          payload: {
            requestId: "req_1",
            generatedAt: "2026-01-01T00:00:00.000Z",
            entries: [
              {
                provider: "claude",
                status: "ready",
                models: [],
                modes: [],
              },
            ],
          },
        },
      },
      {
        type: "session",
        message: {
          type: "project.remove.response",
          payload: {
            requestId: "req_2",
            projectId: "proj_1",
            accepted: true,
            error: null,
          },
        },
      },
      {
        type: "session",
        message: {
          type: "fetch_workspaces_response",
          payload: {
            requestId: "req_3",
            entries: [
              {
                id: "ws_1",
                projectId: "proj_1",
                projectDisplayName: "repo",
                projectRootPath: "/repo",
                projectKind: "git",
                workspaceKind: "checkout",
                name: "main",
                status: "done",
                activityAt: "2026-01-01T00:00:00.000Z",
                gitRuntime: {
                  currentBranch: "main",
                  isDirty: false,
                },
                project: {
                  projectKey: "repo",
                  projectName: "repo",
                  checkout: {
                    cwd: "/repo",
                    isGit: true,
                    currentBranch: "main",
                    remoteUrl: null,
                    isRenOwnedWorktree: false,
                  },
                },
              },
              {
                id: "ws_2",
                projectId: "proj_2",
                projectDisplayName: "repo-scripts",
                projectRootPath: "/repo-scripts",
                projectKind: "non_git",
                workspaceKind: "directory",
                name: "repo-scripts",
                status: "done",
                activityAt: "2026-01-01T00:00:00.000Z",
                gitRuntime: {
                  currentBranch: null,
                  isDirty: false,
                },
                project: {
                  projectKey: "repo-scripts",
                  projectName: "repo-scripts",
                  checkout: {
                    cwd: "/repo-scripts",
                    isGit: false,
                    currentBranch: null,
                    remoteUrl: null,
                    isRenOwnedWorktree: false,
                    mainRepoRoot: null,
                  },
                },
              },
            ],
            pageInfo: {
              nextCursor: null,
              prevCursor: null,
              hasMore: false,
            },
          },
        },
      },
      {
        type: "session",
        message: {
          type: "fetch_agents_response",
          payload: {
            requestId: "req_4",
            entries: [
              {
                agent: {
                  id: "agent_1",
                  provider: "claude",
                  cwd: "/repo",
                  model: "claude-sonnet",
                  status: "idle",
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:00:00.000Z",
                  lastUserMessageAt: null,
                  capabilities: {
                    supportsStreaming: true,
                    supportsSessionPersistence: true,
                    supportsDynamicModes: true,
                    supportsMcpServers: false,
                    supportsReasoningStream: false,
                    supportsToolInvocations: true,
                  },
                  currentModeId: null,
                  availableModes: [],
                  pendingPermissions: [
                    {
                      id: "perm_1",
                      provider: "claude",
                      name: "setup",
                      kind: "tool",
                      detail: {
                        type: "worktree_setup",
                        branchName: "feat/test",
                        worktreePath: "/repo-wt",
                        log: "",
                        commands: [
                          {
                            index: 1,
                            command: "npm ci",
                            cwd: "/repo-wt",
                            status: "running",
                            exitCode: null,
                          },
                        ],
                      },
                    },
                  ],
                  persistence: null,
                  title: null,
                  requiresAttention: false,
                  attentionReason: null,
                  attentionTimestamp: null,
                  archivedAt: null,
                },
                project: {
                  projectKey: "repo",
                  projectName: "repo",
                  checkout: {
                    cwd: "/repo",
                    isGit: true,
                    currentBranch: "main",
                    remoteUrl: null,
                    isRenOwnedWorktree: false,
                  },
                },
              },
            ],
            pageInfo: {
              nextCursor: null,
              prevCursor: null,
              hasMore: false,
            },
          },
        },
      },
    ];

    for (const frame of legacyOutboundFrames) {
      const lean = leanProtocolCodec.validateOutbound(structuredClone(frame));
      const strict = WSOutboundMessageSchema.safeParse(structuredClone(frame));
      expect(strict.success).toBe(true);
      expect(lean.success).toBe(true);
      if (lean.success && strict.success) {
        expect(lean.data).toEqual(strict.data);
      }
    }

    // Mutating a defaulted array/object on one parsed message must not leak into the next.
    const first = leanProtocolCodec.validateOutbound({
      type: "session",
      message: {
        type: "project.remove.response",
        payload: { requestId: "r1", projectId: "p1", accepted: true, error: null },
      },
    });
    const second = leanProtocolCodec.validateOutbound({
      type: "session",
      message: {
        type: "project.remove.response",
        payload: { requestId: "r2", projectId: "p1", accepted: true, error: null },
      },
    });
    expect(first.success && second.success).toBe(true);
    if (first.success && second.success) {
      const firstIds = (first.data as { message: { payload: { removedWorkspaceIds: string[] } } })
        .message.payload.removedWorkspaceIds;
      const secondIds = (second.data as { message: { payload: { removedWorkspaceIds: string[] } } })
        .message.payload.removedWorkspaceIds;
      firstIds.push("mutated");
      expect(secondIds).toEqual([]);
    }
  });

  it("applies protocol schema defaults matching the protocol schemas on inbound and status payloads", () => {
    const inboundCases: unknown[] = [
      {
        type: "agent.create.request",
        config: { provider: "claude", cwd: "/repo" },
        requestId: "req_in_1",
      },
      {
        type: "capture_terminal_request",
        terminalId: "term_1",
        requestId: "req_in_2",
      },
    ];

    for (const message of inboundCases) {
      expect(leanProtocolCodec.parseInbound(structuredClone(message))).toEqual(
        SessionInboundMessageSchema.parse(structuredClone(message)),
      );
    }
  });
});
