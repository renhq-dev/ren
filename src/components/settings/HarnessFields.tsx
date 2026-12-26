import { createMemo, Show } from "solid-js";
import {
  groupCatalogByParent,
  pickParentGroupHarnessId,
} from "../../lib/harnesses/harnessAccounts";
import { harnessTabSelection } from "../../lib/settings/harnessFields";
import { t } from "../../lib/i18n/runtime";
import {
  formatHarnessLabel,
  resolveHarnessBrand,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import form from "../ui/FormControls.module.css";
import { HarnessIcon } from "../ui/HarnessIcon";
import { Select } from "../ui/Select";
import { Tabs, type TabItem } from "../ui/Tabs";

interface HarnessFieldsProps {
  idPrefix: string;
  harnesses: readonly HarnessCatalogEntry[];
  harnessId: string;
  disabled?: boolean;
  error?: string | undefined;
  onSelect: (harnessId: string) => void;
}

export function HarnessFields(props: HarnessFieldsProps) {
  const id = (name: string) => `${props.idPrefix}-${name}`;
  const errorId = () => (props.error ? id("harness-error") : undefined);
  const parentGroups = createMemo(() => groupCatalogByParent(props.harnesses));
  const selection = createMemo(() => harnessTabSelection(parentGroups(), props.harnessId));
  const harnessTabs = createMemo((): TabItem<string>[] =>
    parentGroups().map((group) => ({
      id: group.parentHarnessId,
      label: group.label,
      icon: () => (
        <HarnessIcon
          brand={resolveHarnessBrand(group.parentHarnessId)}
          label={group.label}
          size={13}
          class={form.harnessIcon}
        />
      ),
    })),
  );
  const selectParent = (nextParent: string) => {
    const nextHarnessId = pickParentGroupHarnessId(parentGroups(), nextParent, props.harnessId);
    if (nextHarnessId) props.onSelect(nextHarnessId);
  };

  return (
    <>
      <div class={form.field}>
        <Show
          when={harnessTabs().length > 0}
          fallback={
            <>
              <label class={form.label} for={id("harness")}>
                {t("settings.fields.harness")}
              </label>
              <Select
                id={id("harness")}
                value={props.harnessId}
                options={
                  props.harnessId
                    ? [{ value: props.harnessId, label: formatHarnessLabel(props.harnessId) }]
                    : []
                }
                placeholder={t("settings.harnessFields.chooseHarness")}
                menuLabel={t("settings.fields.harness")}
                invalid={Boolean(props.error)}
                aria-describedby={errorId()}
                onChange={(harnessId) => props.onSelect(harnessId)}
              />
            </>
          }
        >
          <span id={id("harness-label")} class={form.label}>
            {t("settings.fields.harness")}
          </span>
          <Tabs
            variant="rail"
            stretch
            scrollable
            invalid={Boolean(props.error)}
            aria-labelledby={id("harness-label")}
            aria-describedby={errorId()}
            items={harnessTabs()}
            disabled={props.disabled}
            value={selection().activeParent}
            onChange={selectParent}
          />
        </Show>
        <Show when={props.error}>
          <span id={errorId()} class={form.fieldError} role="alert">
            {props.error}
          </span>
        </Show>
      </div>

      <Show when={selection().accounts.length > 1}>
        <div class={form.field}>
          <span id={id("account")} class={form.label}>
            {t("settings.fields.account")}
          </span>
          <Tabs
            variant="rail"
            stretch
            scrollable
            aria-labelledby={id("account")}
            items={selection().accounts}
            disabled={props.disabled}
            value={props.harnessId}
            onChange={(harnessId) => props.onSelect(harnessId)}
          />
        </div>
      </Show>
    </>
  );
}
