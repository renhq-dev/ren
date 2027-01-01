import {
  resolveGroupedHarnessSelection,
  type GroupedHarnessParent,
} from "../harnesses/harnessAccounts";
import { formatReasoningLabel, type HarnessCatalogEntry } from "../harnesses/models";
import { t } from "../i18n/runtime";
import { draftModel, withSelected, type EditorDraft } from "./profileEditor";

export type HarnessDraft = Pick<
  EditorDraft,
  "provider" | "model" | "thinkingOptionId" | "permissionId"
>;

interface FieldOption {
  value: string;
  label: string;
}

export function harnessTabSelection(
  groups: readonly GroupedHarnessParent[],
  harnessId: string,
): { activeParent: string; accounts: readonly { id: string; label: string }[] } {
  const { activeParent, accounts } = resolveGroupedHarnessSelection(groups, harnessId);
  return {
    activeParent: harnessId ? activeParent : "",
    accounts: accounts.map((account) => ({ id: account.harnessId, label: account.label })),
  };
}

export function reasoningFieldOptions(
  draft: HarnessDraft,
  harness: HarnessCatalogEntry | null,
): FieldOption[] {
  const options = withSelected(
    draftModel(draft, harness)?.thinkingOptions ?? [],
    draft.thinkingOptionId,
    (id) => ({ id, label: id }),
  );
  return [
    { value: "", label: t("settings.harnessFields.modelDefault") },
    ...options.map((option) => ({
      value: option.id,
      label: formatReasoningLabel(option.label) || option.id,
    })),
  ];
}

export function permissionsFieldOptions(
  draft: HarnessDraft,
  harness: HarnessCatalogEntry | null,
): FieldOption[] {
  const options = withSelected(harness?.modes ?? [], draft.permissionId, (id) => ({
    id,
    label: id,
  }));
  return [
    { value: "", label: t("settings.harnessFields.harnessDefault") },
    ...options.map((option) => ({ value: option.id, label: option.label })),
  ];
}
