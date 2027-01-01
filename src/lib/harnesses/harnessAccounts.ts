import { normalizePosixPath, resolvePosixPath } from "../links";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { RenDaemonClient } from "../daemon/client";
import type { AlternateAccount as HostAccount } from "../daemon/hostRouting";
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
import { isRecord, asRecord } from "@ren/protocol/ren/records";

export interface AlternateAccount extends HostAccount {
  managed?: { shareStaticConfig: boolean };
}

export interface AccountHarnessSpec {
  parentHarnessId: "claude" | "codex";
  envKey: "CLAUDE_CONFIG_DIR" | "CODEX_HOME";
  dirKey: "configDir" | "codexHome";
  instructionsFile: string;
  defaultDir: string;
  dirPrefix: string;
  loginCommand: "claude auth login" | "codex login";
}

function defaultAccountPaths(instructionsPath: string) {
  const slash = instructionsPath.lastIndexOf("/");
  const defaultDir = instructionsPath.slice(0, slash);
  return {
    defaultDir,
    dirPrefix: `${defaultDir}-`,
    instructionsFile: instructionsPath.slice(slash + 1),
  };
}

const ACCOUNT_HARNESS_SPECS: Readonly<Record<string, AccountHarnessSpec>> = {
  claude: {
    parentHarnessId: "claude",
    envKey: "CLAUDE_CONFIG_DIR",
    dirKey: "configDir",
    ...defaultAccountPaths("~/.claude/CLAUDE.md"),
    loginCommand: "claude auth login",
  },
  codex: {
    parentHarnessId: "codex",
    envKey: "CODEX_HOME",
    dirKey: "codexHome",
    ...defaultAccountPaths("~/.codex/AGENTS.md"),
    loginCommand: "codex login",
  },
};

export function isDirectoryKey(key: string) {
  return Object.values(ACCOUNT_HARNESS_SPECS).some((spec) => spec.envKey === key);
}

export function getAccountHarnessSpec(
  harnessId: string | null | undefined,
): AccountHarnessSpec | null {
  if (!harnessId) return null;
  return ACCOUNT_HARNESS_SPECS[harnessId.trim().toLowerCase()] ?? null;
}

export const HARNESS_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

function readString(record: unknown, key: string): string | null {
  const val = asRecord(record)?.[key];
  return typeof val === "string" && val.trim() ? val.trim() : null;
}

function accountDirectory(entry: Record<string, unknown>, spec: AccountHarnessSpec) {
  const settings = asRecord(entry.instanceSettings) ?? asRecord(entry.settings);
  const directory = asRecord(settings?.[spec.dirKey]);
  const legacy = readString(entry.env, spec.envKey);
  if (!legacy && directory?.mode === "managed") {
    return {
      configDir: null,
      managed: { shareStaticConfig: settings?.shareStaticConfig === true },
    };
  }
  return {
    configDir: legacy ?? (directory?.mode === "custom" ? readString(directory, "path") : null),
  };
}

export function parseAlternateAccounts(
  harnessConfigs: Record<string, unknown> | null | undefined,
): AlternateAccount[] {
  if (!isRecord(harnessConfigs)) return [];
  const accounts: AlternateAccount[] = [];
  for (const [rawId, rawEntry] of Object.entries(harnessConfigs)) {
    const id = rawId.trim();
    const entry = asRecord(rawEntry);
    if (!id || !entry) continue;
    const ext = typeof entry.extends === "string" ? entry.extends.trim().toLowerCase() : "";
    if (!ext || ext === id.toLowerCase() || ext === "acp") continue;
    const rawLabel = typeof entry.label === "string" ? entry.label.trim() : "";
    const spec = getAccountHarnessSpec(ext);
    accounts.push({
      id,
      parentHarnessId: ext,
      label: formatAccountLabel(id, rawLabel, ext),
      ...(spec
        ? accountDirectory(entry, spec)
        : {
            configDir:
              readString(entry.env, "CLAUDE_CONFIG_DIR") ?? readString(entry.env, "CODEX_HOME"),
          }),
      enabled: entry.enabled !== false,
    });
  }
  return accounts.sort(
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
    const entry = asRecord(rawEntry);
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
    const entry = asRecord(harnessConfigs[parent]);
    const dir = entry && accountDirectory(entry, spec).configDir;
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
  const catalogEntry = catalog?.find((entry) => entry.harnessId.trim().toLowerCase() === clean);
  const resolvedParent =
    catalogEntry?.parentHarnessId?.trim().toLowerCase() ??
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
  const trimmed = normalizePosixPath(raw);
  if (!trimmed) return "";
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    const resolved = resolvePosixPath("/", trimmed.slice(2));
    return resolved === "/" ? "~" : `~${resolved}`;
  }
  if (trimmed.startsWith("/")) return resolvePosixPath("/", trimmed);
  const resolved = resolvePosixPath("/", trimmed);
  return resolved === "/" ? "" : resolved.slice(1);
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
  translator: Translator = i18n(),
): ExpandedConfigDir {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { path: null, error: translator.t("locations.harnesses.accounts.configDirRequired") };
  }
  if (/[\0\r\n]/.test(trimmed)) {
    return { path: null, error: translator.t("locations.harnesses.accounts.configDirInvalid") };
  }

  const cleanHome = normalizePosixPath(homeDir);
  let expanded: string;
  if (trimmed === "~" || trimmed.startsWith("~/")) {
    if (!cleanHome.startsWith("/") || cleanHome === "/") {
      return { path: null, error: translator.t("locations.harnesses.accounts.configDirFullPath") };
    }
    expanded = trimmed === "~" ? cleanHome : `${cleanHome}/${trimmed.slice(2)}`;
  } else if (trimmed.startsWith("/")) {
    expanded = trimmed;
  } else {
    return { path: null, error: translator.t("locations.harnesses.accounts.configDirPrefix") };
  }

  if (expanded.split("/").some((segment) => segment === "." || segment === "..")) {
    return { path: null, error: translator.t("locations.harnesses.accounts.configDirDotSegment") };
  }

  const normalized = normalizePosixPath(expanded) || "/";
  if (normalized === "/" || (cleanHome && normalized === cleanHome)) {
    return {
      path: null,
      error: translator.t("locations.harnesses.accounts.configDirSubdirectory"),
    };
  }
  return { path: normalized, error: null };
}

