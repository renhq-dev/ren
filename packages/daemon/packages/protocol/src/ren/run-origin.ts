import { z } from "zod";
import { AgentProfileSchema } from "../agent-profile.js";

const Id = z.string().trim().min(1).max(256);
export const RemoteOwnerSchema = z.strictObject({
  originServerId: Id,
  originAgentId: Id,
});
export const RemoteOriginSchema = RemoteOwnerSchema.extend({
  config: z.object(
    AgentProfileSchema.pick({
      provider: true,
      model: true,
      modeId: true,
      thinkingOptionId: true,
      options: true,
      systemPrompt: true,
    }).shape,
  ),
  denyTools: z.boolean(),
});
export const RunFilesSchema = z.array(
  z.object({
    fileName: z.string().min(1),
    path: z.string().min(1),
    mimeType: z.string().min(1),
    size: z.number().int().nonnegative(),
  }),
);
export type RemoteOrigin = z.output<typeof RemoteOriginSchema>;
export type RemoteOwner = z.output<typeof RemoteOwnerSchema>;
export type RunFiles = z.output<typeof RunFilesSchema>;
