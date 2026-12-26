import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  AgentCreateRequestSchema,
  AgentForkContextRequestMessageSchema,
  AgentForkContextResponseMessageSchema,
  AgentTimelineItemPayloadSchema,
  CreateAgentRequestMessageSchema,
  WorkspaceCreateRequestSchema,
  SendAgentMessageRequestSchema,
  ServerInfoStatusPayloadSchema,
  TextAttachmentSchema,
  WorkspaceInitialAgentSchema,
} from "./messages.js";

describe("shared messages attachments", () => {
  it("preserves an optional timeline cursor on fork-context messages", () => {
    const boundaryCursor = { epoch: "timeline-1", seq: 42 };
    const request = AgentForkContextRequestMessageSchema.parse({
      type: "agent.fork_context.request",
      agentId: "agent-1",
      requestId: "fork-1",
      boundaryCursor,
    });
    const response = AgentForkContextResponseMessageSchema.parse({
      type: "agent.fork_context.response",
      payload: {
        requestId: "fork-1",
        agentId: "agent-1",
        attachment: null,
        itemCount: 2,
        boundaryMessageId: null,
        boundaryCursor,
        error: null,
      },
    });

    expect(request.boundaryCursor).toEqual(boundaryCursor);
    expect(response.payload.boundaryCursor).toEqual(boundaryCursor);
  });

  it("accepts a legacy fork-context response without a timeline cursor", () => {
    expect(
      AgentForkContextResponseMessageSchema.parse({
        type: "agent.fork_context.response",
        payload: {
          requestId: "fork-1",
          agentId: "agent-1",
          attachment: null,
          itemCount: 2,
          boundaryMessageId: "assistant-1",
          error: null,
        },
      }).payload.boundaryCursor,
    ).toBeUndefined();
  });

  it("round-trips optional portable flag on fork-context requests", () => {
    const portableRequest = AgentForkContextRequestMessageSchema.parse({
      type: "agent.fork_context.request",
      agentId: "agent-1",
      requestId: "fork-portable",
      portable: true,
    });
    expect(portableRequest.portable).toBe(true);

    const legacyRequest = AgentForkContextRequestMessageSchema.parse({
      type: "agent.fork_context.request",
      agentId: "agent-1",
      requestId: "fork-legacy",
    });
    expect(legacyRequest.portable).toBeUndefined();

    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "srv-1",
        hostname: null,
        version: "0.22.4",
        features: { agentForkContextPortable: true },
      }).features?.agentForkContextPortable,
    ).toBe(true);
  });

  it("preserves optional forkSource metadata on text attachments and stays compatible with legacy payloads", () => {
    const forkSource = {
      agentId: "agent-src",
      title: "Fix auth",
      turnNumber: 2,
      totalTurns: 5,
    };
    const response = AgentForkContextResponseMessageSchema.parse({
      type: "agent.fork_context.response",
      payload: {
        requestId: "fork-meta",
        agentId: "agent-src",
        attachment: {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          title: "Chat history",
          text: "History",
          forkSource,
        },
        itemCount: 4,
        boundaryMessageId: "msg-2",
        boundaryCursor: { epoch: "ep-1", seq: 4 },
        error: null,
      },
    });
    expect(response.payload.attachment?.forkSource).toEqual(forkSource);

    const wholeThread = TextAttachmentSchema.parse({
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: "History",
      forkSource: {
        agentId: "agent-src",
        title: null,
        turnNumber: null,
        totalTurns: 3,
      },
    });
    expect(wholeThread.forkSource).toEqual({
      agentId: "agent-src",
      title: null,
      turnNumber: null,
      totalTurns: 3,
    });

    const legacy = TextAttachmentSchema.parse({
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: "Legacy history",
    });
    expect(legacy).toEqual({
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: "Legacy history",
    });
    expect("forkSource" in legacy).toBe(false);
  });

  it("keeps valid review attachments", () => {
    const parsed = SendAgentMessageRequestSchema.parse({
      type: "send_agent_message_request",
      requestId: "req-review",
      agentId: "agent-1",
      text: "Please address these comments",
      attachments: [
        {
          type: "review",
          mimeType: "application/ren-review",
          cwd: "/tmp/repo",
          mode: "base",
          baseRef: "main",
          comments: [
            {
              filePath: "src/index.ts",
              side: "new",
              lineNumber: 42,
              body: "Please guard this nullable value.",
              context: {
                hunkHeader: "@@ -40,3 +40,4 @@",
                targetLine: {
                  oldLineNumber: null,
                  newLineNumber: 42,
                  type: "add",
                  content: "const value = maybeNull.name;",
                },
                lines: [
                  {
                    oldLineNumber: 41,
                    newLineNumber: 41,
                    type: "context",
                    content: "const before = true;",
                  },
                  {
                    oldLineNumber: null,
                    newLineNumber: 42,
                    type: "add",
                    content: "const value = maybeNull.name;",
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    expect(parsed.attachments).toEqual([
      {
        type: "review",
        mimeType: "application/ren-review",
        cwd: "/tmp/repo",
        mode: "base",
        baseRef: "main",
        comments: [
          {
            filePath: "src/index.ts",
            side: "new",
            lineNumber: 42,
            body: "Please guard this nullable value.",
            context: {
              hunkHeader: "@@ -40,3 +40,4 @@",
              targetLine: {
                oldLineNumber: null,
                newLineNumber: 42,
                type: "add",
                content: "const value = maybeNull.name;",
              },
              lines: [
                {
                  oldLineNumber: 41,
                  newLineNumber: 41,
                  type: "context",
                  content: "const before = true;",
                },
                {
                  oldLineNumber: null,
                  newLineNumber: 42,
                  type: "add",
                  content: "const value = maybeNull.name;",
                },
              ],
            },
          },
        ],
      },
    ]);
  });

  it("drops malformed review attachments while keeping valid attachments", () => {
    const parsed = SendAgentMessageRequestSchema.parse({
      type: "send_agent_message_request",
      requestId: "req-bad-review",
      agentId: "agent-1",
      text: "Review",
      attachments: [
        {
          type: "review",
          mimeType: "application/ren-review",
          cwd: "/tmp/repo",
          mode: "uncommitted",
          comments: [
            {
              filePath: "src/index.ts",
              side: "new",
              lineNumber: "42",
              body: "This line number is malformed.",
              context: {
                hunkHeader: "@@ -40,3 +40,4 @@",
                targetLine: {
                  oldLineNumber: null,
                  newLineNumber: 42,
                  type: "add",
                  content: "const value = maybeNull.name;",
                },
                lines: [],
              },
            },
          ],
        },
        {
          type: "forge_issue",
          mimeType: "application/ren-forge-issue",
          forge: "github",
          number: 55,
          title: "Improve startup error details",
          url: "https://github.com/getpaseo/paseo/issues/55",
        },
      ],
    });

    expect(parsed.attachments).toEqual([
      {
        type: "forge_issue",
        mimeType: "application/ren-forge-issue",
        forge: "github",
        number: 55,
        title: "Improve startup error details",
        url: "https://github.com/getpaseo/paseo/issues/55",
      },
    ]);
  });

  it("keeps known attachments and drops unknown create-agent attachments", () => {
    const parsed = CreateAgentRequestMessageSchema.parse({
      type: "create_agent_request",
      requestId: "req-1",
      config: {
        provider: "codex",
        cwd: "/tmp/repo",
      },
      initialPrompt: "Review this PR",
      attachments: [
        {
          type: "forge_change_request",
          mimeType: "application/ren-forge-change-request",
          forge: "github",
          number: 123,
          title: "Fix race in worktree setup",
          url: "https://github.com/getpaseo/paseo/pull/123",
          body: "Body",
          baseRefName: "main",
          headRefName: "fix/worktree-race",
        },
        {
          type: "future_attachment",
          mimeType: "application/future",
          foo: "bar",
        },
      ],
    });

    expect(parsed.attachments).toEqual([
      {
        type: "forge_change_request",
        mimeType: "application/ren-forge-change-request",
        forge: "github",
        number: 123,
        title: "Fix race in worktree setup",
        url: "https://github.com/getpaseo/paseo/pull/123",
        body: "Body",
        baseRefName: "main",
        headRefName: "fix/worktree-race",
      },
    ]);
  });

  it("keeps known attachments and drops unknown send-message attachments", () => {
    const parsed = SendAgentMessageRequestSchema.parse({
      type: "send_agent_message_request",
      requestId: "req-2",
      agentId: "agent-1",
      text: "Review",
      attachments: [
        {
          type: "forge_issue",
          mimeType: "application/ren-forge-issue",
          forge: "github",
          number: 55,
          title: "Improve startup error details",
          url: "https://github.com/getpaseo/paseo/issues/55",
          body: "Body",
        },
        {
          type: "future_attachment",
          mimeType: "application/future",
          foo: "bar",
        },
      ],
    });

    expect(parsed.attachments).toEqual([
      {
        type: "forge_issue",
        mimeType: "application/ren-forge-issue",
        forge: "github",
        number: 55,
        title: "Improve startup error details",
        url: "https://github.com/getpaseo/paseo/issues/55",
        body: "Body",
      },
    ]);
  });

  it("keeps known text attachment context kinds and ignores future ones", () => {
    const parsed = SendAgentMessageRequestSchema.parse({
      type: "send_agent_message_request",
      requestId: "req-text-context",
      agentId: "agent-1",
      text: "Continue",
      attachments: [
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          title: "Chat history",
          text: "Earlier context",
        },
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "future_context",
          title: "Future context",
          text: "Future client hint",
        },
      ],
    });

    expect(parsed.attachments).toEqual([
      {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: "Earlier context",
      },
      {
        type: "text",
        mimeType: "text/plain",
        title: "Future context",
        text: "Future client hint",
      },
    ]);
  });

  it("preserves neutral external-resource presentation on text attachments", () => {
    const parsed = SendAgentMessageRequestSchema.parse({
      type: "send_agent_message_request",
      requestId: "req-external-resource",
      agentId: "agent-1",
      text: "Implement this",
      attachments: [
        {
          type: "text",
          mimeType: "text/plain",
          title: "ENG-123 Plugin attachments",
          text: "Linear issue ENG-123: Plugin attachments",
          externalResource: {
            provider: "linear",
            providerLabel: "Linear issue",
            resourceType: "issue",
            id: "issue-uuid",
            identifier: "ENG-123",
            title: "Plugin attachments",
            url: "https://linear.app/acme/issue/ENG-123/plugin-attachments",
          },
        },
      ],
    });

    expect(parsed.attachments).toEqual([
      {
        type: "text",
        mimeType: "text/plain",
        title: "ENG-123 Plugin attachments",
        text: "Linear issue ENG-123: Plugin attachments",
        externalResource: {
          provider: "linear",
          providerLabel: "Linear issue",
          resourceType: "issue",
          id: "issue-uuid",
          identifier: "ENG-123",
          title: "Plugin attachments",
          url: "https://linear.app/acme/issue/ENG-123/plugin-attachments",
        },
      },
    ]);
  });

  it("keeps known firstAgentContext attachments and drops unknown ones", () => {
    const parsed = WorkspaceCreateRequestSchema.parse({
      type: "workspace.create.request",
      requestId: "req-3",
      source: { kind: "worktree", cwd: "/tmp/repo" },
      firstAgentContext: {
        prompt: "Investigate flaky test",
        attachments: [
          {
            type: "forge_change_request",
            mimeType: "application/ren-forge-change-request",
            forge: "github",
            number: 99,
            title: "Fork-safe PR checkout",
            url: "https://github.com/getpaseo/paseo/pull/99",
          },
          {
            type: "future_attachment",
            mimeType: "application/future",
            foo: "bar",
          },
        ],
      },
    });

    expect(parsed.firstAgentContext?.attachments).toEqual([
      {
        type: "forge_change_request",
        mimeType: "application/ren-forge-change-request",
        forge: "github",
        number: 99,
        title: "Fork-safe PR checkout",
        url: "https://github.com/getpaseo/paseo/pull/99",
      },
    ]);
    expect(parsed.firstAgentContext?.prompt).toBe("Investigate flaky test");
  });

  it("preserves optional role='image' on uploaded_file attachments and stays wire-compatible with v0.1.91-v0.18.1 daemons", () => {
    const uploadedImageAttachment = {
      type: "uploaded_file" as const,
      id: "upload_abc",
      fileName: "photo.jpg",
      mimeType: "image/jpeg",
      size: 4096,
      path: "/home/user/.ren-daemon/uploads/upload_abc/photo.jpg",
      role: "image" as const,
    };

    const sendReq = SendAgentMessageRequestSchema.parse({
      type: "send_agent_message_request",
      requestId: "req-img",
      agentId: "agent-1",
      text: "Inspect this photo",
      attachments: [uploadedImageAttachment],
    });
    expect(sendReq.attachments).toEqual([uploadedImageAttachment]);

    const createReq = CreateAgentRequestMessageSchema.parse({
      type: "create_agent_request",
      requestId: "req-create-img",
      config: { provider: "claude", cwd: "/tmp/repo" },
      attachments: [uploadedImageAttachment],
    });
    expect(createReq.attachments).toEqual([uploadedImageAttachment]);

    const agentCreateReq = AgentCreateRequestSchema.parse({
      type: "agent.create.request",
      requestId: "req-agent-create-img",
      config: { provider: "claude", cwd: "/tmp/repo" },
      attachments: [uploadedImageAttachment],
    });
    expect(agentCreateReq.attachments).toEqual([uploadedImageAttachment]);

    const workspaceAgent = WorkspaceInitialAgentSchema.parse({
      config: { provider: "claude", cwd: "/tmp/repo" },
      attachments: [uploadedImageAttachment],
    });
    expect(workspaceAgent.attachments).toEqual([uploadedImageAttachment]);

    // Older daemons (v0.1.91 through v0.18.1) parse uploaded_file without the optional role field:
    // Zod strips only the unknown role hint and preserves the complete uploaded_file attachment.
    const legacyUploadedFileSchema = z.object({
      type: z.literal("uploaded_file"),
      id: z.string(),
      fileName: z.string(),
      mimeType: z.string(),
      size: z.number().int().nonnegative(),
      path: z.string(),
    });
    expect(legacyUploadedFileSchema.parse(sendReq.attachments?.[0])).toEqual({
      type: "uploaded_file",
      id: "upload_abc",
      fileName: "photo.jpg",
      mimeType: "image/jpeg",
      size: 4096,
      path: "/home/user/.ren-daemon/uploads/upload_abc/photo.jpg",
    });
  });

  it("preserves optional uploaded images on user_message timeline items and stays optional", () => {
    const uploadedImage = {
      id: "upload_abc",
      fileName: "photo.jpg",
      mimeType: "image/jpeg",
      size: 4096,
      path: "/home/user/.ren-daemon/uploads/upload_abc/photo.jpg",
    };

    const withImages = AgentTimelineItemPayloadSchema.parse({
      type: "user_message",
      text: "Look",
      messageId: "msg-1",
      clientMessageId: "client-1",
      images: [uploadedImage],
    });
    expect(withImages).toEqual({
      type: "user_message",
      text: "Look",
      messageId: "msg-1",
      clientMessageId: "client-1",
      images: [uploadedImage],
    });

    const withoutImages = AgentTimelineItemPayloadSchema.parse({
      type: "user_message",
      text: "Plain text",
    });
    expect(withoutImages).toEqual({
      type: "user_message",
      text: "Plain text",
    });
  });
});
