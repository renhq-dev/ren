export const SYSTEM_ERROR_PREFIX = "[System Error]";

export interface TurnFailure {
  lead: string;
  detail: string | null;
  code: string | null;
}

export type TurnFailureKind = "sign_in" | "api_key" | "generic";

const CODE_RE = /^code: (\S+)$/;
const LEAD_RE = /^([^:.\n]{1,48}):\s+(\S[\s\S]*)$/;
const API_KEY_CODE_RE = /^(?:invalid_api_key|api_key_invalid|api_key_rejected|api_key_expired)$/i;
const API_KEY_TEXT_RE =
  /\b(?:invalid\s+api[\s_-]?key|api[\s_-]?key\s+(?:is\s+)?(?:invalid|rejected|expired|revoked|not\s+valid)|incorrect\s+api[\s_-]?key)\b/i;
const AUTH_CODE_RE =
  /^(?:401|auth(?:entication)?(?:_error|_failed|_required)?|unauthenticated|unauthorized|not_authenticated|not_signed_in|reauthentication_?required|invalid_auth|login_required|oauth_expired|token_expired)$/i;
const AUTH_TEXT_RE =
  /\b(?:authentication\s+(?:failed|required|error)|reauthentication\s+required|not\s+(?:signed|logged)\s+in|please\s+(?:authenticate|sign\s+in|log\s+in)|sign\s+in\s+(?:again|to\s+continue|required)|log\s+in\s+(?:again|to\s+continue|required)|authenticate\s+(?:to\s+continue|using)|run\s+`?\/login`?|(?:oauth|auth(?:entication)?)\s+token\s+(?:expired|invalid|revoked)|invalid\s+(?:credentials|oauth\s+token)|unauthenticated|unauthorized|http\s+401)\b/i;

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

export function classifyTurnFailure(failure: TurnFailure | null | undefined): TurnFailureKind {
  if (!failure) return "generic";
  const code = failure.code?.trim() ?? "";
  const text = [failure.lead, failure.detail].filter(Boolean).join("\n");
  if ((code && API_KEY_CODE_RE.test(code)) || API_KEY_TEXT_RE.test(text)) return "api_key";
  if ((code && AUTH_CODE_RE.test(code)) || AUTH_TEXT_RE.test(text)) return "sign_in";
  return "generic";
}

export function isSignInTurnFailure(failure: TurnFailure | null | undefined): boolean {
  return classifyTurnFailure(failure) === "sign_in";
}

export function formatTurnFailureDiagnostic(failure: TurnFailure): string {
  const head = failure.code ? `${failure.code}: ${failure.lead}` : failure.lead;
  return [head, failure.detail].filter(Boolean).join("\n");
}
