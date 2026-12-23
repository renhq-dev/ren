import {
  buildParentHarnessByAccountId,
  hostDisabledBaseHarnesses,
  registeredAlternateAccounts,
  registeredParentHarnessByAccountId,
  resolveAccountTag,
  type RegisteredAlternateAccount,
} from "./accountRegistry";
import { compareHarnesses } from "./harnesses";
import type { Harness } from "./harnessesAdmin";
import {
  formatAccountLabel,
  formatBaseHarnessLabel,
  formatHarnessLabel,
  resolveParentHarness,
  type HarnessCatalogEntry,
} from "./models";
import { formatUsageProblem } from "../usage/usageFormat";
import { matchAccountUsageReport } from "../usage/usageIdentity";
import type { UsageReportEntry } from "../usage/usageReconcile";
import { isRecord, readRecord } from "../records";

interface AccountHarnessSpec {
  parentHarnessId: "claude" | "codex";
  envKey: "CLAUDE_CONFIG_DIR" | "CODEX_HOME";
  defaultDir: string;
  dirPrefix: string;
  loginCommand: "claude auth login" | "codex login";
}

const ACCOUNT_HARNESS_SPECS: Readonly<Record<string, AccountHarnessSpec>> = {
  claude: {
    parentHarnessId: "claude",
    envKey: "CLAUDE_CONFIG_DIR",
    defaultDir: "~/.claude",
    dirPrefix: "~/.claude-",
    loginCommand: "claude auth login",
  },
  codex: {
    parentHarnessId: "codex",
    envKey: "CODEX_HOME",
    defaultDir: "~/.codex",
    dirPrefix: "~/.codex-",
    loginCommand: "codex login",
  },
};

export function getAccountHarnessSpec(
  harnessId: string | null | undefined,
): AccountHarnessSpec | null {
  if (!harnessId) return null;
  return ACCOUNT_HARNESS_SPECS[harnessId.trim().toLowerCase()] ?? null;
}

export interface AlternateAccount {
  id: string;
  parentHarnessId: string;
  label: string;
  configDir: string | null;
  enabled: boolean;
}

export const HARNESS_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

function readEnvString(env: unknown, key: string): string | null {
  const val = readRecord(env)?.[key];
  return typeof val === "string" && val.trim() ? val.trim() : null;
}

export function parseAlternateAccounts(
  harnessConfigs: Record<string, unknown> | null | undefined,
): AlternateAccount[] {
  if (!isRecord(harnessConfigs)) return [];
  const accounts: AlternateAccount[] = [];
  for (const [rawId, rawEntry] of Object.entries(harnessConfigs)) {
    const id = rawId.trim();
    const entry = readRecord(rawEntry);
    if (!id || !entry) continue;
    const ext = typeof entry.extends === "string" ? entry.extends.trim().toLowerCase() : "";
    if (!ext || ext === id.toLowerCase() || ext === "acp") continue;
    const rawLabel = typeof entry.label === "string" ? entry.label.trim() : "";
    const spec = getAccountHarnessSpec(ext);
    const configDir = spec
      ? readEnvString(entry.env, spec.envKey)
      : (readEnvString(entry.env, "CLAUDE_CONFIG_DIR") ??
        readEnvString(entry.env, "CODEX_HOME") ??
        null);
    accounts.push({
      id,
      parentHarnessId: ext,
      label: formatAccountLabel(id, rawLabel, ext),
      configDir,
      enabled: entry.enabled !== false,
    });
  }
  return accounts
    .slice()
    .sort(
      (a, b) =>
        a.parentHarnessId.localeCompare(b.parentHarnessId) ||
        a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
        a.id.localeCompare(b.id),
    );
}

export function parseDisabledBaseHarnesses(
  harnessConfigs: Record<string, unknown> | null | undefined,
): string[] {
  if (!isRecord(harnessConfigs)) return [];
  const disabled: string[] = [];
  for (const [rawId, rawEntry] of Object.entries(harnessConfigs)) {
    const id = rawId.trim().toLowerCase();
    const entry = readRecord(rawEntry);
    if (!id || !entry) continue;
    const ext = typeof entry.extends === "string" ? entry.extends.trim() : "";
    if (ext) continue;
    if (entry.enabled === false) disabled.push(id);
  }
  return disabled;
}

