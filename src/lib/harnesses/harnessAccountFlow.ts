import { createSignal } from "solid-js";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import type { UsageReportEntry } from "../daemon/client";
import { buildParentHarnessByAccountId } from "./accountRegistry";
import {
  buildAlternateAccountId,
  expandAccountConfigDir,
  findAccountConfigDirConflict,
  getAccountHarnessSpec,
  parseAlternateAccounts,
  parseParentConfigDirs,
  type AccountHarnessSpec,
  type AccountVerificationState,
  type AlternateAccount,
} from "./harnessAccounts";
import type { Harness } from "./harnessesAdmin";

export const SIGNED_IN_LINGER_MS = 4000;

export type AccountAuthOutcome =
  | { kind: "signed_in" }
  | { kind: "not_signed_in" }
  | { kind: "error"; message: string };

export interface AccountAuthInput {
  account: Pick<AlternateAccount, "id" | "parentHarnessId">;
  harnesses: readonly Harness[];
  usageReports: readonly UsageReportEntry[];
  parentHarnessByAccountId?: ReadonlyMap<string, string>;
  refreshError?: string | null;
}

export interface AccountProbeOptions {
  sync?: (() => void | Promise<void>) | undefined;
  getUsageReports?: (() => readonly UsageReportEntry[]) | undefined;
  evaluateAuth?: ((input: AccountAuthInput) => AccountAuthOutcome) | undefined;
  isActive?: (() => boolean) | undefined;
}

function defaultEvaluateAccountAuth(input: AccountAuthInput): AccountAuthOutcome {
  const cleanId = input.account.id.trim().toLowerCase();
  const harness = input.harnesses.find((entry) => entry.provider.trim().toLowerCase() === cleanId);
  if (harness?.authStatus === "not_signed_in") return { kind: "not_signed_in" };
  if (harness && (harness.status === "error" || harness.error)) {
    return {
      kind: "error",
      message: harness.error ?? i18n().t("locations.harnesses.accounts.verifyFailed"),
    };
  }
  if (harness?.authStatus === "ready") return { kind: "signed_in" };
  const failure = input.refreshError?.trim();
  return failure ? { kind: "error", message: failure } : { kind: "not_signed_in" };
}

type ValidatedAddAccountDraft =
  | { ok: true; spec: AccountHarnessSpec; label: string; configDir: string | null }
  | { ok: false; error: string; field?: "name" | "configDir" };

export function validateAddAccountDraft(
  parentHarnessId: string,
  input: { name: string; configDir: string | null },
  homeDir: string | null,
  translator: Translator = i18n(),
): ValidatedAddAccountDraft {
  const spec = getAccountHarnessSpec(parentHarnessId);
  if (!spec) return { ok: false, error: translator.t("locations.harnesses.accounts.unsupported") };
  const label = input.name.trim();
  if (!label) {
    return {
      ok: false,
      error: translator.t("locations.harnesses.accounts.nameRequired"),
      field: "name",
    };
  }
  if (input.configDir === null) return { ok: true, spec, label, configDir: null };
  const expanded = expandAccountConfigDir(input.configDir.trim(), homeDir, translator);
  if (expanded.path === null) {
    return { ok: false, error: expanded.error, field: "configDir" };
  }
  return { ok: true, spec, label, configDir: expanded.path };
}

type ResolvedAddAccountTarget =
  | { ok: true; id: string }
  | { ok: false; error: string; field?: "name" | "configDir" };

export function resolveAddAccountTarget(input: {
  spec: AccountHarnessSpec;
  label: string;
  configDir: string | null;
  homeDir: string | null;
  existingConfig: Record<string, unknown> | undefined;
  fallbackAccounts: readonly AlternateAccount[];
  fallbackConfigDirs: ReadonlyMap<string, string>;
  harnesses: readonly Harness[] | null;
  translator?: Translator;
}): ResolvedAddAccountTarget {
  const active = input.translator ?? i18n();
  const existingAccounts = input.existingConfig
    ? parseAlternateAccounts(input.existingConfig)
    : input.fallbackAccounts;
  const parentDirs = input.existingConfig
    ? parseParentConfigDirs(input.existingConfig)
    : input.fallbackConfigDirs;
  const conflict =
    input.configDir &&
    findAccountConfigDirConflict(
      input.configDir,
      input.spec.parentHarnessId,
      existingAccounts,
      input.homeDir,
      parentDirs.get(input.spec.parentHarnessId) ?? null,
      active,
    );
  if (conflict) return { ok: false, error: conflict, field: "configDir" };

  const existingIds = new Set<string>([
    ...(input.harnesses ?? []).map((h) => h.provider),
    ...existingAccounts.map((a) => a.id),
    ...Object.keys(input.existingConfig ?? {}),
  ]);
  const id = buildAlternateAccountId(input.spec.parentHarnessId, input.label, existingIds);
  if (!id) {
    return {
      ok: false,
      error: active.t("locations.harnesses.accounts.nameAlphanumeric"),
      field: "name",
    };
  }
  return { ok: true, id };
}

interface AccountAuthFlowOptions {
  getHarnesses: () => readonly Harness[] | null;
  getAccounts: () => readonly AlternateAccount[];
  accountsSynced: () => boolean;
  isOpen: () => boolean;
  refreshProviders: () => Promise<unknown>;
  reload: () => Promise<void>;
}

