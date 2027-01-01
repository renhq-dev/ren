import { piAuthPath, readHarness, type StoreLookup } from "./stores.js";
import type { UsageInput } from "../shared/input.js";
import {
  assertNotRateLimited,
  decayRateLimit,
  RateLimitedError,
  recordRateLimit,
} from "./rate-limit.js";
import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  CLAUDE_ISOLATING_FLAGS,
  hashAccountKey,
  isWrapperLaunch,
  toneFromUsedPct,
  unavailable,
  usedPctOf,
  type UsageAccount,
  type UsageDiscoveryResult,
  type UsageDiscoveryUnresolved,
  type UsageScope,
  windowFromUsedPct,
  type UsageReport,
  type UsageWindow,
  type UsageDetail,
} from "@ren/plugin/server/usage";

const ApiNumberSchema = z.coerce.number().finite();

const execFileAsync = promisify(execFile);
const CLAUDE_KEYCHAIN_TIMEOUT_MS = 2_000;
const CLAUDE_OAUTH_BETA = "oauth-2025-04-20";
const CLAUDE_KEYCHAIN_SERVICE = "Claude Code-credentials";

const ClaudeCredentialsSchema = z.object({
  claudeAiOauth: z
    .object({
      accessToken: z.string().optional(),
      expiresAt: z.number().optional(),
      refreshToken: z.string().optional(),
      subscriptionType: z.string().optional(),
      rateLimitTier: z.string().optional(),
      accountUuid: z.string().min(1).optional(),
      organizationUuid: z.string().min(1).optional(),
    })
    .optional(),
});

const ClaudeUsageWindowSchema = z.object({
  utilization: ApiNumberSchema,
  resets_at: z.string().nullish(),
});

// Model- and surface-scoped weekly limits live in a `limits[]` array rather than a
// top-level `seven_day_<model>` key. Entries are validated one at a time (see
// scopedLimitsFromResponse) so a single malformed or newly-shaped entry cannot take down
// the windows that already parsed from the top-level keys.
const ClaudeScopeLabelSchema = z
  .object({ id: z.string().nullish(), display_name: z.string().nullish() })
  .nullish();

const ClaudeLimitSchema = z.object({
  kind: z.string(),
  percent: ApiNumberSchema.nullish(),
  resets_at: z.string().nullish(),
  scope: z.object({ model: ClaudeScopeLabelSchema, surface: ClaudeScopeLabelSchema }).nullish(),
});

const ClaudeUsageResponseSchema = z.object({
  five_hour: ClaudeUsageWindowSchema.nullish(),
  seven_day: ClaudeUsageWindowSchema.nullish(),
  seven_day_opus: ClaudeUsageWindowSchema.nullish(),
  seven_day_omelette: ClaudeUsageWindowSchema.nullish(),
  // Deliberately permissive: an additive section must never regress the top-level
  // windows, so shape validation happens per entry rather than here.
  limits: z.array(z.unknown()).nullish(),
  extra_usage: z
    .object({
      is_enabled: z.boolean().optional(),
      monthly_limit: ApiNumberSchema.nullish(),
      used_credits: ApiNumberSchema.nullish(),
      currency: z.string().nullish(),
    })
    .nullish(),
});

const ClaudeProfileResponseSchema = z.object({
  account: z.object({
    uuid: z.string().min(1),
    email: z.string().optional(),
  }),
  organization: z.object({
    uuid: z.string().min(1),
    organization_type: z.string().nullish(),
    rate_limit_tier: z.string().nullish(),
    plan_display_name: z.string().nullish(),
  }),
});

type ClaudeCredentials = z.infer<typeof ClaudeCredentialsSchema>;
type ClaudeUsageResponse = z.infer<typeof ClaudeUsageResponseSchema>;
type ClaudeLimit = z.infer<typeof ClaudeLimitSchema>;

const SCOPED_WEEKLY_KIND = "weekly_scoped";
const CLAUDE_PLAN_PREFIX = "claude_";
const RATE_LIMIT_MULTIPLIER = /^\d+x$/i;

interface ClaudeCredentialRecord {
  expires?: number;
  oauth: { accessToken: string } & NonNullable<ClaudeCredentials["claudeAiOauth"]>;
}

function subscriptionTypeFromOrganization(
  organizationType: string | null | undefined,
): string | undefined {
  const trimmed = organizationType?.trim();
  if (!trimmed?.startsWith(CLAUDE_PLAN_PREFIX)) return undefined;
  return trimmed.slice(CLAUDE_PLAN_PREFIX.length) || undefined;
}

function buildClaudePlan(
  subscriptionType: string | undefined,
  rateLimitTier: string | null | undefined,
): string | null {
  if (!subscriptionType) return null;
  const label = subscriptionType.charAt(0).toUpperCase() + subscriptionType.slice(1);
  const tier = rateLimitTier?.split("_").pop();
  return tier && RATE_LIMIT_MULTIPLIER.test(tier) ? `${label} ${tier}` : label;
}

function resolvePlanLabel(
  profile: ClaudeAccountIdentity | undefined,
  oauth: ClaudeCredentialRecord["oauth"],
): string | undefined {
  return profile?.plan ?? buildClaudePlan(oauth.subscriptionType, oauth.rateLimitTier) ?? undefined;
}

/**
 * A weekly limit scoped to one model or one surface, normalized away from whichever
 * shape of the response described it.
 *
 * The API describes the same limit two ways during the migration: a legacy top-level
 * `seven_day_<model>` key, and an entry in `limits[]`. Everything downstream works on
 * this one representation so the two shapes are reconciled exactly once, in
 * `reconcileScopedLimits`, rather than at each place a window is built.
 */
