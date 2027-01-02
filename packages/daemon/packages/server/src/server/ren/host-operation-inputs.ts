import { AgentActiveTurnBehaviorSchema } from "@ren/protocol/messages";
import { z } from "zod";
import { AgentStatusEnum } from "../agent/mcp-shared.js";
import { RenToolInputError } from "../agent/tools/types.js";
import { AgentLabelsInputSchema } from "./label-keys.js";
import { messageFilesSchema } from "./message-files.js";

const name = z.string().trim().min(1);
const agent = z.strictObject({ agentId: name });
const required = "workspaceId is required when targeting a remote host";
const workspace = z.strictObject({ workspaceId: z.string(required).trim().min(1, required) });
const metadata = z.record(z.string(), z.json()).optional();
const list = z.strictObject({
  query: z.string().trim().optional(),
  cwd: name.optional(),
  includeBackground: z.boolean().default(false),
  limit: z.number().int().positive().max(100).default(20),
});
const positive = z.number().int().positive().optional();

function parser<T>(schema: z.ZodType<T>) {
  return (input: Record<string, unknown>): T => {
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new RenToolInputError(parsed.error.message, parsed.error.issues);
    return parsed.data;
  };
}

export const remoteInput = {
  agent: parser(agent),
  sendPrompt: parser(
    agent.extend({
      prompt: z.string(),
      files: messageFilesSchema,
      sessionMode: z.string().optional(),
      activeTurnBehavior: AgentActiveTurnBehaviorSchema.optional(),
    }),
  ),
  getActivity: parser(
    agent.extend({
      limit: positive,
      afterSeq: z.number().int().nonnegative().optional(),
      beforeSeq: positive,
      maxChars: positive,
    }),
  ),
  listAgents: parser(
    list.extend({
      workspaceId: name.optional(),
      statuses: z.array(AgentStatusEnum).optional(),
      labels: AgentLabelsInputSchema.optional(),
      includeArchived: z.boolean().default(false),
    }),
  ),
  listWorkspaces: parser(list.extend({ projectId: name.optional() })),
  inspectWorkspace: parser(workspace),
  archiveWorkspace: parser(workspace.extend({ force: z.boolean().default(false) })),
  updateWorkspace: parser(workspace.extend({ title: name.nullable().optional(), metadata })),
  createWorkspace: parser(
    z.strictObject({
      isolation: z.enum(["local", "worktree", "managed"]),
      path: z.string().min(1).optional(),
      projectId: name.optional(),
      title: name.optional(),
      background: z.boolean().optional(),
      mode: z.enum(["branch-off", "checkout-branch", "checkout-pr"]).optional(),
      worktreeSlug: name.optional(),
      branchName: name.optional(),
      baseBranch: name.optional(),
      branch: name.optional(),
      prNumber: positive,
      forge: name.optional(),
      reuseExisting: z.boolean().optional(),
      metadata,
    }),
  ),
};
