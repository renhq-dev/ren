import { createMemo, Show } from "solid-js";
import {
  groupCatalogByParent,
  pickParentGroupHarnessId,
} from "../../lib/harnesses/harnessAccounts";
import {
  harnessTabSelection,
  permissionsFieldOptions,
  reasoningFieldOptions,
  type HarnessDraft,
} from "../../lib/settings/harnessFields";
import { t } from "../../lib/i18n/runtime";
import {
  formatHarnessLabel,
  resolveHarnessBrand,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { ModelField } from "./ModelField";
import { profileHarnesses } from "../../lib/settings/profileEditor";
import { HarnessIcon } from "../shared/BrandIcons";
import form from "../ui/FormControls.module.css";
import { Select } from "../ui/Select";
import { Tabs, type TabItem } from "../ui/Tabs";

interface HarnessFieldsProps {
  editor: "profile" | "schedule";
  catalog: readonly HarnessCatalogEntry[];
  draft: HarnessDraft;
  onModel: (model: string, entry: HarnessCatalogEntry | null) => void;
  onChange: (patch: Pick<HarnessDraft, "reasoningId"> | Pick<HarnessDraft, "permissionId">) => void;
  disabled?: boolean;
  error?: string | undefined;
  onSelect: (harnessId: string, entry: HarnessCatalogEntry | null) => void;
}

export function HarnessFields(props: HarnessFieldsProps) {
  const id = (name: string) => `${props.editor}-${name}`;
  const errorId = () => (props.error ? id("harness-error") : undefined);
  const harnesses = createMemo(() => profileHarnesses(props.catalog, props.draft.harnessId));
  const findHarness = (harnessId: string) =>
    harnesses().find((h) => h.harnessId === harnessId) ?? null;
  const harness = createMemo(() => findHarness(props.draft.harnessId));
  const select = (harnessId: string) => props.onSelect(harnessId, findHarness(harnessId));
  const parentGroups = createMemo(() => groupCatalogByParent(harnesses()));
  const selection = createMemo(() => harnessTabSelection(parentGroups(), props.draft.harnessId));
  const harnessTabs = createMemo((): TabItem<string>[] =>
    parentGroups().map((group) => ({
      id: group.parentHarnessId,
      label: group.label,
      noTranslate: true,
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
    const nextHarnessId = pickParentGroupHarnessId(
      parentGroups(),
      nextParent,
      props.draft.harnessId,
    );
    if (nextHarnessId) select(nextHarnessId);
  };

  const reasoning = createMemo(() => reasoningFieldOptions(props.draft, harness()));
  const permissions = createMemo(() => permissionsFieldOptions(props.draft, harness()));
  const profile = createMemo(() => props.editor === "profile");
  const showReasoning = createMemo(() => profile() || reasoning().length > 1);
  const model = (
    <div class={form.field}>
      <label class={form.label} for={id("model")}>
        {t("settings.fields.model")}
      </label>
      <ModelField
        mode="single"
        id={id("model")}
        harnessId={props.draft.harnessId}
        entry={harness()}
        catalog={props.catalog}
        value={props.draft.model}
        defaultLabel={t("settings.harnessFields.harnessDefault")}
        disabled={props.disabled}
        menuLabel={t("settings.fields.model")}
        onSelect={(modelId) => props.onModel(modelId, harness())}
      />
    </div>
  );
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
                noTranslate
                value={props.draft.harnessId}
                options={
                  props.draft.harnessId
                    ? [
                        {
                          value: props.draft.harnessId,
                          label: formatHarnessLabel(props.draft.harnessId),
                        },
                      ]
                    : []
                }
                placeholder={t("settings.harnessFields.chooseHarness")}
                menuLabel={t("settings.fields.harness")}
                invalid={Boolean(props.error)}
                aria-describedby={errorId()}
                onChange={select}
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
            value={props.draft.harnessId}
            onChange={select}
          />
        </div>
      </Show>
      <Show when={profile()}>{model}</Show>
      <div class={form.gridTwo}>
        <Show when={!profile()}>{model}</Show>
        <Show when={showReasoning()}>
          <div class={form.field}>
            <label class={form.label} for={id("reasoning")}>
              {t("settings.fields.reasoning")}
            </label>
            <Select
              disabled={props.disabled}
              id={id("reasoning")}
              value={props.draft.reasoningId}
              options={reasoning()}
              menuLabel={t("settings.fields.reasoning")}
              onChange={(reasoningId) => props.onChange({ reasoningId })}
            />
          </div>
        </Show>
        <div class={form.field}>
          <label class={form.label} for={id("permissions")}>
            {t("settings.fields.permissions")}
          </label>
          <Select
            disabled={props.disabled}
            id={id("permissions")}
            value={props.draft.permissionId}
            options={permissions()}
            menuLabel={t("settings.fields.permissions")}
            onChange={(permissionId) => props.onChange({ permissionId })}
          />
        </div>
      </div>
    </>
  );
}