interface ScopedLimit {
  dimension: "model" | "surface";
  /** The API's own identifier. Null on every response observed so far. */
  id: string | null;
  /** Display name, or the id when the API sends no display name. */
  name: string;
  usedPct: number | null;
  resetsAt: string | null;
}

// Windows that describe no particular model or surface.
const UNSCOPED_WINDOWS: ReadonlyArray<{
  field: "five_hour" | "seven_day";
  id: string;
  label: string;
  shortLabel: string;
  summary: boolean;
}> = [
  { field: "five_hour", id: "five_hour", label: "Session", shortLabel: "5h", summary: true },
  { field: "seven_day", id: "weekly", label: "Weekly", shortLabel: "wk", summary: true },
];

// Scoped windows from before `limits[]` existed. Declaring the dimension here is what
// stops a *surface* named "Omelette" from being mistaken for the legacy Omelette *model*
// window: these keys are model-scoped by definition.
const LEGACY_SCOPED_WINDOWS: ReadonlyArray<{
  field: "seven_day_opus" | "seven_day_omelette";
  name: string;
}> = [
  { field: "seven_day_opus", name: "Opus" },
  { field: "seven_day_omelette", name: "Omelette" },
];

/** Fold a name down to the characters an id is allowed to carry. */
function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Whether two descriptions denote the same limit. This is the single definition of
 * identity for scoped limits; nothing else may compare them, and in particular nothing
 * may compare display labels, which are presentation rather than identity.
 *
 * - Different dimensions are never the same limit, so a surface and a model sharing a
 *   name stay apart.
 * - When both sides carry the API's own id, that id decides, so `fable-pro` and
 *   `fable_pro` stay apart.
 * - Otherwise fall back to the normalized name, which is the only link available between
 *   a legacy key (never has an id) and its `limits[]` counterpart.
 */
function isSameLimit(a: ScopedLimit, b: ScopedLimit): boolean {
  if (a.dimension !== b.dimension) return false;
  if (a.id && b.id) return a.id === b.id;
  return normalizeName(a.name) === normalizeName(b.name);
}

/**
 * Merge the legacy and `limits[]` descriptions into one limit per identity.
 *
 * A `limits[]` entry wins on identity because that is the representation the API is
 * migrating towards, so a limit keeps the same window id whichever shape carried it.
 * Its values are nullable though, so each field falls back to the legacy twin instead of
 * discarding a number the response did contain.
 */
function reconcileScopedLimits(
  legacy: ScopedLimit[],
  fromLimitsArray: ScopedLimit[],
): ScopedLimit[] {
  const reconciled = [...legacy];
  for (const limit of fromLimitsArray) {
    const index = reconciled.findIndex((candidate) => isSameLimit(candidate, limit));
    if (index === -1) {
      reconciled.push(limit);
      continue;
    }
    const twin = reconciled[index];
    reconciled[index] = {
      ...limit,
      usedPct: limit.usedPct ?? twin?.usedPct ?? null,
      resetsAt: limit.resetsAt ?? twin?.resetsAt ?? null,
    };
  }
  return reconciled;
}

function scopedLimitFromLegacy(
  spec: (typeof LEGACY_SCOPED_WINDOWS)[number],
  window: z.infer<typeof ClaudeUsageWindowSchema>,
): ScopedLimit {
  return {
    dimension: "model",
    id: null,
    name: spec.name,
    usedPct: window.utilization,
    resetsAt: window.resets_at ?? null,
  };
}

/** The scope of a `limits[]` entry, or null when it names nothing renderable. */
function scopedLimitFromEntry(limit: ClaudeLimit): ScopedLimit | null {
  for (const dimension of ["model", "surface"] as const) {
    const entry = limit.scope?.[dimension];
    const id = entry?.id?.trim() || null;
    const name = entry?.display_name?.trim() || id;
    if (name) {
      return {
        dimension,
        id,
        name,
        usedPct: limit.percent ?? null,
        resetsAt: limit.resets_at ?? null,
      };
    }
  }
  return null;
}

// The client uses window ids as React keys, so they must be stable across refreshes and
// unique within a response. An API-supplied id is already an identifier and is used
// verbatim (ids elsewhere carry punctuation too, e.g. MiniMax's `interval_MiniMax-M2.7`);
// only a name fallback is normalized. Normalizing an id would collapse `fable-pro` and
// `fable_pro` into one window.
function scopedWindowId(limit: ScopedLimit): string {
  return `weekly_${limit.dimension}_${limit.id ?? normalizeName(limit.name)}`;
}

// Backstop for the one residual case identity cannot rule out: an entry whose verbatim id
// equals another entry's normalized name. Suffix rather than drop, because a missing bar
// is the bug this change exists to fix.
function uniqueWindowId(candidate: string, taken: Set<string>): string {
  if (!taken.has(candidate)) return candidate;
  for (let suffix = 2; ; suffix += 1) {
    const next = `${candidate}_${suffix}`;
    if (!taken.has(next)) return next;
  }
}

function legacyScopedLimits(resp: ClaudeUsageResponse): ScopedLimit[] {
  const limits: ScopedLimit[] = [];
  for (const spec of LEGACY_SCOPED_WINDOWS) {
    const window = resp[spec.field];
    if (window) limits.push(scopedLimitFromLegacy(spec, window));
  }
  return limits;
}

function unscopedWindows(resp: ClaudeUsageResponse): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const spec of UNSCOPED_WINDOWS) {
    const window = resp[spec.field];
    if (!window) continue;
    windows.push(
      windowFromUsedPct({
        id: spec.id,
        label: spec.label,
        shortLabel: spec.shortLabel,
        summary: spec.summary,
        utilizationPct: window.utilization,
        durationSeconds: spec.field === "five_hour" ? 5 * 3600 : 7 * 86400,
        resetsAt: window.resets_at ?? null,
        tone: toneFromUsedPct(window.utilization),
      }),
    );
  }
  return windows;
}

