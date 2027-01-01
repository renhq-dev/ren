import { z } from "zod";
import { isSafeRecordKey } from "./records.js";
import { MAX_FOLDER_ID_LEN, MAX_FOLDER_NAME_LEN } from "./plugin-rpc-values.js";

export const SidebarFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const SidebarSortModeSchema = z.enum(["attention", "recent", "name"]);

export const NewThreadLocationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("workspace"),
    workspaceId: z.string(),
    projectId: z.string().nullable().exactOptional(),
    label: z.string().exactOptional(),
  }),
  z.object({
    kind: z.literal("worktree"),
    projectId: z.string(),
    label: z.string().exactOptional(),
    serverId: z.string().exactOptional(),
  }),
  z.object({
    kind: z.literal("directory"),
    projectId: z.string().nullable().exactOptional(),
    directoryPath: z.string(),
    label: z.string().exactOptional(),
    serverId: z.string().exactOptional(),
  }),
]);

export const HarnessDraftPrefSchema = z.object({
  modelId: z.string().exactOptional(),
  thinkingOptionId: z.string().nullable().exactOptional(),
  modeId: z.string().nullable().exactOptional(),
});

export const ProjectDefaultSchema = z.object({
  kind: z.literal("profile"),
  profileId: z.string(),
});

export const SidebarStateSchema = z.object({
  version: z.literal(1),
  rev: z.number(),
  folders: z.array(SidebarFolderSchema),
  agentFolders: z.record(z.string(), z.string()),
  pinnedIds: z.array(z.string()),
  unreadIds: z.array(z.string()),
  sortMode: SidebarSortModeSchema,
  recentDestinations: z.array(NewThreadLocationSchema),
  lastProvider: z.string().nullable(),
  providerPrefs: z.record(z.string(), HarnessDraftPrefSchema),
  usagePins: z.array(z.string()).exactOptional(),
  usageUnpinned: z.array(z.string()).exactOptional(),
  usageOrder: z.array(z.string()).exactOptional(),
  usageHidden: z.array(z.string()).exactOptional(),
  defaultProjectId: z.string().exactOptional(),
  projectLocationDefaults: z.record(z.string(), z.enum(["worktree", "main"])).exactOptional(),
  projectDefaults: z.record(z.string(), ProjectDefaultSchema).exactOptional(),
});

export const SidebarSaveInputSchema = SidebarStateSchema.partial().extend({
  rev: z.number(),
});

export const SidebarSaveResultSchema = z.object({
  saved: z.boolean(),
  state: SidebarStateSchema,
});

export const SidebarPeerIdSchema = z
  .string()
  .max(256)
  .regex(/^[\w-]+$/)
  .refine(isSafeRecordKey);
export const SidebarPoliciesSchema = z
  .record(SidebarPeerIdSchema, z.boolean())
  .refine((policies) => Object.keys(policies).length <= 256);
export const SidebarDelegationStatusSchema = z.object({
  inboundControllerId: SidebarPeerIdSchema.nullable(),
  inboundConnected: z.boolean(),
  controlledPeers: z.array(SidebarPeerIdSchema),
  peerPolicies: SidebarPoliciesSchema,
});

export const SidebarControllerSchema = z.object({
  controllerId: SidebarPeerIdSchema,
});

const SidebarThreadIdSchema = z
  .string()
  .max(512)
  .trim()
  .min(1)
  .refine((id) => {
    const parts = id.split(":");
    return parts.length <= 2 && parts.every(isSafeRecordKey);
  });
const SidebarFolderQuerySchema = z.string().max(256);

export const SidebarMutationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("organize"),
    threadId: SidebarThreadIdSchema,
    folder: SidebarFolderQuerySchema.nullable().optional(),
    pinned: z.boolean().optional(),
    unread: z.boolean().optional(),
    detached: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("folder"),
    action: z.enum(["create", "rename", "delete"]),
    name: z.string().max(256).optional(),
    folder: SidebarFolderQuerySchema.optional(),
  }),
]);

export const SidebarRequestSchema = z.object({
  requestId: z.uuid(),
  operation: SidebarMutationSchema.nullable(),
});

const SidebarReplyFolderIdSchema = z.string().max(MAX_FOLDER_ID_LEN);
const SidebarReplyFolderSchema = z.object({
  id: SidebarReplyFolderIdSchema,
  name: z.string().max(MAX_FOLDER_NAME_LEN),
});
const SidebarViewSchema = z.object({
  rev: z.number(),
  folders: z.array(SidebarReplyFolderSchema).max(1024),
  agentFolders: z
    .record(SidebarThreadIdSchema, SidebarReplyFolderIdSchema)
    .refine((entries) => Object.keys(entries).length <= 10000),
  pinnedIds: z.array(SidebarThreadIdSchema).max(10000),
  unreadIds: z.array(SidebarThreadIdSchema).max(10000),
});

export const SidebarReplySchema = z.object({
  requestId: z.uuid(),
  result: z.union([
    z.object({ error: z.string().max(8192) }),
    SidebarViewSchema,
    z.object({
      threadId: SidebarThreadIdSchema,
      folder: SidebarReplyFolderSchema.nullable(),
      pinned: z.boolean(),
      unread: z.boolean(),
      detached: z.boolean(),
      rev: z.number(),
    }),
    z.object({ folder: SidebarReplyFolderSchema, created: z.boolean(), rev: z.number() }),
    z.object({ folder: SidebarReplyFolderSchema, renamed: z.boolean(), rev: z.number() }),
    z.object({ deleted: SidebarReplyFolderSchema, removedThreads: z.number(), rev: z.number() }),
  ]),
});
