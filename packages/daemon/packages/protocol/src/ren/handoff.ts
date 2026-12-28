import { z } from "zod";
import { AgentMessageSchema } from "../agent-message.js";
import { isRecord } from "./records.js";

const optionalText = z.string().optional();
const detail = z.discriminatedUnion("type", [
  z.object({ type: z.literal("shell"), command: z.string() }),
  z.object({ type: z.literal(["read", "edit", "write"]), filePath: z.string() }),
  z.object({ type: z.literal("search"), query: optionalText }),
  z.object({ type: z.literal("fetch"), url: optionalText }),
  z.object({ type: z.literal("worktree_setup"), branchName: optionalText }),
  z.object({ type: z.literal("plain_text"), label: optionalText, text: optionalText }),
  z.object({ type: z.literal(["sub_agent", "plan", "unknown"]) }),
]);

const agentMessage = z.union([
  z.object({
    event: AgentMessageSchema.shape.event.extract(["message"]),
    sender: z.object({ id: z.string(), title: optionalText }),
    text: AgentMessageSchema.shape.text.optional(),
  }),
  z.custom((value) => isRecord(value) && value.event !== "message"),
]);

export const HandoffTimelineItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal(["user_message", "assistant_message", "reasoning"]),
    text: z.string(),
  }),
  z.object({
    type: z.literal("tool_call"),
    name: z.string(),
    status: z.string(),
    callId: optionalText,
    metadata: z.custom(isRecord).optional(),
    detail,
    mcp: z.object({ server: z.string(), tool: z.string() }).optional(),
    agentMessage: agentMessage.optional(),
  }),
  z.object({ type: z.literal("todo"), items: z.array(z.object({ text: z.string() })) }),
  z.object({ type: z.literal("notification"), level: z.string(), message: z.string() }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({ type: z.literal("compaction"), status: z.string() }),
  z.object({
    type: z.literal("provider_switch"),
    fromProvider: z.string(),
    toProvider: z.string(),
  }),
]);
