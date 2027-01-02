import { createMemo, Show } from "solid-js";
import {
  describeAutoDetail,
  describeAutoPick,
  lacksFastModel,
  noFastModelLabel,
} from "../../lib/settings/autoModel";
import { t } from "../../lib/i18n/runtime";
import { useCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { formatModelPickString, type PromptPredictions } from "../../lib/settings/systemAdmin";
import { useTrailStep } from "../ui/DialogTrail";
import form from "../ui/FormControls.module.css";
import list from "../ui/SettingsList.module.css";
import { LoadingPane } from "../ui/EmptyPane";
import { Switch as Toggle } from "../ui/Switch";
import { ModelField } from "./ModelField";
import { OfflinePane, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import {
  AutoHint,
  type AutoModelFormProps,
  type AutoModelSectionProps,
} from "./ThreadTitlesSection";

const HINT_ID = "prompt-predictions-model-hint";

interface PredictionsFormProps extends AutoModelFormProps {
  predictions: PromptPredictions;
}

function PredictionsForm(props: PredictionsFormProps) {
  const enabled = () => props.store.pendingPredictions() ?? props.predictions.enabled;
  const noFastModel = createMemo(() => lacksFastModel(props.predictions.model, props.autoPick));
  const autoLine = createMemo(() => describeAutoPick(props.autoPick, props.catalog));
  const showsHint = () => !props.predictions.model;

  const chooseModel = (pick: { harnessId: string; model: string } | null) => {
    const next = pick
      ? formatModelPickString({
          provider: pick.harnessId,
          ...(pick.model ? { model: pick.model } : {}),
        })
      : null;
    void props.store.savePredictionModel(next, next !== null && noFastModel());
  };

  return (
    <SettingsScroll>
      <div class={parts.form}>
        <div class={`${list.groupCard} ${parts.formCard}`}>
          <div class={list.row}>
            <div class={list.body}>
              <span class={list.title}>{t("settings.promptPredictions.toggleTitle")}</span>
              <span id="prompt-predictions-toggle-desc" class={list.subtitle}>
                <Show
                  when={noFastModel()}
                  fallback={t("settings.promptPredictions.toggleSubtitle")}
                >
                  {noFastModelLabel()}
                </Show>
              </span>
            </div>
            <Toggle
              checked={enabled() && !noFastModel()}
              aria-label={t("settings.promptPredictions.title")}
              aria-describedby="prompt-predictions-toggle-desc"
              disabled={
                noFastModel() || props.store.pendingPredictions() !== null || !props.connected
              }
              onChange={() => void props.store.togglePredictions()}
            />
          </div>
        </div>
        <div class={form.field}>
          <label class={form.label} for="prompt-predictions-model">
            {t("settings.fields.model")}
          </label>
          <ModelField
            mode="combined"
            id="prompt-predictions-model"
            emptyLabel={t("settings.autoModel.auto")}
            emptyDetail={describeAutoDetail(props.autoPick)}
            value={
              props.predictions.model
                ? {
                    harnessId: props.predictions.model.provider,
                    ...(props.predictions.model.model !== undefined
                      ? { model: props.predictions.model.model }
                      : {}),
                  }
                : null
            }
            catalog={props.catalog}
            disabled={props.busy}
            menuLabel={t("settings.fields.model")}
            aria-describedby={showsHint() ? HINT_ID : undefined}
            onSelect={chooseModel}
          />
          <Show when={showsHint()}>
            <Show
              when={autoLine()}
              fallback={
                <p id={HINT_ID} class={form.hint}>
                  {t("settings.promptPredictions.autoHint")}
                </p>
              }
            >
              {(line) => <AutoHint id={HINT_ID} line={line()} />}
            </Show>
          </Show>
        </div>
      </div>
    </SettingsScroll>
  );
}

export function PromptPredictionsSection(props: AutoModelSectionProps) {
  const saving = () => props.store.savingPredictions();
  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), saving);

  useTrailStep({
    label: () => t("settings.promptPredictions.title"),
    back: () => {
      if (!saving()) props.onBack();
    },
    busy: saving,
  });

  return (
    <>
      {props.banner()}
      <Show
        when={props.store.predictions()}
        fallback={
          <Show when={props.connected} fallback={<OfflinePane />}>
            <LoadingPane label={t("settings.promptPredictions.loading")} />
          </Show>
        }
      >
        {(predictions) => (
          <PredictionsForm
            store={props.store}
            predictions={predictions()}
            catalog={props.catalog}
            autoPick={props.autoPick}
            busy={saving() || !props.connected}
            connected={props.connected}
          />
        )}
      </Show>
    </>
  );
}
