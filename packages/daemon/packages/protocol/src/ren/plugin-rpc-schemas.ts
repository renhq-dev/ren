import {
  SwarmMessageSchema,
  SwarmMessagesInputSchema,
  SwarmMessagesSchema,
  SwarmNoteSchema,
  SwarmRunInputSchema,
  SwarmRunSchema,
} from "./swarm.js";
import {
  WorkflowHistoryInputSchema,
  WorkflowHistorySchema,
  WorkflowLaunchSchema,
  WorkflowRunInputSchema,
  WorkflowRunSchema,
  WorkflowTemplateSchema,
} from "./workflows.js";
import {
  BlockingWorkSchema,
  HostUpdateStateSchema,
  HostUpdateStatusSchema,
  HostUpdateTargetSchema,
  WorkerTargetSchema,
} from "./host-update.js";
import { z } from "zod";
import { API_KEY_HARNESSES, HARNESS_KEY_MODES } from "./credentials.js";
import { isInstructionKey, MAX_INSTRUCTIONS } from "./instructions.js";
import { END_REASONS, WAKE_EVENTS } from "./pr-watch.js";
import { isSafeRecordKey } from "./records.js";
import { MAX_FOLDER_ID_LEN, MAX_FOLDER_NAME_LEN } from "./sidebar.js";

export const EmptyRpcInputSchema = z.strictObject({});

export const AutoPickSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("model"), provider: z.string(), model: z.string() }),
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("loading") }),
  z.object({ kind: z.literal("not-installed") }),
]);

export const ApiKeyHarnessSchema = z.enum(API_KEY_HARNESSES);
export const HarnessKeyModeSchema = z.enum(HARNESS_KEY_MODES);

export const HarnessKeyViewSchema = z.object({
  hasKey: z.boolean(),
  hint: z.string().nullable(),
  mode: HarnessKeyModeSchema,
  keySince: z.string().nullable(),
});

export const HarnessKeyChangeSchema = HarnessKeyViewSchema.extend({
  changed: z.boolean(),
});

export const InstructionsScopeSchema = z.enum(["harness", "family", "model"]);

const InstructionKeySchema = z.string().refine(isInstructionKey);

export const InstructionsEntrySchema = z.object({
  text: z.string(),
  updatedAt: z.string(),
});

export const InstructionsFileSchema = z.object({
  harnesses: z.record(z.string(), InstructionsEntrySchema),
  families: z.record(z.string(), InstructionsEntrySchema),
  models: z.record(z.string(), InstructionsEntrySchema),
});

export const InstructionsChangeSchema = z.union(
  [
    z.object({
      scope: InstructionsScopeSchema,
      key: InstructionKeySchema,
      remove: z.literal(true),
    }),
    z.object({
      scope: InstructionsScopeSchema,
      key: InstructionKeySchema,
      text: z.string().max(MAX_INSTRUCTIONS),
    }),
  ],
  { error: "Invalid instructions change" },
);

export const AppliedOpenSchema = z.object({
  provider: z.string(),
  at: z.string(),
});

export const CheckStateSchema = z.enum([
  "pending",
  "success",
  "failure",
  "neutral",
  "skipped",
  "cancelled",
]);

export const PrStateSchema = z.enum(["open", "merged", "closed"]);
export const PrActivityTypeSchema = z.enum(["review", "review_comment", "comment"]);
export const WakeEventKindSchema = z.enum(WAKE_EVENTS);
export const EndReasonSchema = z.enum(END_REASONS);

const EventRefFields = {
  repo: z.string(),
  number: z.number(),
  title: z.string(),
};

export const TargetBriefSchema = z.object({
  name: z.string(),
  url: z.string().nullable(),
});

export const CheckBriefSchema = z.object({
  name: z.string(),
  url: z.string().nullable(),
  description: z.string().nullable(),
});