export function createAccountAuthFlow(flow: AccountAuthFlowOptions) {
  const [accountStates, setAccountStates] = createSignal<
    ReadonlyMap<string, AccountVerificationState>
  >(new Map());
  const accountGens = new Map<string, number>();
  const accountTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const clearAccountTimer = (accountId: string) => {
    const timer = accountTimers.get(accountId);
    if (timer !== undefined) {
      clearTimeout(timer);
      accountTimers.delete(accountId);
    }
  };

  const setAccountState = (accountId: string, state: AccountVerificationState | null) =>
    setAccountStates((prev) => {
      if (state === null && !prev.has(accountId)) return prev;
      const next = new Map(prev);
      if (state === null) next.delete(accountId);
      else next.set(accountId, state);
      return next;
    });

  const bumpAccountGen = (accountId: string): number => {
    clearAccountTimer(accountId);
    const gen = (accountGens.get(accountId) ?? 0) + 1;
    accountGens.set(accountId, gen);
    return gen;
  };

  const dropAccountState = (accountId: string) => {
    bumpAccountGen(accountId);
    setAccountState(accountId, null);
  };

  const clearTransientAccountStates = (parentHarnessId?: string) => {
    const cleanParent = parentHarnessId?.trim().toLowerCase() ?? null;
    const byId = new Map(flow.getAccounts().map((account) => [account.id, account]));
    const matchesScope = (accountId: string) => {
      if (!cleanParent) return true;
      const account = byId.get(accountId);
      if (account) return account.parentHarnessId === cleanParent;
      return accountId.toLowerCase().startsWith(`${cleanParent}-`);
    };
    for (const accountId of accountTimers.keys()) {
      if (matchesScope(accountId)) clearAccountTimer(accountId);
    }
    setAccountStates((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const [accountId, state] of prev) {
        if (!matchesScope(accountId)) continue;
        if (state.kind !== "setting_up" && state.kind !== "checking_sign_in") {
          next.delete(accountId);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const pruneRemovedAccountStates = (present: readonly AlternateAccount[]) => {
    const ids = new Set(present.map((account) => account.id));
    for (const accountId of accountTimers.keys()) {
      if (!ids.has(accountId)) clearAccountTimer(accountId);
    }
    setAccountStates((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const accountId of prev.keys()) {
        if (!ids.has(accountId)) {
          bumpAccountGen(accountId);
          next.delete(accountId);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const isCurrentAccountCheck = (accountId: string, gen: number): boolean =>
    accountGens.get(accountId) === gen &&
    (!flow.accountsSynced() || flow.getAccounts().some((account) => account.id === accountId));

  const probeAccount = async (
    parentHarnessId: string,
    accountId: string,
    mode: "setup" | "sign_in",
    options?: AccountProbeOptions,
  ): Promise<void> => {
    const gen = bumpAccountGen(accountId);
    setAccountState(
      accountId,
      mode === "setup" ? { kind: "setting_up" } : { kind: "checking_sign_in" },
    );

    let refreshError: string | null = null;
    try {
      await flow.refreshProviders();
    } catch (err) {
      refreshError = errorText(err);
    }
    if (!isCurrentAccountCheck(accountId, gen)) return;

    await flow.reload();
    if (!isCurrentAccountCheck(accountId, gen)) return;

    try {
      await options?.sync?.();
    } catch (err) {
      if (!refreshError) refreshError = errorText(err);
    }
    if (!isCurrentAccountCheck(accountId, gen)) return;

    const currentAccounts = flow.getAccounts();
    const account = currentAccounts.find((entry) => entry.id === accountId) ?? {
      id: accountId,
      parentHarnessId: parentHarnessId.trim().toLowerCase(),
    };
    const outcome = (options?.evaluateAuth ?? defaultEvaluateAccountAuth)({
      account,
      harnesses: flow.getHarnesses() ?? [],
      usageReports: options?.getUsageReports?.() ?? [],
      parentHarnessByAccountId: buildParentHarnessByAccountId(currentAccounts),
      refreshError,
    });

    if (outcome.kind === "signed_in") {
      const active = options?.isActive ? options.isActive() : flow.isOpen();
      const highlight = mode === "sign_in" && active;
      setAccountState(accountId, { kind: "signed_in", highlight });
      if (highlight) {
        const timer = setTimeout(() => {
          accountTimers.delete(accountId);
          if (accountGens.get(accountId) !== gen) return;
          const current = accountStates().get(accountId);
          if (current?.kind === "signed_in" && current.highlight) {
            setAccountState(accountId, { kind: "signed_in", highlight: false });
          }
        }, SIGNED_IN_LINGER_MS);
        accountTimers.set(accountId, timer);
      }
      return;
    }

    if (outcome.kind === "error") {
      setAccountState(accountId, { kind: "error", message: outcome.message });
      return;
    }

    const active = options?.isActive ? options.isActive() : flow.isOpen();
    setAccountState(accountId, {
      kind: "not_signed_in",
      afterSignIn: mode === "sign_in" && active,
    });
  };

  return {
    accountStates,
    dropAccountState,
    clearTransientAccountStates,
    pruneRemovedAccountStates,
    probeAccount,
  };
}