function scopedWindows(limits: ScopedLimit[]): UsageWindow[] {
  const taken = new Set<string>();
  return limits.map((limit) => {
    const id = uniqueWindowId(scopedWindowId(limit), taken);
    taken.add(id);
    // Emitted even at 0% and inactive: a zero bar answers "how much of this model have I
    // used", and the bar must not come and go between refreshes.
    return windowFromUsedPct({
      id,
      label: `Weekly \u00b7 ${limit.name}`,
      shortLabel: `wk ${limit.name}`,
      utilizationPct: limit.usedPct,
      durationSeconds: 7 * 86400,
      resetsAt: limit.resetsAt,
      tone: toneFromUsedPct(limit.usedPct),
    });
  });
}

type ClaudeKeychainCommandRunner = (args: string[]) => Promise<string | null>;
type SecurityCommandExec = (
  file: string,
  args: string[],
  options: { timeout: number },
) => Promise<{ stdout: string }>;

const HEX_KEYCHAIN_PATTERN = /^(?:[0-9a-fA-F]{2})+$/;

// Keep this in sync with Claude Code's Keychain account derivation.
const CLAUDE_KEYCHAIN_ACCOUNT_PATTERN = /^[a-zA-Z0-9._-]+$/;
const CLAUDE_KEYCHAIN_FALLBACK_ACCOUNT = "claude-code-user";

export function claudeKeychainAccount(
  user: string = process.env["USER"] || userInfo().username,
): string {
  return CLAUDE_KEYCHAIN_ACCOUNT_PATTERN.test(user) ? user : CLAUDE_KEYCHAIN_FALLBACK_ACCOUNT;
}

function decodeStoredJson(raw: string): { text: string; encoded: "hex" | "text" } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) return { text: trimmed, encoded: "text" };
  if (!HEX_KEYCHAIN_PATTERN.test(trimmed)) return { text: trimmed, encoded: "text" };
  try {
    const decoded = Buffer.from(trimmed, "hex").toString("utf8").trim();
    return decoded.startsWith("{")
      ? { text: decoded, encoded: "hex" }
      : { text: trimmed, encoded: "text" };
  } catch {
    return { text: trimmed, encoded: "text" };
  }
}

function securityErrorDetails(error: unknown): {
  code: number | string | null;
  signal: string | null;
  timedOut: boolean;
} {
  if (!error || typeof error !== "object") {
    return { code: null, signal: null, timedOut: false };
  }
  const candidate = error as { code?: unknown; signal?: unknown; killed?: unknown };
  const code =
    typeof candidate.code === "number" || typeof candidate.code === "string"
      ? candidate.code
      : null;
  const signal = typeof candidate.signal === "string" ? candidate.signal : null;
  const timedOut = candidate.killed === true;
  return { code, signal, timedOut };
}

type KeychainInspectOutcome =
  | { status: "ok"; stdout: string }
  | { status: "missing" }
  | { status: "error" };

type ClaudeKeychainInspectRunner = (args: string[]) => Promise<KeychainInspectOutcome>;

async function inspectSecurityCommand(
  args: string[],
  exec: SecurityCommandExec = execFileAsync,
): Promise<KeychainInspectOutcome> {
  try {
    const { stdout } = await exec("/usr/bin/security", args, {
      timeout: CLAUDE_KEYCHAIN_TIMEOUT_MS,
    });
    const trimmed = stdout.trim();
    return trimmed ? { status: "ok", stdout: trimmed } : { status: "missing" };
  } catch (error) {
    const details = securityErrorDetails(error);
    if (details.code === 44 && !details.timedOut) return { status: "missing" };
    const serviceIndex = args.indexOf("-s");
    const service = serviceIndex >= 0 ? args[serviceIndex + 1] : undefined;
    console.warn(
      {
        service,
        code: details.code,
        signal: details.signal,
        timedOut: details.timedOut,
      },
      "Claude Keychain lookup failed",
    );
    return { status: "error" };
  }
}

export async function runSecurityCommand(
  args: string[],
  exec: SecurityCommandExec = execFileAsync,
): Promise<string | null> {
  const result = await inspectSecurityCommand(args, exec);
  return result.status === "ok" ? result.stdout : null;
}

type KeychainCredentialOutcome =
  | { status: "ok"; data: unknown }
  | { status: "missing" }
  | { status: "error" };

async function inspectClaudeKeychainCredentials(
  run: ClaudeKeychainInspectRunner = inspectSecurityCommand,
  account: string = claudeKeychainAccount(),
  service: string = CLAUDE_KEYCHAIN_SERVICE,
): Promise<KeychainCredentialOutcome> {
  const lookups = [
    ["find-generic-password", "-a", account, "-w", "-s", service],
    ["find-generic-password", "-w", "-s", service],
  ];

  let sawError = false;
  for (const args of lookups) {
    const outcome = await run(args);
    if (outcome.status === "error") {
      sawError = true;
      continue;
    }
    if (outcome.status === "missing") continue;
    const raw = outcome.stdout;
    const decoded = decodeStoredJson(raw);
    let parsed: unknown;
    try {
      parsed = JSON.parse(decoded.text);
    } catch {
      console.warn(
        {
          service,
          bytes: Buffer.byteLength(raw, "utf8"),
          encoded: decoded.encoded,
          reason: "invalid_json",
        },
        "Claude Keychain payload could not be parsed",
      );
      sawError = true;
      continue;
    }
    const creds = ClaudeCredentialsSchema.safeParse(parsed);
    if (creds.success && creds.data.claudeAiOauth?.accessToken) {
      return { status: "ok", data: parsed };
    }
    sawError = true;
  }
  return sawError ? { status: "error" } : { status: "missing" };
}