export const WakeEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("check_failed"),
    ...EventRefFields,
    headSha: z.string().nullable(),
    pending: z.number(),
    check: CheckBriefSchema,
  }),
  z.object({
    kind: z.literal("checks_finished"),
    ...EventRefFields,
    headSha: z.string().nullable(),
    passed: z.number(),
    failed: z.array(CheckBriefSchema),
    other: z.array(CheckBriefSchema.extend({ state: CheckStateSchema })),
  }),
  z.object({
    kind: z.literal("review_or_comment"),
    ...EventRefFields,
    author: z.string(),
    type: PrActivityTypeSchema,
    state: z.string().nullable(),
    path: z.string().nullable(),
    line: z.number().nullable(),
    url: z.string().nullable(),
    excerpt: z.string(),
  }),
  z.object({
    kind: z.literal("ready_to_merge"),
    ...EventRefFields,
    headSha: z.string().nullable(),
    mergeState: z.string(),
  }),
  z.object({
    kind: z.literal("conflicts"),
    ...EventRefFields,
    headSha: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("merged_or_closed"),
    ...EventRefFields,
    state: z.enum(["merged", "closed"]),
    mergeCommitSha: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("workflow_finished"),
    ...EventRefFields,
    workflow: z.string(),
    conclusion: z.string(),
    runId: z.number(),
    url: z.string().nullable(),
    sha: z.string(),
  }),
  z.object({
    kind: z.literal("after_merge"),
    ...EventRefFields,
    target: z.string(),
    sha: z.string(),
    finished: z.array(TargetBriefSchema),
    failed: z.array(TargetBriefSchema),
    missing: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("watch_error"),
    ...EventRefFields,
    message: z.string(),
  }),
]);

export const PrStatusSchema = z.object({
  url: z.string(),
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  state: PrStateSchema,
  isDraft: z.boolean(),
  headSha: z.string().nullable(),
  checks: z.object({
    total: z.number(),
    passed: z.number(),
    pending: z.number(),
    failed: z.array(CheckBriefSchema),
    other: z.number(),
    ignored: z.number(),
  }),
  reviewDecision: z.string().nullable(),
  comments: z.number(),
  mergeStateStatus: z.string().nullable(),
  mergeable: z.string().nullable(),
  autoMerge: z.boolean(),
  inMergeQueue: z.boolean(),
  workflowRun: z
    .object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      url: z.string().nullable(),
    })
    .nullable(),
  fetchedAt: z.string(),
  error: z.string().nullable(),
});

export const WakeViewSchema = z.object({
  seq: z.number(),
  messageId: z.string(),
  at: z.string(),
  events: z.array(WakeEventSchema),
  ending: EndReasonSchema.nullable(),
});

export const WatchedStatusSchema = PrStatusSchema.extend({
  watching: z.boolean(),
  afterMerge: z.array(z.string()).nullable(),
});

export const WatchViewSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  prs: z.array(z.string()),
  wakeOn: z.array(WakeEventKindSchema),
  workflow: z.string().nullable(),
  ignore: z.array(z.string()),
  startedAt: z.string(),
  status: z.enum(["active", "ended"]),
  endReason: EndReasonSchema.nullable(),
  endedAt: z.string().nullable(),
  endDetail: z.string().nullable(),
  statuses: z.array(WatchedStatusSchema),
  wakes: z.array(WakeViewSchema),
});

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

const SidebarPeerIdSchema = z
  .string()
  .max(256)
  .regex(/^[\w-]+$/)
  .refine(isSafeRecordKey);
export const SidebarPoliciesSchema = z
  .record(SidebarPeerIdSchema, z.boolean())
  .refine((policies) => Object.keys(policies).length <= 256);
const SidebarDelegationStatusSchema = z.object({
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

export const HostSkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  paths: z.array(z.string()),
  providers: z.array(z.string()),
  modelInvocable: z.boolean(),
  userInvocable: z.boolean(),
});

export const BuiltInSkillSchema = HostSkillSchema.extend({
  on: z.boolean(),
});

export const HostSkillsSchema = z.object({
  builtIn: z.array(BuiltInSkillSchema),
  personal: z.array(HostSkillSchema),
});

