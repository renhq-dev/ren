import type { AgentAttachment } from "@ren/protocol/messages";
import type { AgentPromptInput } from "../../agent/agent-sdk-types.js";
import { renderProviderPromptText } from "../../agent/provider-switch/handoff-context.js";

const LEADING_SLASH_COMMAND = /^\s*\/[^\s/]+(?:\s|$)/u;
const QUOTED_SLASH_COMMAND = /(?<=^|\s)\/(?=[^\s/]+(?:\s|$))/gu;

export type TextAgentAttachment = Extract<AgentAttachment, { type: "text" }>;

export function quoteSlashCommands(text: string): string {
  return text.replace(QUOTED_SLASH_COMMAND, "/\u2060");
}

export function isSlashCommandPrompt(prompt: AgentPromptInput): boolean {
  const rendered = renderProviderPromptText(prompt);
  return LEADING_SLASH_COMMAND.test(rendered);
}

export function formatInlineHandoffAttachment(text: string): TextAgentAttachment {
  return {
    type: "text",
    mimeType: "text/plain",
    contextKind: "chat_history",
    title: "Chat history",
    text: quoteSlashCommands(text),
  };
}
