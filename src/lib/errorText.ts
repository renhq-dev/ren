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

const DIAGNOSTIC_MARKS: readonly RegExp[] = [
  /\bE[A-Z]{2,}[A-Z0-9_]*\b/,
  /\bHTTP \d{3}\b/,
  /\bWebSocket\b/,
  /(?:^|[\s"'`(=:])(?:~|\/[^\s/]+)\/[^\s/]/,
];

interface LegacySdkPattern {
  readonly pattern: RegExp;
  readonly opaque?: readonly number[];
}

interface LegacySdkSegment {
  readonly text: string;
  readonly opaque: boolean;
}

const LEGACY_SDK_PATTERNS: readonly LegacySdkPattern[] = [
  {
    pattern: /^(?:The )?(?:agent|workspace|provider) (?:not found|is not found)(?:: (.+))?$/di,
    opaque: [1],
  },
  {
    pattern: /^Agent (\S+) not found(?: in storage after (?:snapshot|detach))?$/di,
    opaque: [1],
  },
  {
    pattern: /^Agent not found (?:after update|in storage after detach): (.+)$/di,
    opaque: [1],
  },
  {
    pattern: /^No (?:agent|workspace|provider) found matching: (.+)$/di,
    opaque: [1],
  },
  {
    pattern: /^Unknown (?:agent )?(?:provider|agent|workspace)(?:: (.+)| '([^']+)')$/di,
    opaque: [1, 2],
  },
  {
    pattern:
      /^(?:The )?(?:agent|workspace|provider) is (?:archived|already archived|gone|not running|not live|running|already processing|unavailable)(?:: (.+))?$/di,
    opaque: [1],
  },
  {
    pattern:
      /^Agent (\S+) (?:is (?:running|already archived|currently running)|already has an active run|has no pending run|run (?:was canceled before its turn started|finished before starting))$/di,
    opaque: [1],
  },
  {
    pattern: /^Agent '([^']+)' has no managed session$/di,
    opaque: [1],
  },
  {
    pattern: /^Agent with id (\S+) already exists$/di,
    opaque: [1],
  },
  {
    pattern: /^Agent is no longer settled and read: (.+)$/di,
    opaque: [1],
  },
  { pattern: /^\d+ (?:agents|workspaces|providers) are still running$/di },
  { pattern: /^(?:The )?archived workspace has \d+ agents?$/di },
  { pattern: /^No (?:agents|workspaces|providers) matched$/di },
  { pattern: /^(?:Agents|Workspaces|Providers) failed to load$/di },
  {
    pattern:
      /^(?:Could not|Cannot|Can't|Failed to) (?:start|stop|create|delete|update|archive|detach|inspect|list|wait for) (?:an? )?(?:agent|workspace|provider)s?(?: ([^\s:]+))?(?:: (.+))?$/di,
    opaque: [1, 2],
  },
  {
    pattern: /^Cannot switch provider while agent (\S+) is running$/di,
    opaque: [1],
  },
  { pattern: /^Cannot rewind before the provider acknowledges the submitted prompt$/di },
  { pattern: /^(?:An? )?(?:agent|workspace|provider)(?: ID)? is required$/di },
  { pattern: /^Pick (?:an? )?(?:agent|workspace|provider)$/di },
  {
    pattern: /^(?:Plan|ACP) agent (?:failed|disconnected(?: \(([^)]+)\))?)$/di,
    opaque: [1],
  },
  { pattern: /^Agent store is busy$/di },
  { pattern: /^Agent storage (?:is not configured|unavailable)$/di },
  { pattern: /^Provider (?:start failed|config offline)$/di },
  {
    pattern:
      /^Provider (?:'([^']+)'|(\S+)) (?:is disabled|is not signed in|is not available(?:\. Please ensure the CLI is installed\.)?|does not support (?:importing sessions|MCP servers(.*)))$/di,
    opaque: [1, 2, 3],
  },
  {
    pattern:
      /^Provider '([^']+)' is not available\.(?: Reason: (.+?)\.)? Available providers: ([^.]+)\. Use one of those providers, or install\/configure '([^']+)'\.$/di,
    opaque: [1, 2, 3, 4],
  },
  {
    pattern: /^No client registered for provider '([^']+)'$/di,
    opaque: [1],
  },
  { pattern: /^Model unavailable for selected provider$/di },
  { pattern: /^Projectless workspaces require a newer client$/di },
  { pattern: /^Workspace is not a (?:ren worktree|Git checkout)$/di },
  {
    pattern:
      /^Workspace (\S+) (?:is not active or (?:has no available directory|does not exist)|has no available directory)$/di,
    opaque: [1],
  },
  { pattern: /^Invalid managed workspace id: (.+)$/di, opaque: [1] },
  { pattern: /^Unsupported (?:new )?workspace (?:kind|isolation): (.+)$/di, opaque: [1] },
  { pattern: /^Timed out (?:waiting for|force-interrupting) agent (\S+)$/di, opaque: [1] },
  {
    pattern:
      /^Update the (?:ren )?host to (?:inspect workspace archive warnings|view workspace setup details|use (?:background|projectless) workspaces\.?|use background agents\.?|see an agent's background work\.?|view or manage an agent's message queue\.?|send messages with (?:agent provenance|a qualified agent address)\.?|switch providers in an existing chat\.?|list terminals across workspaces\.?|use workspace terminals through the SDK\.?|use agent thinking updates\.?|run workspace setup\.?)$/di,
  },
  { pattern: /^Configure background on the workspace, not its initial agent\.?$/di },
  { pattern: /^Connect to a host before obtaining an agent address$/di },
  { pattern: /^Queued agent message was withdrawn$/di },
  { pattern: /^Run (`[^`\n]+`) in an agent$/di, opaque: [1] },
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
  | {
      readonly kind: "legacy_sdk";
      readonly segments: readonly LegacySdkSegment[];
      readonly rawMessage: string;
    }
  | { readonly kind: "diagnostic"; readonly text: string }
  | { readonly kind: "localized"; readonly text: string }
  | { readonly kind: "passthrough"; readonly text: string };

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

function matchLegacySdkSegments(text: string): readonly LegacySdkSegment[] | null {
  for (const { pattern, opaque } of LEGACY_SDK_PATTERNS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const ranges = (opaque ?? [])
      .map((index) => match.indices?.[index])
      .filter((range): range is [number, number] => range !== undefined && range[0] < range[1])
      .sort((a, b) => a[0] - b[0]);
    if (ranges.length === 0) return [{ text, opaque: false }];
    const segments: LegacySdkSegment[] = [];
    let cursor = 0;
    for (const [start, end] of ranges) {
      if (start > cursor) segments.push({ text: text.slice(cursor, start), opaque: false });
      segments.push({ text: text.slice(start, end), opaque: true });
      cursor = end;
    }
    if (cursor < text.length) segments.push({ text: text.slice(cursor), opaque: false });
    return segments;
  }
  return null;
}

function matchLegacySdk(text: string): readonly LegacySdkSegment[] | null {
  const direct = matchLegacySdkSegments(text);
  if (direct) return direct;
  const prefixMatch = REQUEST_FAILED_PREFIX.exec(text);
  if (!prefixMatch) return null;
  const prefix = prefixMatch[0];
  const inner = matchLegacySdkSegments(text.slice(prefix.length));
  return inner ? [{ text: prefix, opaque: true }, ...inner] : null;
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
  if (isDiagnosticText(text)) return { kind: "diagnostic", text };

  const legacyKey = matchLegacyPattern(text);
  if (legacyKey) return { kind: "legacy_pattern", key: legacyKey, rawMessage: text };

  const legacySdkSegments = matchLegacySdk(text);
  if (legacySdkSegments) {
    return { kind: "legacy_sdk", segments: legacySdkSegments, rawMessage: text };
  }

  return { kind: "passthrough", text };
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
  return text.replace(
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
}

function presentLegacySdk(segments: readonly LegacySdkSegment[], terms: ErrorTerms): string {
  return segments
    .map((segment) => (segment.opaque ? segment.text : rewriteEnglishSdkNouns(segment.text, terms)))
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
    case "legacy_sdk":
      return presentLegacySdk(classified.segments, options.terms ?? {});
    case "diagnostic":
    case "localized":
    case "passthrough":
      return classified.text;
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