/** Read Claude Code's account-specific Keychain item, then try the legacy lookup. */
export async function readClaudeKeychainCredentials(
  run: ClaudeKeychainCommandRunner = runSecurityCommand,
  account: string = claudeKeychainAccount(),
  service: string = CLAUDE_KEYCHAIN_SERVICE,
): Promise<unknown | null> {
  const outcome = await inspectClaudeKeychainCredentials(
    async (args) => {
      const raw = await run(args);
      return raw ? { status: "ok", stdout: raw } : { status: "missing" };
    },
    account,
    service,
  );
  return outcome.status === "ok" ? outcome.data : null;
}

interface ClaudeCredentialLookup extends StoreLookup {
  readKeychainCredentials?: (service: string, account: string) => Promise<unknown | null>;
  inspectKeychain?: (service: string, account: string) => Promise<KeychainCredentialOutcome>;
  claudeHome?: string;
  random?: () => number;
}

function claudeCredentialPath(lookup: ClaudeCredentialLookup): string {
  const home = lookup.home ?? homedir();
  const env = lookup.env ?? process.env;
  const claudeHome = lookup.claudeHome ?? env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
  return join(claudeHome, ".credentials.json");
}

async function inspectKeychainCredentialRecord(
  lookup: ClaudeCredentialLookup,
  route = claudeKeychainRoute(lookup),
): Promise<
  | { status: "ok"; record: ClaudeCredentialRecord }
  | { status: "missing" }
  | { status: "error" }
> {
  if ((lookup.platform ?? process.platform) !== "darwin") return { status: "missing" };
  let outcome: KeychainCredentialOutcome;
  if (lookup.inspectKeychain) {
    outcome = await lookup.inspectKeychain(route.service, route.account);
  } else if (lookup.readKeychainCredentials) {
    try {
      const raw = await lookup.readKeychainCredentials(route.service, route.account);
      outcome = raw == null ? { status: "missing" } : { status: "ok", data: raw };
    } catch {
      outcome = { status: "error" };
    }
  } else {
    outcome = await inspectClaudeKeychainCredentials(undefined, route.account, route.service);
  }
  if (outcome.status !== "ok") return outcome;
  const parsed = ClaudeCredentialsSchema.safeParse(outcome.data);
  const record = parsed.success ? toCredentialRecord(parsed.data) : null;
  return record ? { status: "ok", record } : { status: "error" };
}

async function keychainCredentialRecord(
  lookup: ClaudeCredentialLookup,
  route = claudeKeychainRoute(lookup),
): Promise<ClaudeCredentialRecord | null> {
  const outcome = await inspectKeychainCredentialRecord(lookup, route);
  return outcome.status === "ok" ? outcome.record : null;
}

export async function discover(
  scope: UsageScope,
  lookup: ClaudeCredentialLookup = {},
  fetchApi: typeof fetch = fetch,
): Promise<UsageAccount[]> {
  const { accounts } = await discoverWithStatus(scope, lookup, fetchApi);
  return accounts;
}

export async function discoverWithStatus(
  scope: UsageScope,
  lookup: ClaudeCredentialLookup = {},
  fetchApi: typeof fetch = fetch,
): Promise<UsageDiscoveryResult> {
  if (scope.kind === "session")
    lookup = {
      ...lookup,
      env: scope.env,
      home: scope.env.HOME || scope.env.USERPROFILE || homedir(),
    };
  const { candidates, unresolved } =
    scope.kind === "global"
      ? await globalRoutesWithStatus(scope, lookup)
      : await sessionRoutesWithStatus(scope, lookup);
  const accounts: UsageAccount[] = [];
  for (const candidate of candidates) {
    const { input } = candidate;
    const credentials = candidate.credentials ?? (await resolveClaudeCredentials(input, lookup));
    if (!credentials) continue;
    const harness = { pi: "Pi", claude: "Claude", keychain: "Claude" }[input.route.store];
    const provider = input.route.store === "keychain" ? "claude" : input.route.store;
    const fallback = { key: hashAccountKey(JSON.stringify(input.route)), harness, provider, input };
    const login = loginKey(input);
    const identified = (profile: ClaudeAccountIdentity): UsageAccount => ({
      key: profile.key,
      ...(profile.label ? { label: profile.label } : {}),
      harness,
      provider,
      input: { ...input, accountKey: profile.key },
    });
    const offline = scope.kind === "session" && Boolean(scope.offline);
    const expired =
      credentials.expires !== undefined && credentials.expires <= (lookup.now ?? Date.now)();
    const profile = await discoverProfile({
      credentials,
      login,
      offline,
      expired,
      lookup,
      fetchApi,
    });
    // Offline discovery (live observation routing) only emits an account when the current
    // credentials prove who owns it; never fall back to a locator hash or prior login identity.
    if (offline && !profile) continue;
    accounts.push(profile ? identified(profile) : fallback);
  }
  const hasClaudeAccount = accounts.some((account) => account.provider === "claude");
  return {
    accounts,
    ...(unresolved && !hasClaudeAccount ? { unresolved: [unresolved] } : {}),
  };
}

