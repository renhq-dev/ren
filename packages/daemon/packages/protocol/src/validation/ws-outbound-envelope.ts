import {
  AgentSnapshotPayloadSchema,
  ProjectCheckoutLiteGitNonRenPayloadSchema,
  ProjectCheckoutLiteGitRenPayloadSchema,
  ProjectCheckoutLiteNotGitPayloadSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  WorkspaceDescriptorPayloadSchema,
} from "../messages.js";

export const sessionOutboundMessageOptions = SessionOutboundMessageSchema.options;
export const sessionInboundMessageOptions = SessionInboundMessageSchema.options;
export const agentSnapshotPayloadSchema = AgentSnapshotPayloadSchema;

// Legacy `.transform()` schemas whose wire defaults cannot be seen as `.default()` nodes alone.
// Keyed by schema identity so every message referencing them automatically inherits these rules.
export const legacySchemaTransformDefaults = new Map<unknown, Record<string, unknown>>([
  [ProjectCheckoutLiteNotGitPayloadSchema, { worktreeRoot: { k: "d", v: null } }],
  [ProjectCheckoutLiteGitNonRenPayloadSchema, { worktreeRoot: { k: "f", from: "cwd" } }],
  [ProjectCheckoutLiteGitRenPayloadSchema, { worktreeRoot: { k: "f", from: "cwd" } }],
  [
    WorkspaceDescriptorPayloadSchema,
    {
      statusEnteredAt: { k: "d", v: null },
      workspaceDirectory: { k: "f", from: "projectRootPath" },
    },
  ],
]);