export function parseParentConfigDirs(
  harnessConfigs: Record<string, unknown> | null | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!isRecord(harnessConfigs)) return map;
  for (const [parent, spec] of Object.entries(ACCOUNT_HARNESS_SPECS)) {
    const dir = readEnvString(readRecord(harnessConfigs[parent])?.env, spec.envKey);
    if (dir) map.set(parent, dir);
  }
  return map;
}

interface ResolvedHarnessIdentity {
  id: string;
  parentId: string;
  isAlternate: boolean;
  baseLabel: string;
  accountTag: string | null;
  parentHarnessByAccountId: ReadonlyMap<string, string> | undefined;
  disabledBaseHarnesses: ReadonlySet<string> | undefined;
}

export function resolveHarnessIdentity(
  harnessId: string | null | undefined,
  catalog?: readonly HarnessCatalogEntry[],
  accounts?: readonly RegisteredAlternateAccount[],
): ResolvedHarnessIdentity {
  const id = (harnessId ?? "").trim();
  const clean = id.toLowerCase();
  const parentHarnessByAccountId = accounts ? buildParentHarnessByAccountId(accounts) : undefined;
  const disabledBaseHarnesses = hostDisabledBaseHarnesses(catalog, accounts);
  const catalogEntry = catalog?.find((entry) => entry.provider.trim().toLowerCase() === clean);
  const resolvedParent =
    catalogEntry?.parentProvider?.trim().toLowerCase() ??
    resolveParentHarness(clean, parentHarnessByAccountId);
  const parentId = resolvedParent ?? clean;
  const isAlternate = Boolean(clean && parentId !== clean);
  const baseLabel = id
    ? formatBaseHarnessLabel(id, catalogEntry?.label, parentHarnessByAccountId)
    : "";
  const accountTag = clean ? resolveAccountTag(clean, accounts, disabledBaseHarnesses) : null;
  return {
    id,
    parentId,
    isAlternate,
    baseLabel,
    accountTag,
    parentHarnessByAccountId,
    disabledBaseHarnesses,
  };
}

export function slugifyAccountName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
}

function normalizeDirForComparison(raw: string): string {
  const trimmed = raw.trim().replace(/\/+/g, "/");
  if (!trimmed) return "";
  const isTilde = trimmed === "~" || trimmed.startsWith("~/");
  const isAbs = trimmed.startsWith("/");
  const body = isTilde ? trimmed.slice(2) : isAbs ? trimmed.slice(1) : trimmed;
  const parts: string[] = [];
  for (const seg of body.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 0) parts.pop();
      continue;
    }
    parts.push(seg);
  }
  if (isTilde) return parts.length > 0 ? `~/${parts.join("/")}` : "~";
  if (isAbs) return `/${parts.join("/")}`;
  return parts.join("/");
}

function dirMatchesExisting(candidate: string, existing: readonly string[]): boolean {
  const cleanCandidate = normalizeDirForComparison(candidate);
  const candidateSuffix = cleanCandidate.startsWith("~/") ? cleanCandidate.slice(1) : null;
  for (const raw of existing) {
    const clean = normalizeDirForComparison(raw);
    if (!clean) continue;
    if (clean === cleanCandidate) return true;
    if (candidateSuffix && clean.endsWith(candidateSuffix)) return true;
    const rawSuffix = clean.startsWith("~/") ? clean.slice(1) : null;
    if (rawSuffix && cleanCandidate.endsWith(rawSuffix)) return true;
  }
  return false;
}

export function suggestAccountConfigDir(
  parentHarnessId: string,
  name: string,
  existingDirs?: Iterable<string | null | undefined>,
): string {
  const spec = getAccountHarnessSpec(parentHarnessId);
  if (!spec) return "";
  const slug = slugifyAccountName(name);
  if (!slug) return spec.dirPrefix;
  const taken = [
    spec.defaultDir,
    ...(existingDirs ? [...existingDirs].filter((d): d is string => Boolean(d?.trim())) : []),
  ];
  const base = `${spec.dirPrefix}${slug}`;
  if (!dirMatchesExisting(base, taken)) return base;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (!dirMatchesExisting(candidate, taken)) return candidate;
  }
  return base;
}

type ExpandedConfigDir = { path: string; error: null } | { path: null; error: string };

