import type { AgentAttachment, ForkSourceMetadata } from "@ren/protocol/messages";
import type { AgentPromptInput } from "../../agent/agent-sdk-types.js";
import { renderProviderPromptText } from "../../agent/provider-switch/handoff-context.js";

const LEADING_SLASH_TOKEN = /^\s*(\/[^\s/]+)(?=\s|$)/u;
const COMMAND_TOKEN_PATTERN = /^\/[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u;
const POSIX_ROOT_SEGMENTS = new Set([
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/home",
  "/lib",
  "/media",
  "/mnt",
  "/opt",
  "/private",
  "/proc",
  "/root",
  "/run",
  "/sbin",
  "/srv",
  "/sys",
  "/tmp",
  "/users",
  "/usr",
  "/var",
  "/volumes",
]);
const QUOTED_SLASH_COMMAND = /(?<=^|\s)\/(?!\u2060)(?=[^\s/]+(?:\s|$))/gu;
const ENVELOPE_TAG = /<(\/?(?:chat-history-summary|ren-message|handoff|context)(?=[\s/>]|$))/gi;
const WRAPPED_SUMMARY_OPEN = "<chat-history-summary>";
const WRAPPED_SUMMARY_CLOSE = "</chat-history-summary>";

export type TextAgentAttachment = Extract<AgentAttachment, { type: "text" }>;

type SlashPromptClassification =
  | { readonly kind: "ordinary" }
  | { readonly kind: "command"; readonly token: string }
  | { readonly kind: "ambiguous"; readonly token: string };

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

export function classifySlashPrompt(
  prompt: AgentPromptInput,
  knownCommands?: ReadonlySet<string>,
): SlashPromptClassification {
  const rendered = renderProviderPromptText(prompt);
  const match = LEADING_SLASH_TOKEN.exec(rendered);
  const token = match?.[1];
  if (!token) return { kind: "ordinary" };
  const normalized = token.toLowerCase();
  if (knownCommands && knownCommands.size > 0) {
    const bare = normalized.slice(1);
    if (knownCommands.has(token) || knownCommands.has(normalized) || knownCommands.has(bare)) {
      return { kind: "command", token: normalized };
    }
  }
  if (!COMMAND_TOKEN_PATTERN.test(token) || POSIX_ROOT_SEGMENTS.has(normalized)) {
    return { kind: "ambiguous", token: normalized };
  }
  return { kind: "command", token: normalized };
}

export function isSlashCommandPrompt(
  prompt: AgentPromptInput,
  knownCommands?: ReadonlySet<string>,
): boolean {
  return classifySlashPrompt(prompt, knownCommands).kind === "command";
}

export function formatInlineHandoffAttachment(
  text: string,
  options?: { readonly forkSource?: ForkSourceMetadata },
): TextAgentAttachment {
  return chatHistoryAttachment(quoteSlashCommands(escapeInlineEnvelope(text)), options?.forkSource);
}

export function chatHistoryAttachment(
  text: string,
  forkSource?: ForkSourceMetadata,
): TextAgentAttachment {
  return {
    type: "text",
    mimeType: "text/plain",
    contextKind: "chat_history",
    title: "Chat history",
    text,
    ...(forkSource ? { forkSource } : {}),
  };
}
