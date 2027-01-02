import { z } from "zod";
import * as hostUpdate from "./host-update.js";
import * as swarm from "./swarm.js";
import { RemoteOriginSchema, RemoteOwnerSchema, RunFilesSchema } from "./run-origin.js";
import * as workflows from "./workflows.js";
import * as prWatch from "./pr-watch-schemas.js";
import * as autoModel from "./auto-model-schemas.js";
import * as skills from "./skills-schemas.js";
import * as instructions from "./instructions-schemas.js";
import * as sidebar from "./sidebar-schemas.js";
import * as credentials from "./credentials-schemas.js";
import type { AUTO_MODEL_PLUGIN_ID } from "./auto-model.js";
import type { SKILLS_PLUGIN_ID } from "./skills.js";
import type { PR_WATCH_PLUGIN_ID } from "./pr-watch.js";
import type { SIDEBAR_PLUGIN_ID } from "./sidebar.js";
import type { CREDENTIALS_PLUGIN_ID } from "./credentials.js";
import type { INSTRUCTIONS_PLUGIN_ID } from "./instructions.js";

export * from "./auto-model-schemas.js";
export * from "./skills-schemas.js";
export * from "./pr-watch-schemas.js";
export * from "./sidebar-schemas.js";
export * from "./credentials-schemas.js";
export * from "./instructions-schemas.js";

export const EmptyRpcInputSchema = z.strictObject({});

type RpcPluginId =
  | typeof hostUpdate.HOST_UPDATE_PLUGIN_ID
  | typeof swarm.SWARM_PLUGIN_ID
  | typeof workflows.WORKFLOWS_PLUGIN_ID
  | typeof PR_WATCH_PLUGIN_ID
  | typeof AUTO_MODEL_PLUGIN_ID
  | typeof SKILLS_PLUGIN_ID
  | typeof INSTRUCTIONS_PLUGIN_ID
  | typeof SIDEBAR_PLUGIN_ID
  | typeof CREDENTIALS_PLUGIN_ID;

const remoteLaunch = { origin: RemoteOriginSchema, files: RunFilesSchema.optional() };
const owner = { owner: RemoteOwnerSchema.optional() };
const workspaceId = z.string().trim().min(1).max(256);