async function discoverProfile({
  credentials,
  login,
  offline,
  expired,
  lookup,
  fetchApi,
}: {
  credentials: ClaudeCredentialRecord;
  login: string;
  offline: boolean;
  expired: boolean;
  lookup: ClaudeCredentialLookup;
  fetchApi: typeof fetch;
}): Promise<ClaudeAccountIdentity | null> {
  const now = lookup.now ?? Date.now;
  const localKey = localAccountKey(credentials.oauth);
  if (localKey) {
    const cached = await cachedProfile(credentials.oauth.accessToken, now());
    const known = knownIdentities.get(login)?.identity;
    const label =
      (cached && !("status" in cached) && cached.key === localKey ? cached.label : undefined) ??
      (known?.key === localKey ? known.label : undefined);
    return { key: localKey, ...(label ? { label } : {}) };
  }
  if (offline || expired) {
    const cached = await cachedProfile(credentials.oauth.accessToken, now());
    if (cached) {
      if ("status" in cached) return null;
      knownIdentities.set(login, {
        identity: cached,
        tokenHash: hashAccountKey(credentials.oauth.accessToken),
      });
      return cached;
    }
    if (offline) return null;
    const known = knownIdentities.get(login);
    return known?.tokenHash === hashAccountKey(credentials.oauth.accessToken)
      ? known.identity
      : null;
  }
  try {
    const profile = await readProfile(
      credentials.oauth.accessToken,
      login,
      fetchApi,
      now,
      lookup.random,
    );
    if ("status" in profile) return null;
    knownIdentities.set(login, {
      identity: profile,
      tokenHash: hashAccountKey(credentials.oauth.accessToken),
    });
    return profile;
  } catch {
    // Keep the login visible, as the account it last belonged to so its report keeps its
    // identity while the profile API is rate limited or down; fetching usage reports the failure.
    return knownIdentities.get(login)?.identity ?? null;
  }
}

function claudeKeychainRoute(lookup: ClaudeCredentialLookup) {
  const env = lookup.env ?? process.env;
  const secureStorageDir = env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  // CLAUDE_SECURESTORAGE_CONFIG_DIR short-circuits CLAUDE_CONFIG_DIR for macOS Keychain naming:
  // non-empty hashes that directory; explicitly empty forces the plain service name.
  const configDir = secureStorageDir !== undefined ? secureStorageDir : env.CLAUDE_CONFIG_DIR;
  // macOS still uses Keychain with CLAUDE_CONFIG_DIR, with an entry keyed to that directory:
  // https://code.claude.com/docs/en/authentication#credential-management
  // Verified in @anthropic-ai/claude-code 2.1.59, package/cli.js: _c() appends the first
  // 8 SHA-256 hex characters of HA() (the NFC-normalized config directory).
  const suffix = configDir ? `-${hashAccountKey(configDir.normalize("NFC")).slice(0, 8)}` : "";
  return {
    store: "keychain" as const,
    service: `${CLAUDE_KEYCHAIN_SERVICE}${suffix}`,
    account: claudeKeychainAccount(env.USER),
  };
}

function suppressionUnresolved(
  kind: "wrapper_launch" | "api_key" | "custom_endpoint",
): UsageDiscoveryUnresolved {
  if (kind === "api_key") {
    return {
      provider: "claude",
      tier: "not_reporting",
      reason: "api_key",
      title: "Using API key",
      shortReason: "Using API key",
      detail: "API key logins don't report subscription quota.",
    };
  }
  if (kind === "custom_endpoint") {
    return {
      provider: "claude",
      tier: "not_reporting",
      reason: "custom_endpoint",
      title: "Using custom endpoint",
      shortReason: "Using custom endpoint",
      detail: "Custom endpoints and cloud logins don't report Claude subscription quota.",
    };
  }
  return {
    provider: "claude",
    tier: "not_reporting",
    reason: "wrapper_launch",
    title: "Using custom launch",
    shortReason: "Using custom launch",
    detail: "Custom wrapper launches don't read local Claude subscription credentials.",
  };
}

interface CandidateRoute {
  input: UsageInput;
  credentials?: ClaudeCredentialRecord;
}

async function resolveClaudeRouteWithStatus(
  lookup: ClaudeCredentialLookup,
): Promise<{ candidate?: CandidateRoute; unresolved?: UsageDiscoveryUnresolved }> {
  const route = claudeKeychainRoute(lookup);
  const keychain = await inspectKeychainCredentialRecord(lookup, route);
  if (keychain.status === "ok") {
    return { candidate: { input: { route }, credentials: keychain.record } };
  }
  const filePath = claudeCredentialPath(lookup);
  const file = await inspectCredentialFile(filePath);
  if (file.status === "ok") {
    return {
      candidate: { input: { route: { store: "claude", path: filePath } }, credentials: file.record },
    };
  }
  if (keychain.status === "error") {
    return {
      unresolved: {
        provider: "claude",
        tier: "attention",
        reason: "keychain_error",
        title: "Couldn't read Keychain login",
        shortReason: "Couldn't read Keychain",
        detail: "Needs a Claude subscription login with Keychain access. API key logins don't report quota.",
      },
    };
  }
  if (file.status === "error") {
    return {
      unresolved: {
        provider: "claude",
        tier: "attention",
        reason: "auth_read_error",
        title: "Couldn't read Claude login",
        shortReason: "Couldn't read login",
        detail: "Claude credentials couldn't be read. Sign in again to restore quota.",
      },
    };
  }
  return {
    unresolved: {
      provider: "claude",
      tier: "attention",
      reason: "no_login",
      title: "No subscription login found",
      shortReason: "No subscription login",
      detail: "Needs a Claude subscription login. API key logins don't report quota.",
    },
  };
}

