export const SYSTEM_ERROR_PREFIX = "[System Error]";

interface TurnFailure {
  lead: string;
  detail: string | null;
  code: string | null;
}

const CODE_RE = /^code: (\S+)$/;
const LEAD_RE = /^([^:.\n]{1,48}):\s+(\S[\s\S]*)$/;

export function parseTurnFailure(text: string | null | undefined): TurnFailure | null {
  const trimmed = text?.trim() ?? "";
  if (!trimmed.startsWith(SYSTEM_ERROR_PREFIX)) return null;
  let code: string | null = null;
  const paragraphs: string[] = [];
  for (const part of trimmed.slice(SYSTEM_ERROR_PREFIX.length).split(/\n\s*\n/)) {
    const paragraph = part.trim();
    const match: RegExpExecArray | null = code === null ? CODE_RE.exec(paragraph) : null;
    if (match) code = match[1];
    else if (paragraph) paragraphs.push(paragraph);
  }
  const [first = "Turn failed", ...rest] = paragraphs;
  const split = LEAD_RE.exec(first);
  const head = split ? split[2].charAt(0).toUpperCase() + split[2].slice(1) : null;
  const detail = [head, ...rest].filter(Boolean).join("\n\n");
  return { lead: split ? split[1] : first, detail: detail || null, code };
}
