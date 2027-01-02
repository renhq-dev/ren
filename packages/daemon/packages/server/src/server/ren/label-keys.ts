import { z } from "zod";

export const AGENT_LABEL_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function isValidAgentLabelKey(key: string): boolean {
  return AGENT_LABEL_KEY_PATTERN.test(key);
}

export function formatInvalidLabelKeyMessage(key: string): string {
  return `Invalid label key ${JSON.stringify(key)}: label keys must match ${AGENT_LABEL_KEY_PATTERN.source} (no quotes or whitespace). If your client quotes dotted keys, use underscores or hyphens instead (for example, "hh_role" or "hh-role").`;
}

export const AgentLabelsInputSchema = z
  .record(z.string(), z.string())
  .superRefine((labels, ctx) => {
    for (const key of Object.keys(labels)) {
      if (!isValidAgentLabelKey(key)) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: formatInvalidLabelKeyMessage(key),
        });
      }
    }
  });
