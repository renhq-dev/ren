import { isDiagnosticText } from "../errorText";
import { t } from "../i18n/runtime";

export const SYSTEM_ERROR_PREFIX = "[System Error]";

export interface TurnFailure {
  lead: string;
  detail: string | null;
  diagnostic: string | null;
  code: string | null;
}

export interface TimelineErrorCardContent {
  title: string;
  detail: string | null;
  diagnostic: string | null;
  code: string | null;
}

export type TurnFailureKind = "sign_in" | "api_key" | "generic";

const defaultErrorTitle = () => t("usage.turnFailure.defaultTitle");
const RAW_DEFAULT_ERROR_TITLE_RE = /^turn failed$/i;
const isDefaultErrorTitle = (text: string, fallbackTitle: string) =>
  RAW_DEFAULT_ERROR_TITLE_RE.test(text) || text.toLowerCase() === fallbackTitle.toLowerCase();
const CODE_RE = /^code: (\S+)$/;
const LEAD_RE = /^([^:.\n]{1,48}):\s+(\S[\s\S]*)$/;
const HEADING_PUNCTUATION_RE = /[.!?·•:]/;
const CLI_USAGE_CREDITS_RE = /\/usage-credits\b/i;
const TECHNICAL_DIAGNOSTIC_RE =
  /^(?:stderr|stdout|warning|error|fatal|panic|traceback|caused by)\s*:|^[{[]|\n/i;
const KNOWN_ERROR_TITLE_KEYS: Readonly<Record<string, "usage.turnFailure.rateLimit">> = {
  rate_limit: "usage.turnFailure.rateLimit",
  rate_limit_error: "usage.turnFailure.rateLimit",
};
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
    if (match?.[1] !== undefined) code = match[1];
    else if (paragraph) paragraphs.push(paragraph);
  }
  const [first = defaultErrorTitle(), ...rest] = paragraphs;
  const split = LEAD_RE.exec(first);
  const splitLead = split?.[1];
  const splitBody = split?.[2];
  const detail =
    splitBody !== undefined ? splitBody.charAt(0).toUpperCase() + splitBody.slice(1) : null;
  const diagnostic = rest.length > 0 ? rest.join("\n\n") : null;
  return { lead: splitLead ?? first, detail, diagnostic, code };
}

export function classifyTurnFailure(failure: TurnFailure | null | undefined): TurnFailureKind {
  if (!failure) return "generic";
  const code = failure.code?.trim() ?? "";
  const text = [failure.lead, failure.detail, failure.diagnostic].filter(Boolean).join("\n");
  if ((code && API_KEY_CODE_RE.test(code)) || API_KEY_TEXT_RE.test(text)) return "api_key";
  if ((code && AUTH_CODE_RE.test(code)) || AUTH_TEXT_RE.test(text)) return "sign_in";
  return "generic";
}

export function isSignInTurnFailure(failure: TurnFailure | null | undefined): boolean {
  return classifyTurnFailure(failure) === "sign_in";
}

export function formatTurnFailureDiagnostic(failure: TurnFailure): string {
  const head = failure.code ? `${failure.code}: ${failure.lead}` : failure.lead;
  return [head, failure.detail, failure.diagnostic].filter(Boolean).join("\n");
}

function stripCliUsageCredits(text: string): string {
  if (!CLI_USAGE_CREDITS_RE.test(text)) return text;
  const parts = text
    .split(/\s*[·•]\s*/)
    .map((part) => part.trim())
    .filter((part) => part && !CLI_USAGE_CREDITS_RE.test(part));
  return parts.length > 0 ? parts.join(" · ") : text;
}

function isShortHeading(text: string): boolean {
  return (
    text.length > 0 &&
    text.length <= 48 &&
    !text.includes("\n") &&
    !HEADING_PUNCTUATION_RE.test(text) &&
    !isDiagnosticText(text)
  );
}

function splitDetailAndDiagnostic(raw: string): {
  detail: string | null;
  diagnostic: string | null;
} {
  const paragraphs = raw
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  const [first, ...rest] = paragraphs;
  if (first === undefined) return { detail: null, diagnostic: null };
  if (TECHNICAL_DIAGNOSTIC_RE.test(first)) {
    return { detail: null, diagnostic: raw };
  }
  return {
    detail: stripCliUsageCredits(first),
    diagnostic: rest.length > 0 ? rest.join("\n\n") : null,
  };
}

