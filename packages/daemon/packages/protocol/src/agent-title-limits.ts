export const MAX_EXPLICIT_AGENT_TITLE_CHARS = 200;
export const MAX_PROVISIONAL_AGENT_TITLE_CHARS = Math.min(60, MAX_EXPLICIT_AGENT_TITLE_CHARS);

const THREAD_LINK_MENTION_RE =
  /\[@?([^[\]\n]{1,201})\]\(thread:\/\/[\w-]+(?::[\w-]+)?\/?\)/gi;

export function deriveProvisionalAgentTitle(prompt: string): string | null {
  const firstContentLine = prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstContentLine) {
    return null;
  }
  const readable = firstContentLine.replace(THREAD_LINK_MENTION_RE, (full, rawLabel: string) => {
    const label = rawLabel.replace(/^@+/, "").trim();
    return label ? `@${label}` : full;
  });
  const normalized = readable.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return null;
  }
  const clamped = normalized.slice(0, MAX_PROVISIONAL_AGENT_TITLE_CHARS).trim();
  return clamped.length > 0 ? clamped : null;
}