async function globalRoutesWithStatus(
  scope: Extract<UsageScope, { kind: "global" }>,
  lookup: ClaudeCredentialLookup,
): Promise<{ candidates: CandidateRoute[]; unresolved?: UsageDiscoveryUnresolved }> {
  const claudeEnv = scope.launch
    ? { ...lookup.env, ...scope.launch.env }
    : (lookup.env ?? process.env);
  const claudeLookup: ClaudeCredentialLookup = scope.launch
    ? {
        ...lookup,
        env: claudeEnv,
        home: claudeEnv.HOME || claudeEnv.USERPROFILE || lookup.home,
      }
    : lookup;
  const candidates: CandidateRoute[] = [];
  let unresolved: UsageDiscoveryUnresolved | undefined;
  const suppression = classifyLocalClaudeSuppression(claudeEnv, scope.launch);
  if (suppression) {
    unresolved = suppressionUnresolved(suppression);
  } else {
    const resolved = await resolveClaudeRouteWithStatus(claudeLookup);
    if (resolved.candidate) candidates.push(resolved.candidate);
    unresolved = resolved.unresolved;
  }
  candidates.push({ input: { route: { store: "pi", path: piAuthPath(lookup) } } });
  return { candidates, unresolved };
}

async function sessionRoutesWithStatus(
  scope: Extract<UsageScope, { kind: "session" }>,
  lookup: ClaudeCredentialLookup,
): Promise<{ candidates: CandidateRoute[]; unresolved?: UsageDiscoveryUnresolved }> {
  if (scope.provider === "claude") {
    const claudeEnv = scope.launch ? { ...scope.env, ...scope.launch.env } : scope.env;
    const suppression = classifyLocalClaudeSuppression(claudeEnv, scope.launch);
    if (suppression) {
      return {
        candidates: [],
        ...(scope.offline ? {} : { unresolved: suppressionUnresolved(suppression) }),
      };
    }
    const claudeLookup = scope.launch
      ? {
          ...lookup,
          env: claudeEnv,
          home: claudeEnv.HOME || claudeEnv.USERPROFILE || lookup.home,
        }
      : lookup;
    const resolved = await resolveClaudeRouteWithStatus(claudeLookup);
    return {
      candidates: resolved.candidate ? [resolved.candidate] : [],
      ...(scope.offline ? {} : { unresolved: resolved.unresolved }),
    };
  }
  if (scope.model && !scope.model.startsWith("anthropic/")) return { candidates: [] };
  if (scope.provider === "pi")
    return { candidates: [{ input: { route: { store: "pi", path: piAuthPath(lookup) } } }] };
  return { candidates: [] };
}