export function findAccountConfigDirConflict(
  expandedPath: string,
  parentHarnessId: string,
  accounts: readonly Pick<AlternateAccount, "configDir">[],
  homeDir: string | null | undefined,
  parentConfiguredDir?: string | null,
  translator: Translator = i18n(),
): string | null {
  const target = normalizeDirForComparison(expandedPath);
  const spec = getAccountHarnessSpec(parentHarnessId);
  if (spec) {
    if (parentConfiguredDir) {
      const expandedParent = expandAccountConfigDir(parentConfiguredDir, homeDir, translator);
      const comparedParent = expandedParent.path ?? normalizeDirForComparison(parentConfiguredDir);
      if (comparedParent === target) {
        return translator.t("locations.harnesses.accounts.configDirConflictDefault");
      }
    }
    const cleanHome = normalizePosixPath(homeDir);
    if (cleanHome.startsWith("/") && cleanHome !== "/") {
      const defaultAbs = normalizeDirForComparison(`${cleanHome}/${spec.defaultDir.slice(2)}`);
      if (target === defaultAbs) {
        return translator.t("locations.harnesses.accounts.configDirConflictDefault");
      }
    }
  }
  for (const account of accounts) {
    if (!account.configDir) continue;
    const existing = expandAccountConfigDir(account.configDir, homeDir, translator);
    const compared = existing.path ?? normalizeDirForComparison(account.configDir);
    if (compared === target) {
      return translator.t("locations.harnesses.accounts.configDirConflictOther");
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
  isolatedCommand?: string,
): string | null {
  const spec = getAccountHarnessSpec(parentHarnessId);
  if (!spec) return null;
  const dir = normalizePosixPath(expandedConfigDir);
  if (!dir || dir === "/") return isolatedCommand ?? null;
  const quoted = shellSingleQuote(dir);
  const command = isolatedCommand ?? [`${spec.envKey}=${quoted}`, spec.loginCommand].join(" ");
  return `mkdir -p ${quoted} && ${command}`;
}

type SignInHarness = Pick<Harness, "harnessId" | "signInCommand">;

export function resolveAccountSignInCommand(
  account: Pick<AlternateAccount, "id" | "parentHarnessId" | "configDir">,
  harnesses?: readonly SignInHarness[] | null,
  homeDir?: string | null,
): string | null {
  const { parentHarnessId, configDir } = account;
  const spec = getAccountHarnessSpec(parentHarnessId);
  if (!spec) return null;
  const id = account.id.trim().toLowerCase();
  const command = harnesses
    ?.find((entry) => entry.harnessId.trim().toLowerCase() === id)
    ?.signInCommand?.trim();
  const isolated = command && command !== spec.loginCommand ? command : undefined;
  let dir = configDir?.trim();
  if (!dir) return isolated ?? null;
  if (dir === "~" || dir.startsWith("~/")) {
    if (!homeDir) return isolated ?? null;
    dir = homeDir + dir.slice(1);
  }
  return buildAccountSignInCommand(parentHarnessId, dir, isolated);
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

export async function loadTimelineSignInRequest(
  client: Pick<RenDaemonClient, "config" | "harnesses">,
  harnessId: string,
  homeDir: string | null,
) {
  const [{ config }, snapshot] = await Promise.all([
    client.config.get(),
    client.harnesses.snapshot().catch(() => null),
  ]);
  return resolveHarnessSignInRequest({
    harnessId,
    harnessConfigs: config.providers,
    harnesses: snapshot?.entries.map(({ provider, signInCommand }) => ({
      harnessId: provider,
      signInCommand,
    })),
    homeDir,
  });
}

export function resolveHarnessSignInRequest(input: {
  harnesses?: readonly SignInHarness[] | undefined;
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
  const spec = getAccountHarnessSpec(alternate?.parentHarnessId ?? clean);
  if (!spec) return null;
  const account = alternate ?? {
    id: spec.parentHarnessId,
    parentHarnessId: spec.parentHarnessId,
    label: formatHarnessLabel(spec.parentHarnessId),
    ...accountDirectory(asRecord(input.harnessConfigs?.[spec.parentHarnessId]) ?? {}, spec),
  };
  const command =
    resolveAccountSignInCommand(account, input.harnesses, input.homeDir) ??
    (!alternate && !account.configDir && !account.managed ? spec.loginCommand : null);
  if (!command) return null;
  return {
    parentHarnessId: account.parentHarnessId,
    accountId: account.id,
    label: account.label,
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
  const parentIds = new Set(harnesses.map((h) => h.harnessId.trim().toLowerCase()));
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
    const ext = byId.get(harness.harnessId.trim().toLowerCase());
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
  translator: Translator = i18n(),
): GroupedHarnessParent[] {
  const effectiveMap = parentHarnessByAccountId ?? registeredParentHarnessByAccountId();
  const effectiveAccounts = accounts ?? registeredAlternateAccounts();
  const accountById = new Map(
    effectiveAccounts.map((account) => [account.id.trim().toLowerCase(), account]),
  );
  const groups = new Map<string, GroupedHarnessAccount[]>();
  const standaloneLabels = new Map<string, string>();
  for (const entry of entries) {
    const clean = entry.harnessId.trim().toLowerCase();
    const ext = accountById.get(clean);
    const rawParent =
      ext?.parentHarnessId.trim().toLowerCase() ??
      entry.parentHarnessId?.trim().toLowerCase() ??
      resolveParentHarness(clean, effectiveMap);
    const groupableParent = rawParent && getAccountHarnessSpec(rawParent) ? rawParent : null;
    const parent = groupableParent ?? clean;
    const isDefault = parent === clean;
    if (!groupableParent) {
      standaloneLabels.set(
        clean,
        entry.label || formatHarnessLabel(entry.harnessId, undefined, effectiveMap, translator),
      );
    }
    const label = isDefault
      ? translator.t("locations.harnesses.account.default")
      : formatAccountLabel(
          entry.harnessId,
          ext?.label ?? entry.accountLabel,
          parent,
          effectiveMap,
          translator,
        );
    const list = groups.get(parent) ?? [];
    list.push({ harnessId: entry.harnessId, label, isDefault, entry });
    groups.set(parent, list);
  }

  return [...groups.entries()]
    .map(([parentHarnessId, groupAccounts]) => ({
      parentHarnessId,
      label: standaloneLabels.get(parentHarnessId) ?? formatHarnessLabel(parentHarnessId),
      accounts: groupAccounts.toSorted((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return (
          a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
          a.harnessId.localeCompare(b.harnessId)
        );
      }),
    }))
    .sort(
      (a, b) =>
        compareHarnesses(
          { harnessId: a.parentHarnessId, label: a.label },
          { harnessId: b.parentHarnessId, label: b.label },
        ) || a.parentHarnessId.localeCompare(b.parentHarnessId),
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
    groups.at(0) ??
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
  return kept?.harnessId ?? group.accounts.at(0)?.harnessId ?? nextParent;
}

export type AccountVerificationState =
  | { kind: "setting_up" }
  | { kind: "checking_sign_in" }
  | { kind: "signed_in"; highlight: boolean }
  | { kind: "not_signed_in"; afterSignIn: boolean }
  | { kind: "error"; message: string };

export function describeAccountSignInAction(
  state: AccountVerificationState | null,
  translator: Translator = i18n(),
) {
  const again = state?.kind === "signed_in";
  const retry = state?.kind === "error" || (state?.kind === "not_signed_in" && state.afterSignIn);
  return {
    again,
    label: retry
      ? translator.t("locations.harnesses.accounts.tryAgain")
      : translator.t("locations.harnesses.accounts.signIn"),
    disabled: state?.kind === "checking_sign_in",
  };
}