export function expandAccountConfigDir(
  rawPath: string,
  homeDir: string | null | undefined,
): ExpandedConfigDir {
  const trimmed = rawPath.trim();
  if (!trimmed) return { path: null, error: "Enter a config directory." };
  if (/[\0\r\n]/.test(trimmed)) return { path: null, error: "Enter a valid directory path." };

  const cleanHome = (homeDir ?? "").trim().replace(/\/+$/, "");
  let expanded: string;
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    if (!cleanHome || !cleanHome.startsWith("/")) {
      return { path: null, error: "Enter a full path starting with /." };
    }
    expanded = trimmed === "~" ? cleanHome : `${cleanHome}/${trimmed.slice(2)}`;
  } else if (trimmed.startsWith("/")) {
    expanded = trimmed;
  } else {
    return { path: null, error: "Enter a path starting with ~/ or /." };
  }

  if (expanded.split("/").some((segment) => segment === "." || segment === "..")) {
    return { path: null, error: "Enter a path without . or .. segments." };
  }

  const normalized = expanded.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  if (normalized === "/" || (cleanHome && normalized === cleanHome)) {
    return { path: null, error: "Choose a subdirectory for this account." };
  }
  return { path: normalized, error: null };
}

export function findAccountConfigDirConflict(
  expandedPath: string,
  parentHarnessId: string,
  accounts: readonly Pick<AlternateAccount, "configDir">[],
  homeDir: string | null | undefined,
  parentConfiguredDir?: string | null,
): string | null {
  const target = normalizeDirForComparison(expandedPath);
  const spec = getAccountHarnessSpec(parentHarnessId);
  if (spec) {
    if (parentConfiguredDir) {
      const expandedParent = expandAccountConfigDir(parentConfiguredDir, homeDir);
      const comparedParent = expandedParent.path ?? normalizeDirForComparison(parentConfiguredDir);
      if (comparedParent === target) {
        return "That directory is already used by the Default account.";
      }
    }
    const cleanHome = (homeDir ?? "").trim().replace(/\/+$/, "");
    if (cleanHome && cleanHome.startsWith("/")) {
      const defaultAbs = normalizeDirForComparison(`${cleanHome}/${spec.defaultDir.slice(2)}`);
      if (target === defaultAbs) {
        return "That directory is already used by the Default account.";
      }
    }
  }
  for (const account of accounts) {
    if (!account.configDir) continue;
    const existing = expandAccountConfigDir(account.configDir, homeDir);
    const compared = existing.path ?? normalizeDirForComparison(account.configDir);
    if (compared === target) {
      return "That directory is already used by another account.";
    }
  }
  return null;
}

export function buildAlternateAccountId(
  parentHarnessId: string,
  name: string,
  existingIds: Iterable<string>,
): string | null {
  const parent = parentHarnessId.trim().toLowerCase();
  const slug = slugifyAccountName(name);
  if (!parent || !slug) return null;
  const base = `${parent}-${slug}`;
  if (!HARNESS_ID_PATTERN.test(base)) return null;
  const taken = new Set<string>();
  for (const id of existingIds) taken.add(id.trim().toLowerCase());
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const candidate = `${base}-${suffix}`;
    if (HARNESS_ID_PATTERN.test(candidate) && !taken.has(candidate)) return candidate;
  }
  return null;
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildAccountSignInCommand(
  parentHarnessId: string,
  expandedConfigDir: string,
): string | null {
  const spec = getAccountHarnessSpec(parentHarnessId);
  if (!spec) return null;
  const dir = expandedConfigDir.trim().replace(/\/+$/, "");
  if (!dir) return null;
  const quoted = shellSingleQuote(dir);
  return `mkdir -p ${quoted} && ${spec.envKey}=${quoted} ${spec.loginCommand}`;
}

export function canResolveHarnessSignIn(
  harnessId: string | null | undefined,
  alternateAccounts?: readonly Pick<AlternateAccount, "id" | "parentHarnessId">[],
): boolean {
  const clean = (harnessId ?? "").trim().toLowerCase();
  if (!clean) return false;
  if (getAccountHarnessSpec(clean)) return true;
  const alt = alternateAccounts?.find((entry) => entry.id.trim().toLowerCase() === clean);
  return Boolean(alt && getAccountHarnessSpec(alt.parentHarnessId));
}

