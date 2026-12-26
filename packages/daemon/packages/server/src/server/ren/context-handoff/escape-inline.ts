import type { AgentAttachment } from "@ren/protocol/messages";
import type { AgentPromptInput } from "../../agent/agent-sdk-types.js";
import { renderProviderPromptText } from "../../agent/provider-switch/handoff-context.js";

const LEADING_SLASH_COMMAND = /^\s*\/[^\s/]+(?:\s|$)/u;
const QUOTED_SLASH_COMMAND = /(?<=^|\s)\/(?!\u2060)(?=[^\s/]+(?:\s|$))/gu;
const ENVELOPE_TAG = /<(\/?(?:chat-history-summary|ren-message|handoff|context)(?=[\s/>]|$))/gi;
const WRAPPED_SUMMARY_OPEN = "<chat-history-summary>";
const WRAPPED_SUMMARY_CLOSE = "</chat-history-summary>";

export type TextAgentAttachment = Extract<AgentAttachment, { type: "text" }>;

export function escapeEnvelopeTags(text: string): string {
  return text.replace(ENVELOPE_TAG, "&lt;$1");
}

function escapeInlineEnvelope(text: string): string {
  if (
    text.startsWith(WRAPPED_SUMMARY_OPEN) &&
    text.endsWith(WRAPPED_SUMMARY_CLOSE) &&
    text.length >= WRAPPED_SUMMARY_OPEN.length + WRAPPED_SUMMARY_CLOSE.length
  ) {
    const inner = text.slice(
      WRAPPED_SUMMARY_OPEN.length,
      text.length - WRAPPED_SUMMARY_CLOSE.length,
    );
    return `${WRAPPED_SUMMARY_OPEN}${escapeEnvelopeTags(inner)}${WRAPPED_SUMMARY_CLOSE}`;
  }
  return escapeEnvelopeTags(text);
}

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
    text: quoteSlashCommands(escapeInlineEnvelope(text)),
  };
}