function hasNonEmpty(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export { CLAUDE_ISOLATING_FLAGS };

/**
 * Suppresses reading default local `~/.claude` / Keychain credentials when the provider or session
 * authenticates through explicit env tokens, a non-Anthropic endpoint, or a wrapper/isolated launch.
 * Custom `CLAUDE_CONFIG_DIR` profiles and harmless flags (e.g. `--chrome`) on the stock CLI binary
 * are unaffected.
 */
function classifyLocalClaudeSuppression(
  env: NodeJS.ProcessEnv,
  launch: UsageScope["launch"] | undefined,
): "wrapper_launch" | "api_key" | "custom_endpoint" | null {
  if (
    isWrapperLaunch({
      launch,
      expectedBinary: "claude",
      isolatingFlags: CLAUDE_ISOLATING_FLAGS,
    })
  )
    return "wrapper_launch";
  if (
    hasNonEmpty(env.CLAUDE_CODE_OAUTH_TOKEN) ||
    hasNonEmpty(env.ANTHROPIC_API_KEY) ||
    hasNonEmpty(env.ANTHROPIC_AUTH_TOKEN)
  ) {
    return "api_key";
  }
  const baseUrl = env.ANTHROPIC_BASE_URL?.trim();
  const foreign =
    Boolean(baseUrl) && baseUrl!.replace(/\/+$/, "").toLowerCase() !== "https://api.anthropic.com";
  if (
    enabled(env.CLAUDE_CODE_USE_BEDROCK) ||
    enabled(env.CLAUDE_CODE_USE_VERTEX) ||
    enabled(env.CLAUDE_CODE_USE_FOUNDRY) ||
    foreign
  ) {
    return "custom_endpoint";
  }
  return null;
}

function enabled(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true" || value?.toLowerCase() === "yes";
}

/** Re-read the selected login; the harness owns token refresh. */
export async function resolveClaudeCredentials(
  input: UsageInput,
  lookup: ClaudeCredentialLookup = {},
): Promise<ClaudeCredentialRecord | null> {
  const route = input.route;
  if (route.store === "claude") return readCredentialFile(route.path);
  if (route.store === "keychain")
    return keychainCredentialRecord(lookup, {
      store: "keychain",
      service: route.service ?? CLAUDE_KEYCHAIN_SERVICE,
      account: route.account ?? claudeKeychainAccount(),
    });
  const oauth = await readHarness(route);
  return oauth ? { oauth: { accessToken: oauth.access }, expires: oauth.expires } : null;
}

async function inspectCredentialFile(
  path: string,
): Promise<
  | { status: "ok"; record: ClaudeCredentialRecord }
  | { status: "missing" }
  | { status: "error" }
> {
  if (!existsSync(path)) return { status: "missing" };
  try {
    const record = toCredentialRecord(
      ClaudeCredentialsSchema.parse(JSON.parse(await fs.readFile(path, "utf8"))),
    );
    return record ? { status: "ok", record } : { status: "missing" };
  } catch {
    return { status: "error" };
  }
}

async function readCredentialFile(path: string): Promise<ClaudeCredentialRecord | null> {
  const outcome = await inspectCredentialFile(path);
  return outcome.status === "ok" ? outcome.record : null;
}

function toCredentialRecord(credentials: ClaudeCredentials): ClaudeCredentialRecord | null {
  const oauth = credentials.claudeAiOauth;
  return oauth?.accessToken
    ? { oauth: { ...oauth, accessToken: oauth.accessToken }, expires: oauth.expiresAt }
    : null;
}

function extraUsageSummaryWindow(
  extraUsage: ClaudeUsageResponse["extra_usage"],
): UsageWindow | null {
  if (!extraUsage || extraUsage.is_enabled === false) return null;
  const usedPct = usedPctOf(extraUsage.used_credits, extraUsage.monthly_limit);
  if (usedPct === null) return null;
  return windowFromUsedPct({
    id: "extra_usage_monthly",
    label: "Monthly spend",
    shortLabel: "mo",
    summary: true,
    utilizationPct: usedPct,
    resetsAt: null,
    tone: toneFromUsedPct(usedPct),
  });
}

function extraUsageBalances(extraUsage: ClaudeUsageResponse["extra_usage"]) {
  if (extraUsage?.currency?.toUpperCase() !== "USD") return [];
  const used = extraUsage.used_credits == null ? undefined : extraUsage.used_credits / 100;
  const limit = extraUsage.monthly_limit == null ? undefined : extraUsage.monthly_limit / 100;
  if (used == null && limit == null) return [];
  return [
    {
      id: "extra_usage_monthly",
      label: "Extra usage",
      shortLabel: "extra",
      used,
      remaining: used != null && limit != null ? Math.max(0, limit - used) : undefined,
      limit,
      unit: "usd" as const,
      tone: toneFromUsedPct(
        used != null && limit != null && limit > 0 ? (used / limit) * 100 : null,
      ),
    },
  ];
}

/**
 * Scoped limits carried by `limits[]`.
 *
 * Entries are validated one at a time so a single malformed or newly-shaped entry
 * cannot fail the whole response and take the windows that already parsed with it.
 */
function scopedLimitsFromResponse(limits: ClaudeUsageResponse["limits"]): ScopedLimit[] {
  if (!limits) return [];

  const parsed: ScopedLimit[] = [];
  for (const entry of limits) {
    const result = ClaudeLimitSchema.safeParse(entry);
    if (!result.success) {
      console.warn({ err: result.error }, "Skipping unparseable Claude usage limit entry");
      continue;
    }
    if (result.data.kind !== SCOPED_WEEKLY_KIND) continue;

    const limit = scopedLimitFromEntry(result.data);
    if (!limit) {
      console.warn("Skipping scoped Claude usage limit with no resolvable scope name");
      continue;
    }
    parsed.push(limit);
  }
  return parsed;
}

function usageWindows(resp: ClaudeUsageResponse): UsageWindow[] {
  const scoped = reconcileScopedLimits(
    legacyScopedLimits(resp),
    scopedLimitsFromResponse(resp.limits),
  );
  const windows = [...unscopedWindows(resp), ...scopedWindows(scoped)];
  if (windows.length > 0) return windows;
  const summaryWindow = extraUsageSummaryWindow(resp.extra_usage);
  return summaryWindow ? [summaryWindow] : [];
}

function extraUsageDetails(extraUsage: ClaudeUsageResponse["extra_usage"]): UsageDetail[] {
  if (extraUsage?.is_enabled === undefined) return [];
  return [
    {
      id: "extra_usage",
      label: "Extra usage",
      value: extraUsage.is_enabled ? "Enabled" : "Disabled",
    },
  ];
}

export async function fetchUsage(
  input: UsageInput,
  fetchApi: typeof fetch = fetch,
  credentialLookup: ClaudeCredentialLookup = {},
): Promise<UsageReport> {
  async function callClaudeApi(
    token: string,
    login: string,
    now: number,
  ): Promise<ClaudeUsageResponse | number> {
    const res = await callOAuthApi({
      path: "usage",
      token,
      login,
      fetchApi,
      now,
      random: credentialLookup.random,
    });
    if (res.status === 401 || res.status === 403) return res.status;
    if (!res.ok) throw new Error(`Claude usage API returned ${res.status}`);
    decayRateLimit(login);
    return ClaudeUsageResponseSchema.parse(await res.json());
  }

  const credentials = await resolveClaudeCredentials(input, credentialLookup);
  if (!credentials) throw new Error("Claude login store no longer exists");
  const refreshedBy =
    input.route.store === "claude" || input.route.store === "keychain"
      ? "claude"
      : input.route.store;
  if (
    credentials.expires !== undefined &&
    credentials.expires <= (credentialLookup.now ?? Date.now)()
  )
    return unavailable({
      kind: "expired",
      expiresAt: new Date(credentials.expires).toISOString(),
      refreshedBy,
    });
  const { oauth } = credentials;
  const now = credentialLookup.now ?? Date.now;
  const login = loginKey(input);
  let verification: LoginVerification;
  let resp: ClaudeUsageResponse | number;
  try {
    verification = await verifyLoginAccount({
      oauth,
      login,
      accountKey: input.accountKey,
      fetchApi,
      now,
      random: credentialLookup.random,
    });
    if (!verification.ok)
      return unavailable({ kind: "rejected", status: verification.status, refreshedBy });
    resp = await callClaudeApi(oauth.accessToken, login, now());
  } catch (error) {
    if (!(error instanceof RateLimitedError)) throw error;
    return {
      status: "error",
      error: "Rate limited by Claude.",
      retryAt: new Date(error.until).toISOString(),
    };
  }

  if (typeof resp === "number") return unavailable({ kind: "rejected", status: resp, refreshedBy });
  const planLabel = resolvePlanLabel(verification.profile, oauth);

  const windows = usageWindows(resp);
  const balances = extraUsageBalances(resp.extra_usage);

  if (windows.length === 0 && balances.length === 0) {
    // The response parsed but described nothing. That silence is how the previous
    // shape change went unnoticed, so make it greppable. `warn` and not `debug`
    // because file logging defaults to `info`.
    console.warn("Claude usage response parsed but produced no windows");
  }

  return {
    status: "available",
    planLabel,
    windows,
    balances,
    details: extraUsageDetails(resp.extra_usage),
  };
}

/** A login's identity across token refreshes: its credential locator. */
function loginKey(input: UsageInput): string {
  return hashAccountKey(JSON.stringify(input.route, Object.keys(input.route).sort()));
}

interface OAuthApiCall {
  path: "usage" | "profile";
  token: string;
  login: string;
  fetchApi: typeof fetch;
  now: number;
  random?: () => number;
}

/** Calls a Claude OAuth endpoint, unless the login waits after a 429; a 429 starts a wait. */
async function callOAuthApi({
  path,
  token,
  login,
  fetchApi,
  now,
  random,
}: OAuthApiCall): Promise<Response> {
  assertNotRateLimited(login, now);
  const response = await fetchApi(`https://api.anthropic.com/api/oauth/${path}`, {
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "anthropic-beta": CLAUDE_OAUTH_BETA,
    },
  });
  if (response.status === 429)
    throw recordRateLimit(login, response.headers.get("retry-after"), now, random);
  return response;
}