export function resolveHarnessSignInRequest(input: {
  harnessId: string;
  harnessConfigs: Record<string, unknown> | null | undefined;
  homeDir: string | null;
}): {
  parentHarnessId: string;
  accountId: string;
  label: string;
  command: string;
  homeDir: string | null;
} | null {
  const clean = input.harnessId.trim().toLowerCase();
  if (!clean) return null;
  const accounts = parseAlternateAccounts(input.harnessConfigs);
  const alternate = accounts.find((entry) => entry.id.trim().toLowerCase() === clean);
  if (alternate) {
    if (!alternate.configDir) return null;
    const command = buildAccountSignInCommand(alternate.parentHarnessId, alternate.configDir);
    if (!command) return null;
    return {
      parentHarnessId: alternate.parentHarnessId,
      accountId: alternate.id,
      label: alternate.label,
      command,
      homeDir: input.homeDir,
    };
  }
  const spec = getAccountHarnessSpec(clean);
  if (!spec) return null;
  const configuredDir =
    parseParentConfigDirs(input.harnessConfigs).get(spec.parentHarnessId) ?? null;
  const command = configuredDir
    ? buildAccountSignInCommand(spec.parentHarnessId, configuredDir)
    : spec.loginCommand;
  if (!command) return null;
  return {
    parentHarnessId: spec.parentHarnessId,
    accountId: spec.parentHarnessId,
    label: formatHarnessLabel(spec.parentHarnessId),
    command,
    homeDir: input.homeDir,
  };
}

export function groupHarnessesByParent(
  harnesses: readonly Harness[],
  accounts: readonly AlternateAccount[],
): {
  topLevel: Harness[];
  accountsByParent: Map<string, AlternateAccount[]>;
} {
  const parentIds = new Set(harnesses.map((h) => h.provider.trim().toLowerCase()));
  const byId = new Map<string, AlternateAccount>();
  const accountsByParent = new Map<string, AlternateAccount[]>();
  for (const account of accounts) {
    const id = account.id.trim().toLowerCase();
    const parent = account.parentHarnessId.trim().toLowerCase();
    if (!getAccountHarnessSpec(parent)) continue;
    byId.set(id, account);
    const list = accountsByParent.get(parent) ?? [];
    list.push(account);
    accountsByParent.set(parent, list);
  }
  const topLevel = harnesses.filter((harness) => {
    const ext = byId.get(harness.provider.trim().toLowerCase());
    return !ext || !parentIds.has(ext.parentHarnessId.trim().toLowerCase());
  });
  return { topLevel, accountsByParent };
}

interface GroupedHarnessAccount {
  harnessId: string;
  label: string;
  isDefault: boolean;
  entry: HarnessCatalogEntry;
}

export interface GroupedHarnessParent {
  parentHarnessId: string;
  label: string;
  accounts: GroupedHarnessAccount[];
}

export function groupCatalogByParent(
  entries: readonly HarnessCatalogEntry[],
  parentHarnessByAccountId?: ReadonlyMap<string, string>,
  accounts?: readonly RegisteredAlternateAccount[],
): GroupedHarnessParent[] {
  const effectiveMap = parentHarnessByAccountId ?? registeredParentHarnessByAccountId();
  const effectiveAccounts = accounts ?? registeredAlternateAccounts();
  const accountById = new Map(
    effectiveAccounts.map((account) => [account.id.trim().toLowerCase(), account]),
  );
  const groups = new Map<string, GroupedHarnessAccount[]>();
  const standaloneLabels = new Map<string, string>();
  for (const entry of entries) {
    const clean = entry.provider.trim().toLowerCase();
    const ext = accountById.get(clean);
    const rawParent =
      ext?.parentHarnessId.trim().toLowerCase() ??
      entry.parentProvider?.trim().toLowerCase() ??
      resolveParentHarness(clean, effectiveMap);
    const groupableParent = rawParent && getAccountHarnessSpec(rawParent) ? rawParent : null;
    const parent = groupableParent ?? clean;
    const isDefault = parent === clean;
    if (!groupableParent) {
      standaloneLabels.set(
        clean,
        entry.label || formatHarnessLabel(entry.provider, undefined, effectiveMap),
      );
    }
    const label = isDefault
      ? "Default"
      : formatAccountLabel(entry.provider, ext?.label ?? entry.accountLabel, parent, effectiveMap);
    const list = groups.get(parent) ?? [];
    list.push({ harnessId: entry.provider, label, isDefault, entry });
    groups.set(parent, list);
  }

  return [...groups.entries()]
    .map(([parentHarnessId, groupAccounts]) => ({
      parentHarnessId,
      label: standaloneLabels.get(parentHarnessId) ?? formatHarnessLabel(parentHarnessId),
      accounts: groupAccounts.slice().sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
      }),
    }))
    .slice()
    .sort((a, b) =>
      compareHarnesses(
        { provider: a.parentHarnessId, label: a.label },
        { provider: b.parentHarnessId, label: b.label },
      ),
    );
}

