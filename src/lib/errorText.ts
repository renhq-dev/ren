import type { Translator } from "./i18n/messages.ts";
import {
  parseEdgeErrorCode,
  parseEdgeErrorParams,
  parseVoiceLiveErrorReason,
  type EdgeErrorCode,
  type EdgeErrorParams,
  type VoiceLiveErrorReason,
} from "./platform/edgeContract.ts";

let readActiveErrorTranslator: (() => Translator) | null = null;

export function registerErrorTranslatorReader(reader: () => Translator): void {
  readActiveErrorTranslator = reader;
}

type ErrorTerms = Record<string, string>;

const SDK_TERMS: ErrorTerms = {
  agent: "thread",
  agents: "threads",
  provider: "harness",
  providers: "harnesses",
  workspace: "location",
  workspaces: "locations",
};

const REQUEST_DETAILS = /(?:(?:^|\s+)(?:requestType|code)=\S*)+\s*$/;
const REQUEST_FAILED_PREFIX = /^Request failed:\s*/;
const SDK_NOUN = /(^|[^\w./~'’-])(?:(an?)(\s+))?(agents?|providers?|workspaces?)(?![\w/~-]|\.\w)/gi;
const CODE_SPAN_SPLIT = /(`[^`]+`)/g;
const NON_ENGLISH_TEXT_RE =
  /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|\p{Script=Cyrillic}|\p{Script=Arabic}|\p{Script=Devanagari}|\p{Mark}|[\u00c0-\u024f\u1e00-\u1eff\u00a1\u00bf]/u;
const PSEUDO_WRAPPED_RE = /^\[.*\]$/;
const ROMANCE_ELISION_RE = /(?:^|[\s(])(?:[cdjlmnst]|qu)['’][a-z]/i;
const NON_ENGLISH_LATIN_WORD_RE =
  /\b(?:der|das|dem|des|ein|eine|einen|einem|einer|ist|sind|nicht|kein|keine|wurde|kann|konnte|mit|von|und|oder|auf|aus|bei|fuer|ueber|introuvable|connecte|deconnecte|aucun|aucune|est|sont|pas|avec|pour|dans|sur|les|une|los|las|del|para|por|esta|estan|encontrado|disponible|nao|foi|sem|trovato|connesso|het|een|niet|gevonden)\b/i;
const ENGLISH_PROSE_RE =
  /\b(?:the|this|that|these|those|is|are|was|were|been|have|has|had|does|did|not|cannot|can't|could|couldn't|didn't|doesn't|isn't|aren't|wasn't|weren't|hasn't|haven't|won't|wouldn't|shouldn't|must|should|would|from|with|without|for|to|of|before|after|still|already|only|while|when|and|failed|found|required|unknown|invalid|missing|unsupported|unavailable|unreachable|unable|expected|requires|matched|running|archived|stopped|closed|finished|completed|waiting|exists|returned|pick|run)\b/i;

const DIAGNOSTIC_MARKS: readonly RegExp[] = [
  /\bE[A-Z]{2,}[A-Z0-9_]*\b/,
  /\bHTTP \d{3}\b/,
  /\bWebSocket\b/,
  /(?:^|[\s"'`(=:])(?:~|\/[^\s/]+)\/[^\s/]/,
];