export const HostSkillsChangeSchema = z.object({
  skills: HostSkillsSchema,
  confirm: z.array(z.string()),
});

export const REN_PLUGIN_RPC_SCHEMAS = {
  "ren-host-update": {
    status: { input: z.strictObject({}), output: HostUpdateStatusSchema },
    "apply-now": { input: HostUpdateTargetSchema, output: HostUpdateStateSchema },
    "when-idle": { input: HostUpdateTargetSchema, output: HostUpdateStateSchema },
    cancel: { input: z.strictObject({}), output: HostUpdateStateSchema },
    work: {
      input: z.strictObject({ target: WorkerTargetSchema.optional() }),
      output: BlockingWorkSchema,
    },
  },
  "ren-swarm": {
    stop: { input: SwarmRunInputSchema, output: SwarmRunSchema },
    "post-note": { input: SwarmNoteSchema, output: SwarmMessageSchema },
    "get-messages": { input: SwarmMessagesInputSchema, output: SwarmMessagesSchema },
  },
  "ren-workflows": {
    stop: { input: WorkflowRunInputSchema, output: WorkflowRunSchema },
    resume: { input: WorkflowRunInputSchema, output: WorkflowLaunchSchema },
    "get-history": { input: WorkflowHistoryInputSchema, output: WorkflowHistorySchema },
    "list-templates": {
      input: z.object({ agentId: z.string().min(1) }),
      output: z.array(WorkflowTemplateSchema),
    },
  },
  "ren-pr-watch": {
    stop: {
      input: z.object({ watchId: z.string().min(1), pr: z.string().min(1).optional() }),
      output: WatchViewSchema.nullable(),
    },
  },
  "ren-auto-model": {
    auto: {
      input: EmptyRpcInputSchema,
      output: AutoPickSchema,
    },
  },
  "ren-skills": {
    list: {
      input: EmptyRpcInputSchema,
      output: HostSkillsSchema,
    },
    read: {
      input: z.object({ name: z.string().min(1) }),
      output: z.object({ body: z.string() }),
    },
    set: {
      input: z.object({
        names: z.array(z.string().min(1)).min(1).readonly(),
        on: z.boolean(),
        confirmed: z.array(z.string()).readonly(),
      }),
      output: HostSkillsChangeSchema,
    },
  },
  "ren-instructions": {
    get: {
      input: EmptyRpcInputSchema,
      output: InstructionsFileSchema,
    },
    update: {
      input: InstructionsChangeSchema,
      output: InstructionsFileSchema,
    },
    applied: {
      input: z.object({ threadId: z.string().min(1) }),
      output: AppliedOpenSchema.nullable(),
    },
  },
  "ren-sidebar": {
    "get-delegation-status": {
      input: EmptyRpcInputSchema,
      output: SidebarDelegationStatusSchema,
    },
    "release-controller": {
      input: SidebarControllerSchema,
      output: z.null(),
    },
    "set-peer-control": {
      input: z.object({ peerId: SidebarPeerIdSchema, enabled: z.boolean() }),
      output: z.null(),
    },
    reply: {
      input: SidebarReplySchema,
      output: z.null(),
    },
    save: {
      input: SidebarSaveInputSchema,
      output: SidebarSaveResultSchema,
    },
  },
  "ren-credentials": {
    view: {
      input: z.object({ harness: ApiKeyHarnessSchema }),
      output: HarnessKeyViewSchema,
    },
    save: {
      input: z.object({ harness: ApiKeyHarnessSchema, apiKey: z.string() }),
      output: HarnessKeyViewSchema,
    },
    remove: {
      input: z.object({ harness: ApiKeyHarnessSchema }),
      output: HarnessKeyChangeSchema,
    },
    mode: {
      input: z.object({ harness: ApiKeyHarnessSchema, mode: HarnessKeyModeSchema }),
      output: HarnessKeyChangeSchema,
    },
  },
} as const;