export const REN_PLUGIN_RPC_SCHEMAS = {
  "ren-host-update": {
    status: { input: EmptyRpcInputSchema, output: hostUpdate.HostUpdateStatusSchema },
    "apply-now": {
      input: hostUpdate.HostUpdateTargetSchema,
      output: hostUpdate.HostUpdateStateSchema,
    },
    "when-idle": {
      input: hostUpdate.HostUpdateTargetSchema,
      output: hostUpdate.HostUpdateStateSchema,
    },
    cancel: { input: EmptyRpcInputSchema, output: hostUpdate.HostUpdateStateSchema },
    work: {
      input: z.strictObject({ target: hostUpdate.WorkerTargetSchema.optional() }),
      output: hostUpdate.BlockingWorkSchema,
    },
  },
  "ren-swarm": {
    start: {
      input: z.strictObject({
        ...remoteLaunch,
        input: swarm.SwarmStartSchema.extend({ workspaceId }),
      }),
      output: swarm.SwarmRunSchema.extend({ runId: z.string(), scratch: z.string() }),
    },
    status: {
      input: swarm.SwarmRunInputSchema.extend({ owner: RemoteOwnerSchema }),
      output: swarm.SwarmRunSchema,
    },
    summary: {
      input: swarm.SwarmRunInputSchema.extend({ owner: RemoteOwnerSchema }),
      output: swarm.SwarmRunSchema.extend({ elapsedSec: z.number() }),
    },
    stop: { input: swarm.SwarmRunInputSchema.extend(owner), output: swarm.SwarmRunSchema },
    "post-note": { input: swarm.SwarmNoteSchema.extend(owner), output: swarm.SwarmMessageSchema },
    "get-messages": {
      input: swarm.SwarmMessagesInputSchema.extend(owner),
      output: swarm.SwarmMessagesSchema,
    },
    "get-goal": { input: swarm.SwarmRunInputSchema.extend(owner), output: swarm.SwarmGoalSchema },
  },
  "ren-workflows": {
    launch: {
      input: z.strictObject({
        ...remoteLaunch,
        input: workflows.WorkflowLaunchInputSchema.extend({ workspaceId }),
      }),
      output: z.union([
        workflows.WorkflowLaunchSchema,
        workflows.WorkflowMetaSchema.extend({ valid: z.literal(true) }),
      ]),
    },
    status: {
      input: workflows.WorkflowRunInputSchema.extend({ owner: RemoteOwnerSchema }),
      output: workflows.WorkflowRunSchema,
    },
    list: {
      input: z.strictObject({
        owner: RemoteOwnerSchema,
        includeTemplates: z.boolean().optional(),
        workspaceId: workspaceId.optional(),
      }),
      output: workflows.WorkflowListSchema,
    },
    stop: {
      input: workflows.WorkflowRunInputSchema.extend(owner),
      output: workflows.WorkflowRunSchema,
    },
    resume: {
      input: workflows.WorkflowRunInputSchema.extend({
        remote: z
          .strictObject({ origin: RemoteOriginSchema, workspaceId: workspaceId.optional() })
          .optional(),
      }),
      output: workflows.WorkflowLaunchSchema,
    },
    "resume-remote": {
      input: workflows.WorkflowRunInputSchema.extend({
        serverId: RemoteOwnerSchema.shape.originServerId,
        agentId: RemoteOwnerSchema.shape.originAgentId,
      }),
      output: workflows.WorkflowLaunchSchema,
    },
    "get-history": {
      input: workflows.WorkflowHistoryInputSchema.extend(owner),
      output: workflows.WorkflowHistorySchema,
    },
    "list-templates": {
      input: z.object({ agentId: z.string().min(1) }),
      output: z.array(workflows.WorkflowTemplateSchema),
    },
  },
  "ren-pr-watch": {
    stop: {
      input: z.object({ watchId: z.string().min(1), pr: z.string().min(1).optional() }),
      output: prWatch.WatchViewSchema.nullable(),
    },
  },
  "ren-auto-model": {
    auto: { input: EmptyRpcInputSchema, output: autoModel.AutoPickSchema },
  },
  "ren-skills": {
    list: { input: EmptyRpcInputSchema, output: skills.HostSkillsSchema },
    read: { input: z.object({ name: z.string().min(1) }), output: z.object({ body: z.string() }) },
    set: {
      input: z.object({
        names: z.array(z.string().min(1)).min(1).readonly(),
        on: z.boolean(),
        confirmed: z.array(z.string()).readonly(),
      }),
      output: skills.HostSkillsChangeSchema,
    },
  },
  "ren-instructions": {
    get: { input: EmptyRpcInputSchema, output: instructions.InstructionsFileSchema },
    update: {
      input: instructions.InstructionsChangeSchema,
      output: instructions.InstructionsFileSchema,
    },
    applied: {
      input: z.object({ threadId: z.string().min(1) }),
      output: instructions.AppliedOpenSchema.nullable(),
    },
  },
  "ren-sidebar": {
    "get-delegation-status": {
      input: EmptyRpcInputSchema,
      output: sidebar.SidebarDelegationStatusSchema,
    },
    "release-controller": { input: sidebar.SidebarControllerSchema, output: z.null() },
    "set-peer-control": {
      input: z.object({ peerId: sidebar.SidebarPeerIdSchema, enabled: z.boolean() }),
      output: z.null(),
    },
    reply: { input: sidebar.SidebarReplySchema, output: z.null() },
    save: { input: sidebar.SidebarSaveInputSchema, output: sidebar.SidebarSaveResultSchema },
  },
  "ren-credentials": {
    view: {
      input: z.object({ harness: credentials.ApiKeyHarnessSchema }),
      output: credentials.HarnessKeyViewSchema,
    },
    save: {
      input: z.object({ harness: credentials.ApiKeyHarnessSchema, apiKey: z.string() }),
      output: credentials.HarnessKeyViewSchema,
    },
    remove: {
      input: z.object({ harness: credentials.ApiKeyHarnessSchema }),
      output: credentials.HarnessKeyChangeSchema,
    },
    mode: {
      input: z.object({
        harness: credentials.ApiKeyHarnessSchema,
        mode: credentials.HarnessKeyModeSchema,
      }),
      output: credentials.HarnessKeyChangeSchema,
    },
  },
} as const satisfies Record<RpcPluginId, unknown>;