export function resolveGroupedHarnessSelection(
  groups: readonly GroupedHarnessParent[],
  harnessId: string | null | undefined,
): {
  activeGroup: GroupedHarnessParent | null;
  activeParent: string;
  accounts: readonly GroupedHarnessAccount[];
} {
  const clean = (harnessId ?? "").trim().toLowerCase();
  const activeGroup =
    groups.find((group) =>
      group.accounts.some((account) => account.harnessId.trim().toLowerCase() === clean),
    ) ??
    groups.find((group) => group.parentHarnessId === clean) ??
    groups[0] ??
    null;
  return {
    activeGroup,
    activeParent: activeGroup?.parentHarnessId ?? clean,
    accounts: activeGroup?.accounts ?? [],
  };
}

export function pickParentGroupHarnessId(
  groups: readonly GroupedHarnessParent[],
  nextParent: string,
  currentHarnessId: string | null | undefined,
): string | null {
  const group = groups.find((entry) => entry.parentHarnessId === nextParent);
  if (!group) return null;
  const cleanCurrent = (currentHarnessId ?? "").trim().toLowerCase();
  const kept = group.accounts.find(
    (account) => account.harnessId.trim().toLowerCase() === cleanCurrent,
  );
  return kept?.harnessId ?? group.accounts[0]?.harnessId ?? nextParent;
}

export type AccountVerificationState =
  | { kind: "setting_up" }
  | { kind: "checking_sign_in" }
  | { kind: "signed_in"; highlight: boolean }
  | { kind: "not_signed_in"; afterSignIn: boolean }
  | { kind: "error"; message: string };

export function describeAccountSignInAction(state: AccountVerificationState | null) {
  const again = state?.kind === "signed_in";
  const retry = state?.kind === "error" || (state?.kind === "not_signed_in" && state.afterSignIn);
  return {
    again,
    label: retry ? "Try again" : "Sign in",
    disabled: state?.kind === "checking_sign_in",
  };
}

type AccountAuthOutcome =
  | { kind: "signed_in" }
  | { kind: "not_signed_in" }
  | { kind: "error"; message: string };

export function evaluateAccountAuthStatus(input: {
  account: Pick<AlternateAccount, "id" | "parentHarnessId">;
  harnesses: readonly Harness[];
  usageReports: readonly UsageReportEntry[];
  parentHarnessByAccountId?: ReadonlyMap<string, string>;
  refreshError?: string | null;
}): AccountAuthOutcome {
  const cleanId = input.account.id.trim().toLowerCase();
  const harness = input.harnesses.find((entry) => entry.provider.trim().toLowerCase() === cleanId);
  if (harness?.authStatus === "not_signed_in") return { kind: "not_signed_in" };
  if (harness && (harness.status === "error" || harness.error)) {
    return { kind: "error", message: harness.error ?? "Couldn't verify sign-in." };
  }

  const report = matchAccountUsageReport(
    input.usageReports,
    input.account,
    [],
    input.parentHarnessByAccountId,
  )?.report;
  const problem = report?.status === "unavailable" ? report.problem : null;
  if (problem?.kind === "expired" || problem?.kind === "rejected") {
    return { kind: "error", message: formatUsageProblem(problem) };
  }
  if (harness?.authStatus === "ready" || report?.status === "available")
    return { kind: "signed_in" };
  if (problem) return { kind: "error", message: formatUsageProblem(problem) };
  const failure =
    (report?.status === "error" && report.error?.trim()) || input.refreshError?.trim();
  return failure ? { kind: "error", message: failure } : { kind: "not_signed_in" };
}
