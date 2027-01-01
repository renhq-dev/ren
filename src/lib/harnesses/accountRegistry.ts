import { createRoot, createSignal } from "solid-js";
import type { AlternateAccount } from "../daemon/hostRouting";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

export type RegisteredAlternateAccount = Pick<
  AlternateAccount,
  "id" | "parentHarnessId" | "label"
> &
  Partial<Pick<AlternateAccount, "enabled">>;

const [registeredAlternateAccounts, setAccountsSignal] = createRoot(() =>
  createSignal<readonly RegisteredAlternateAccount[]>([]),
);
const [registeredParentHarnessByAccountId, setRegisteredParentHarnessByAccountId] = createRoot(() =>
  createSignal<ReadonlyMap<string, string>>(new Map()),
);
const [registeredAccountLabels, setLabelsMapSignal] = createRoot(() =>
  createSignal<ReadonlyMap<string, string>>(new Map()),
);
const [registeredDisabledBaseHarnesses, setDisabledBaseSignal] = createRoot(() =>
  createSignal<ReadonlySet<string>>(new Set()),
);

export {
  registeredAccountLabels,
  registeredDisabledBaseHarnesses,
  registeredAlternateAccounts,
  registeredParentHarnessByAccountId,
};

interface RegisteredAccountsOptions {
  disabledBaseHarnesses?: Iterable<string>;
}

export function deriveAccountLabelFromId(harnessId: string, parentHarnessId: string): string {
  const clean = harnessId.trim().toLowerCase();
  const prefix = `${parentHarnessId.trim().toLowerCase()}-`;
  const suffix = clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
  return suffix ? suffix.charAt(0).toUpperCase() + suffix.slice(1) : "";
}

function normalizeHarnessIdSet(harnessIds: Iterable<string>): Set<string> {
  const set = new Set<string>();
  for (const raw of harnessIds) {
    const clean = raw.trim().toLowerCase();
    if (clean) set.add(clean);
  }
  return set;
}

export function setRegisteredAlternateAccounts(
  entries: readonly RegisteredAlternateAccount[],
  options?: RegisteredAccountsOptions,
): void {
  const normalized: RegisteredAlternateAccount[] = [];
  const nextExtends = new Map<string, string>();
  const nextLabels = new Map<string, string>();
  for (const entry of entries) {
    const id = entry.id.trim().toLowerCase();
    const parent = entry.parentHarnessId.trim().toLowerCase();
    if (!id || !parent || id === parent || parent === "acp") continue;
    const label = entry.label.trim() || deriveAccountLabelFromId(id, parent) || entry.id.trim();
    const enabled = entry.enabled !== false;
    normalized.push({ id, parentHarnessId: parent, label, enabled });
    nextExtends.set(id, parent);
    if (label) nextLabels.set(id, label);
  }
  const nextDisabled =
    options?.disabledBaseHarnesses !== undefined
      ? normalizeHarnessIdSet(options.disabledBaseHarnesses)
      : undefined;
  setAccountsSignal(normalized);
  setRegisteredParentHarnessByAccountId(nextExtends);
  setLabelsMapSignal(nextLabels);
  if (nextDisabled !== undefined) setDisabledBaseSignal(nextDisabled);
}

export function hydrateAlternateAccounts(
  catalog: readonly {
    provider: string;
    parentProvider?: string | null;
    accountLabel?: string | null;
  }[],
): void {
  const accounts: RegisteredAlternateAccount[] = [];
  for (const { provider, parentProvider, accountLabel } of catalog) {
    if (typeof parentProvider !== "string") continue;
    accounts.push({
      id: provider,
      parentHarnessId: parentProvider,
      label: typeof accountLabel === "string" ? accountLabel : "",
    });
  }
  setRegisteredAlternateAccounts(accounts, {
    disabledBaseHarnesses: catalogDisabledBaseHarnesses(catalog, accounts),
  });
}

export function resetRegisteredAlternateAccounts(): void {
  setRegisteredAlternateAccounts([], { disabledBaseHarnesses: [] });
}

export function buildParentHarnessByAccountId(
  accounts: readonly Pick<RegisteredAlternateAccount, "id" | "parentHarnessId">[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const account of accounts) {
    const id = account.id.trim().toLowerCase();
    const parent = account.parentHarnessId.trim().toLowerCase();
    if (id && parent && id !== parent) map.set(id, parent);
  }
  return map;
}

export function resolveAccountTag(
  harnessId: string | null | undefined,
  accounts?: readonly RegisteredAlternateAccount[],
  disabledBaseHarnesses?: ReadonlySet<string> | readonly string[],
  translator: Translator = i18n(),
): string | null {
  const trimmed = (harnessId ?? "").trim();
  const clean = trimmed.toLowerCase();
  if (!clean) return null;
  const list = accounts ?? registeredAlternateAccounts();
  if (list.length === 0) return null;
  const disabledBases =
    disabledBaseHarnesses === undefined
      ? registeredDisabledBaseHarnesses()
      : disabledBaseHarnesses instanceof Set
        ? disabledBaseHarnesses
        : normalizeHarnessIdSet(disabledBaseHarnesses);

  let matched: RegisteredAlternateAccount | null = null;
  const enabledAlternatesByParent = new Map<string, number>();

  for (const entry of list) {
    const id = entry.id.trim().toLowerCase();
    const parent = entry.parentHarnessId.trim().toLowerCase();
    if (!id || !parent || id === parent || parent === "acp") continue;
    if (id === clean) matched = entry;
    if (entry.enabled !== false) {
      enabledAlternatesByParent.set(parent, (enabledAlternatesByParent.get(parent) ?? 0) + 1);
    }
  }

  const totalEnabledForParent = (parent: string): number =>
    (disabledBases.has(parent) ? 0 : 1) + (enabledAlternatesByParent.get(parent) ?? 0);

  if (matched) {
    const parent = matched.parentHarnessId.trim().toLowerCase();
    return matched.label.trim() || deriveAccountLabelFromId(clean, parent) || trimmed;
  }

  if (totalEnabledForParent(clean) > 1) {
    return translator.t("locations.harnesses.account.default");
  }

  return null;
}

export function catalogDisabledBaseHarnesses(
  catalog: readonly { provider: string }[],
  accounts: readonly RegisteredAlternateAccount[],
): Set<string> {
  const present = normalizeHarnessIdSet(catalog.map((entry) => entry.provider));
  const disabled = new Set<string>();
  for (const account of accounts) {
    const parent = account.parentHarnessId.trim().toLowerCase();
    if (parent && !present.has(parent)) disabled.add(parent);
  }
  return disabled;
}

export function hostDisabledBaseHarnesses(
  catalog: readonly { provider: string }[] | undefined,
  accounts: readonly RegisteredAlternateAccount[] | undefined,
): ReadonlySet<string> | undefined {
  if (!accounts) return undefined;
  return catalog && catalog.length > 0
    ? catalogDisabledBaseHarnesses(catalog, accounts)
    : new Set();
}