const COMMAND_MARKS: readonly RegExp[] = [
  /^\s*command\s+(?:failed|exited)\b/i,
  /\bexit(?:ed)?\s+(?:with\s+)?(?:status|code)\s+\d+\b/i,
  /(?:^|[\s:("'`;|&])(?:git|pnpm|npm|yarn|bun|npx|cargo|docker|kubectl|ssh|curl|python3?|node|bash|zsh|sh|ren-daemon)\s+(?:--?[a-z0-9][\w-]*|[a-z][a-z0-9_-]*)(?:\s+\S+)*/i,
];

type KnownDaemonErrorCode =
  | "daemon_connection_lost"
  | "daemon_request_timeout"
  | "auth_failed"
  | "self_host";

const KNOWN_DAEMON_CODES: ReadonlyArray<readonly [RegExp, KnownDaemonErrorCode]> = [
  [/^DAEMON_CONNECTION_LOST$/, "daemon_connection_lost"],
  [/^DAEMON_REQUEST_TIMEOUT$/, "daemon_request_timeout"],
  [/^auth_failed$/, "auth_failed"],
  [/^self_host$/, "self_host"],
];

type LegacyPatternKey =
  | "errors.common.connectionLost"
  | "errors.common.hostOffline"
  | "errors.common.notConnected"
  | "errors.common.requestTimedOut"
  | "errors.common.timedOut";

const LEGACY_PATTERNS: ReadonlyArray<readonly [RegExp, LegacyPatternKey]> = [
  [/^Connection lost$/, "errors.common.connectionLost"],
  [/^Host is offline\.$/, "errors.common.hostOffline"],
  [/^Not connected$/, "errors.common.notConnected"],
  [/^Request timed out$/, "errors.common.requestTimedOut"],
  [/^Timed out$/, "errors.common.timedOut"],
];

export type ClassifiedError =
  | { readonly kind: "empty" }
  | {
      readonly kind: "edge";
      readonly code: EdgeErrorCode;
      readonly params?: EdgeErrorParams;
      readonly rawMessage: string;
    }
  | {
      readonly kind: "voice_live";
      readonly reason: VoiceLiveErrorReason;
      readonly params?: EdgeErrorParams;
      readonly rawMessage: string;
    }
  | {
      readonly kind: "daemon_code";
      readonly code: KnownDaemonErrorCode;
      readonly rawMessage: string;
    }
  | {
      readonly kind: "legacy_pattern";
      readonly key: LegacyPatternKey;
      readonly rawMessage: string;
    }
  | { readonly kind: "diagnostic"; readonly text: string }
  | { readonly kind: "localized"; readonly text: string }
  | { readonly kind: "untranslated_english"; readonly text: string };

export interface ClassifyErrorOptions {
  readonly stripRequestFailed?: boolean;
}

export interface ErrorTextOptions extends ClassifyErrorOptions {
  readonly fallback?: string;
  readonly terms?: ErrorTerms;
  readonly translator?: Translator;
}

export function isDiagnosticText(text: string): boolean {
  return DIAGNOSTIC_MARKS.some((mark) => mark.test(text));
}

function readable(text: unknown, stripRequestFailed: boolean): string {
  if (typeof text !== "string") return "";
  let clean = text.replace(REQUEST_DETAILS, "").replace(/\s+/g, " ").trim();
  if (stripRequestFailed) {
    clean = clean.replace(REQUEST_FAILED_PREFIX, "").trim();
  }
  return clean;
}

function extractRawText(err: unknown, stripRequestFailed: boolean): string {
  if (typeof err === "string") return readable(err, stripRequestFailed);
  if (!err || typeof err !== "object") {
    return typeof err === "number" ||
      typeof err === "boolean" ||
      typeof err === "bigint" ||
      typeof err === "symbol"
      ? readable(String(err), stripRequestFailed)
      : "";
  }
  const { userMessage, message, error } = err as {
    userMessage?: unknown;
    message?: unknown;
    error?: unknown;
  };
  return (
    readable(userMessage, stripRequestFailed) ||
    readable(message, stripRequestFailed) ||
    readable(error, stripRequestFailed)
  );
}

function parseKnownDaemonCode(value: unknown): KnownDaemonErrorCode | null {
  if (typeof value !== "string") return null;
  for (const [pattern, code] of KNOWN_DAEMON_CODES) {
    if (pattern.test(value)) return code;
  }
  return null;
}

function matchLegacyPattern(text: string): LegacyPatternKey | null {
  for (const [pattern, key] of LEGACY_PATTERNS) {
    if (pattern.test(text)) return key;
  }
  return null;
}

function isCommandText(text: string): boolean {
  return COMMAND_MARKS.some((mark) => mark.test(text));
}

function stripCodeSpans(text: string): string {
  return text.includes("`") ? text.replace(CODE_SPAN_SPLIT, " ") : text;
}

function looksLocalized(text: string): boolean {
  if (
    NON_ENGLISH_TEXT_RE.test(text) ||
    PSEUDO_WRAPPED_RE.test(text) ||
    ROMANCE_ELISION_RE.test(text)
  ) {
    return true;
  }
  const prose = stripCodeSpans(text);
  if (NON_ENGLISH_LATIN_WORD_RE.test(prose)) return true;
  return !ENGLISH_PROSE_RE.test(prose);
}

export function classifyError(err: unknown, options: ClassifyErrorOptions = {}): ClassifiedError {
  const stripRequestFailed = options.stripRequestFailed === true;
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    const rawMessage = extractRawText(err, stripRequestFailed);
    const voiceReason = parseVoiceLiveErrorReason(rec.reason);
    if (voiceReason) {
      const params = parseEdgeErrorParams(rec.params);
      return {
        kind: "voice_live",
        reason: voiceReason,
        ...(params ? { params } : {}),
        rawMessage,
      };
    }
    const edgeCode = parseEdgeErrorCode(rec.code);
    if (edgeCode) {
      const params = parseEdgeErrorParams(rec.params);
      return {
        kind: "edge",
        code: edgeCode,
        ...(params ? { params } : {}),
        rawMessage,
      };
    }
    const daemonCode = parseKnownDaemonCode(rec.code);
    if (daemonCode) {
      return { kind: "daemon_code", code: daemonCode, rawMessage };
    }
    if (rec.localized === true) {
      return rawMessage ? { kind: "localized", text: rawMessage } : { kind: "empty" };
    }
  }

  const text = extractRawText(err, stripRequestFailed);
  if (!text) return { kind: "empty" };
  if (isDiagnosticText(text) || isCommandText(text)) return { kind: "diagnostic", text };

  const legacyKey = matchLegacyPattern(text);
  if (legacyKey) return { kind: "legacy_pattern", key: legacyKey, rawMessage: text };

  if (looksLocalized(text)) return { kind: "localized", text };

  return { kind: "untranslated_english", text };
}

function presentEdgeError(code: EdgeErrorCode, translator: Translator): string {
  switch (code) {
    case "edge.bad_request":
      return translator.t("errors.edge.badRequest");
    case "edge.forbidden":
      return translator.t("errors.edge.forbidden");
    case "edge.internal_error":
      return translator.t("errors.edge.internalError");
    case "edge.invalid_request":
      return translator.t("errors.edge.invalidRequest");
    case "edge.invalid_token":
      return translator.t("errors.edge.invalidToken");
    case "edge.method_not_allowed":
      return translator.t("errors.edge.methodNotAllowed");
    case "edge.not_found":
      return translator.t("errors.edge.notFound");
    case "edge.open_local.failed":
      return translator.t("errors.edge.openLocalFailed");
    case "edge.open_local.invalid_request":
      return translator.t("errors.edge.openLocalInvalid");
    case "edge.open_local.launchable_file":
      return translator.t("errors.edge.openLocalLaunchable");
    case "edge.open_local.macos_only":
      return translator.t("errors.edge.openLocalMacosOnly");
    case "edge.open_local.path_not_absolute":
      return translator.t("errors.edge.openLocalPathNotAbsolute");
    case "edge.payload_too_large":
      return translator.t("errors.edge.payloadTooLarge");
    case "edge.range_not_satisfiable":
      return translator.t("errors.edge.rangeNotSatisfiable");
    case "edge.remote_access_failed":
      return translator.t("errors.edge.remoteAccessFailed");
    case "edge.remote_access_invalid":
      return translator.t("errors.edge.remoteAccessInvalid");
    case "edge.restart_unavailable":
      return translator.t("errors.edge.restartUnavailable");
    case "edge.unsupported_media_type":
      return translator.t("errors.edge.unsupportedMediaType");
    case "edge.voice_config_invalid":
      return translator.t("errors.edge.voiceConfigInvalid");
    case "edge.voice_config_save_failed":
      return translator.t("errors.edge.voiceConfigSaveFailed");
    case "edge.voice_test_failed":
      return translator.t("errors.edge.voiceTestFailed");
    case "edge.voice_test_invalid":
      return translator.t("errors.edge.voiceTestInvalid");
    default:
      return code satisfies never;
  }
}

function presentVoiceLiveError(
  reason: VoiceLiveErrorReason,
  params: EdgeErrorParams | undefined,
  translator: Translator,
  rawMessage: string,
): string {
  switch (reason) {
    case "voice.add_api_key_first":
      return translator.t("errors.voiceLive.addApiKeyFirst");
    case "voice.choose_gemini_first":
      return translator.t("errors.voiceLive.chooseGeminiFirst");
    case "voice.gemini_key_rejected":
      return translator.t("errors.voiceLive.geminiKeyRejected");
    case "voice.gemini_quota":
      return translator.t("errors.voiceLive.geminiQuota");
    case "voice.gemini_rate_limit":
      return translator.t("errors.voiceLive.geminiRateLimit");
    case "voice.gemini_slow":
      return translator.t("errors.voiceLive.geminiSlow");
    case "voice.gemini_timeout":
      return translator.t("errors.voiceLive.geminiTimeout");
    case "voice.gemini_unreachable":
      return translator.t("errors.voiceLive.geminiUnreachable");
    case "voice.model_cannot_stream": {
      const model = typeof params?.model === "string" ? params.model : "";
      const fallbackModel = typeof params?.fallbackModel === "string" ? params.fallbackModel : "";
      return model && fallbackModel
        ? translator.t("errors.voiceLive.modelCannotStream", { model, fallbackModel })
        : rawMessage || translator.t("errors.common.generic");
    }
    case "voice.model_cannot_stream_default": {
      const model = typeof params?.model === "string" ? params.model : "";
      return model
        ? translator.t("errors.voiceLive.modelCannotStreamDefault", { model })
        : rawMessage || translator.t("errors.common.generic");
    }
    case "voice.session_ended_code": {
      const closeCode =
        typeof params?.closeCode === "number" || typeof params?.closeCode === "string"
          ? String(params.closeCode)
          : "";
      return closeCode
        ? translator.t("errors.voiceLive.sessionEndedCode", { closeCode })
        : rawMessage || translator.t("errors.common.generic");
    }
    case "voice.session_ended_detail": {
      const detail = typeof params?.detail === "string" ? params.detail : "";
      return detail
        ? translator.t("errors.voiceLive.sessionEndedDetail", { detail })
        : rawMessage || translator.t("errors.common.generic");
    }
    case "voice.settings_read_failed":
      return translator.t("errors.voiceLive.settingsReadFailed");
    default:
      return reason satisfies never;
  }
}

function presentDaemonCode(code: KnownDaemonErrorCode, translator: Translator): string {
  switch (code) {
    case "daemon_connection_lost":
      return translator.t("errors.daemon.connectionLost");
    case "daemon_request_timeout":
      return translator.t("errors.daemon.requestTimeout");
    case "auth_failed":
      return translator.t("errors.daemon.authFailed");
    case "self_host":
      return translator.t("errors.daemon.selfHost");
    default:
      return code satisfies never;
  }
}

function matchCase(word: string, term: string): string {
  const head = term[0];
  return head && /^[A-Z]/.test(word) ? head.toUpperCase() + term.slice(1) : term;
}

function rewriteEnglishSdkNouns(text: string, terms: ErrorTerms): string {
  const names = { ...SDK_TERMS, ...terms };
  const rewriteSegment = (segment: string) =>
    segment.replace(
      SDK_NOUN,
      (
        _match,
        before: string,
        article: string | undefined = "",
        gap: string | undefined = "",
        word: string,
      ) => {
        const term = matchCase(word, names[word.toLowerCase()] ?? word);
        if (!article) return before + term;
        return before + matchCase(article, /^[aeiou]/i.test(term) ? "an" : "a") + gap + term;
      },
    );

  if (!text.includes("`")) return rewriteSegment(text);
  return text
    .split(CODE_SPAN_SPLIT)
    .map((part, index) => (index % 2 === 1 ? part : rewriteSegment(part)))
    .join("");
}

export function presentClassifiedError(
  classified: ClassifiedError,
  options: Omit<ErrorTextOptions, "stripRequestFailed"> = {},
): string {
  const active = options.translator ?? readActiveErrorTranslator?.() ?? null;
  switch (classified.kind) {
    case "empty":
      return options.fallback ?? active?.t("errors.common.generic") ?? "";
    case "edge":
      return active
        ? presentEdgeError(classified.code, active)
        : classified.rawMessage || (options.fallback ?? "");
    case "voice_live":
      return active
        ? presentVoiceLiveError(classified.reason, classified.params, active, classified.rawMessage)
        : classified.rawMessage || (options.fallback ?? "");
    case "daemon_code":
      return active
        ? presentDaemonCode(classified.code, active)
        : classified.rawMessage || (options.fallback ?? "");
    case "legacy_pattern":
      return active ? active.t(classified.key) : classified.rawMessage;
    case "diagnostic":
    case "localized":
      return classified.text;
    case "untranslated_english":
      return rewriteEnglishSdkNouns(classified.text, options.terms ?? {});
    default:
      return classified satisfies never;
  }
}

export function errorText(err: unknown, options: ErrorTextOptions = {}): string {
  const classified = classifyError(
    err,
    options.stripRequestFailed !== undefined
      ? { stripRequestFailed: options.stripRequestFailed }
      : {},
  );
  return presentClassifiedError(classified, options);
}