function localAccountKey(oauth: ClaudeCredentialRecord["oauth"]): string | undefined {
  return oauth.accountUuid && oauth.organizationUuid
    ? `${oauth.accountUuid}.${oauth.organizationUuid}`
    : undefined;
}

// The OAuth usage endpoint meters the active organization selected by the token.
interface ClaudeAccountIdentity {
  key: string;
  label?: string;
  plan?: string;
}
type ClaudeIdentity = ClaudeAccountIdentity | { status: number };
type LoginVerification =
  | { ok: true; profile?: ClaudeAccountIdentity }
  | { ok: false; status: number };
const PROFILE_TTL_MS = 24 * 60 * 60_000;
const PROFILE_CACHE_LIMIT = 128;
const profileCache = new Map<string, { at: number; result: Promise<ClaudeIdentity> }>();
// The account each login last resolved to, by login. Discovery answers with it when the profile
// API cannot be asked, so a refreshed token does not turn the account into a new report.
const knownIdentities = new Map<string, { identity: ClaudeAccountIdentity; tokenHash: string }>();

interface VerifyLoginAccount {
  oauth: ClaudeCredentialRecord["oauth"];
  login: string;
  accountKey: string | undefined;
  fetchApi: typeof fetch;
  now: () => number;
  random?: () => number;
}

async function verifyLoginAccount({
  oauth,
  login,
  accountKey,
  fetchApi,
  now,
  random,
}: VerifyLoginAccount): Promise<LoginVerification> {
  const localKey = localAccountKey(oauth);
  if (localKey && accountKey && localKey !== accountKey)
    throw new Error(
      "This Claude login now belongs to a different account. Refresh the usage list.",
    );
  pruneProfileCache(now());
  const token = oauth.accessToken;
  const profile = accountKey
    ? await readProfile(token, login, fetchApi, now, random)
    : await cachedProfile(token, now());
  if (!profile) return { ok: true };
  if ("status" in profile) return { ok: false, status: profile.status };
  knownIdentities.set(login, { identity: profile, tokenHash: hashAccountKey(token) });
  if (accountKey && profile.key !== accountKey)
    throw new Error(
      "This Claude login now belongs to a different account. Refresh the usage list.",
    );
  return { ok: true, profile };
}

function pruneProfileCache(now: number): void {
  for (const [key, entry] of profileCache) {
    if (now - entry.at >= PROFILE_TTL_MS) profileCache.delete(key);
  }
}

async function cachedProfile(token: string, now: number): Promise<ClaudeIdentity | undefined> {
  pruneProfileCache(now);
  const pending = profileCache.get(hashAccountKey(token));
  if (!pending) return undefined;
  try {
    return await pending.result;
  } catch {
    return undefined;
  }
}

async function readProfile(
  token: string,
  login: string,
  fetchApi: typeof fetch,
  now: () => number,
  random?: () => number,
): Promise<ClaudeIdentity> {
  const tokenHash = hashAccountKey(token);
  pruneProfileCache(now());
  const pending = profileCache.get(tokenHash);
  if (pending) return pending.result;
  while (profileCache.size >= PROFILE_CACHE_LIMIT) {
    const oldest = profileCache.keys().next().value;
    if (oldest === undefined) break;
    profileCache.delete(oldest);
  }
  const request = (async () => {
    const response = await callOAuthApi({
      path: "profile",
      token,
      login,
      fetchApi,
      now: now(),
      random,
    });
    if (response.status === 401 || response.status === 403) return { status: response.status };
    if (!response.ok) throw new Error(`Claude profile API returned ${response.status}`);
    const profile = ClaudeProfileResponseSchema.parse(await response.json());
    const account = profile.account;
    // Plans such as Ultra keep the organization_type and rate_limit_tier of the plan they build on
    // (claude_max, default_claude_max_20x), so only plan_display_name names them correctly.
    const plan =
      profile.organization.plan_display_name?.trim() ||
      buildClaudePlan(
        subscriptionTypeFromOrganization(profile.organization.organization_type),
        profile.organization.rate_limit_tier,
      );
    return {
      key: `${account.uuid}.${profile.organization.uuid}`,
      ...(account.email ? { label: account.email } : {}),
      ...(plan ? { plan } : {}),
    };
  })();
  profileCache.set(tokenHash, { at: now(), result: request });
  try {
    return await request;
  } catch (error) {
    if (profileCache.get(tokenHash)?.result === request) profileCache.delete(tokenHash);
    throw error;
  }
}