function joinBlocks(first: string | null, second: string | null): string | null {
  return [first, second].filter(Boolean).join("\n\n") || null;
}

export function resolveTimelineErrorCard(input: {
  text: string;
  detail?: string | null | undefined;
  diagnostic?: string | null | undefined;
  code?: string | null | undefined;
}): TimelineErrorCardContent {
  const rawText = input.text.trim();
  const rawDetail = input.detail?.trim() || null;
  const rawDiagnostic = input.diagnostic?.trim() || null;
  const code = input.code?.trim() || null;
  const fallbackTitle = defaultErrorTitle();
  const codeTitleKey = code ? (KNOWN_ERROR_TITLE_KEYS[code.toLowerCase()] ?? null) : null;
  const codeTitle = codeTitleKey ? t(codeTitleKey) : null;

  if (!rawText) {
    const split = rawDetail
      ? splitDetailAndDiagnostic(rawDetail)
      : { detail: null, diagnostic: null };
    return {
      title: codeTitle ?? fallbackTitle,
      detail: split.detail,
      diagnostic: joinBlocks(split.diagnostic, rawDiagnostic),
      code,
    };
  }

  if (isShortHeading(rawText)) {
    const resolvedTitle = isDefaultErrorTitle(rawText, fallbackTitle)
      ? (codeTitle ?? fallbackTitle)
      : rawText;
    if (rawDetail) {
      const split = splitDetailAndDiagnostic(rawDetail);
      return {
        title: resolvedTitle,
        detail: split.detail,
        diagnostic: joinBlocks(split.diagnostic, rawDiagnostic),
        code,
      };
    }
    if (rawDiagnostic) {
      return { title: resolvedTitle, detail: null, diagnostic: rawDiagnostic, code };
    }
    return { title: resolvedTitle, detail: null, diagnostic: null, code };
  }

  const title = codeTitle ?? fallbackTitle;
  const cleanedLead = stripCliUsageCredits(rawText);
  const detail = cleanedLead.toLowerCase() === title.toLowerCase() ? null : cleanedLead;
  if (rawDetail || rawDiagnostic) {
    return {
      title,
      detail,
      diagnostic: joinBlocks(rawDetail, rawDiagnostic),
      code,
    };
  }
  if (rawText.includes("\n")) {
    return { title, ...splitDetailAndDiagnostic(rawText), code };
  }
  return {
    title,
    detail,
    diagnostic: null,
    code,
  };
}

export function resolveErrorBoxCard(text: string | undefined): TimelineErrorCardContent {
  const fallbackTitle = defaultErrorTitle();
  const trimmed = text?.trim() ?? "";
  if (!trimmed) {
    return { title: fallbackTitle, detail: null, diagnostic: null, code: null };
  }
  const paragraphs = trimmed
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (paragraphs.length === 1) {
    const [only] = paragraphs;
    if (only === undefined) {
      return { title: fallbackTitle, detail: null, diagnostic: null, code: null };
    }
    if (only.includes("\n")) {
      return { title: fallbackTitle, detail: null, diagnostic: only, code: null };
    }
    const cleaned = stripCliUsageCredits(only);
    return {
      title: fallbackTitle,
      detail: isDefaultErrorTitle(cleaned, fallbackTitle) ? null : cleaned,
      diagnostic: null,
      code: null,
    };
  }
  const [first, ...rest] = paragraphs;
  if (first === undefined) {
    return { title: fallbackTitle, detail: null, diagnostic: null, code: null };
  }
  if (TECHNICAL_DIAGNOSTIC_RE.test(first)) {
    return { title: fallbackTitle, detail: null, diagnostic: trimmed, code: null };
  }
  const cleanedFirst = stripCliUsageCredits(first);
  return {
    title: fallbackTitle,
    detail: isDefaultErrorTitle(cleanedFirst, fallbackTitle) ? null : cleanedFirst,
    diagnostic: rest.join("\n\n"),
    code: null,
  };
}
