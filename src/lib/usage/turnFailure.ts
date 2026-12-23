export const SYSTEM_ERROR_PREFIX = "[System Error]";

export interface TurnFailure {
  lead: string;
  detail: string | null;
  code: string | null;
}

const CODE_RE = /^code: (\S+)$/;
const LEAD_RE = /^([^:.\n]{1,48}):\s+(\S[\s\S]*)$/;
const AUTH_CODE_RE =
  /^(?:401|auth(?:entication)?(?:_error|_failed|_required)?|unauthenticated|unauthorized|not_authenticated|not_signed_in|reauthentication_?required|invalid_api_key|invalid_auth|login_required|oauth_expired|token_expired)$/i;
const AUTH_TEXT_RE =
  /\b(?:authentication\s+(?:failed|required|error)|reauthentication\s+required|not\s+(?:signed|logged)\s+in|please\s+(?:authenticate|sign\s+in|log\s+in)|sign\s+in\s+(?:again|to\s+continue|required)|log\s+in\s+(?:again|to\s+continue|required)|authenticate\s+(?:to\s+continue|using)|run\s+`?\/login`?|(?:oauth|auth(?:entication)?)\s+token\s+(?:expired|invalid|revoked)|invalid\s+(?:api[\s_-]?key|credentials|oauth\s+token)|unauthenticated|unauthorized|http\s+401)\b/i;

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

export function isSignInTurnFailure(failure: TurnFailure | null | undefined): boolean {
  if (!failure) return false;
  if (failure.code && AUTH_CODE_RE.test(failure.code.trim())) return true;
  const text = [failure.lead, failure.detail].filter(Boolean).join("\n");
  return AUTH_TEXT_RE.test(text);
}

export function formatTurnFailureDiagnostic(failure: TurnFailure): string {
  const head = failure.code ? `${failure.code}: ${failure.lead}` : failure.lead;
  return [head, failure.detail].filter(Boolean).join("\n");
}
