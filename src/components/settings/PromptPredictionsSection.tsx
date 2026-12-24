import { createMemo, Show } from "solid-js";
import {
  describeAutoDetail,
  describeAutoPick,
  lacksFastModel,
  NO_FAST_MODEL,
  type AutoPick,
} from "../../lib/settings/autoModel";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { useCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { formatModelPickString, type PromptPredictions } from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import form from "../ui/FormControls.module.css";
import list from "../ui/SettingsList.module.css";
import { Switch as Toggle } from "../ui/Switch";
import styles from "./GeneralSettings.module.css";
import { ModelField } from "./ModelField";
import { AutoHint } from "./ThreadTitlesSection";

const HINT_ID = "prompt-predictions-model-hint";

interface PromptPredictionsSectionProps {
  store: SystemStore;
  predictions: PromptPredictions;
  catalog: readonly HarnessCatalogEntry[];
  autoPick: AutoPick | null;
  connected: boolean;
  onRegisterCloseGuard?: RegisterCloseGuard;
}

export function PromptPredictionsSection(props: PromptPredictionsSectionProps) {
  const saving = () => props.store.savingPredictions();
  useCloseGuard((guard) => props.onRegisterCloseGuard?.(guard), saving);

  const enabled = () => props.store.pendingPredictions() ?? props.predictions.enabled;
  const noFastModel = createMemo(() => lacksFastModel(props.predictions.model, props.autoPick));
  const autoLine = createMemo(() => describeAutoPick(props.autoPick, props.catalog));
  const showModel = () => enabled() || noFastModel();
  const showsHint = () => !props.predictions.model;

  const chooseModel = (pick: { provider: string; model: string } | null) => {
    const next = pick
      ? formatModelPickString({ provider: pick.provider, model: pick.model || undefined })
      : null;
    void props.store.savePredictionModel(next, next !== null && noFastModel());
  };

  return (
    <div class={`${list.row} ${styles.predictionsRow}`} data-predictions="">
      <div class={styles.predictionsHead}>
        <div class={list.body}>
          <span class={list.title}>Prompt predictions</span>
          <span class={list.subtitle}>
            {noFastModel() ? NO_FAST_MODEL : "Suggests likely next replies while you read"}
          </span>
        </div>
        <Toggle
          checked={enabled() && !noFastModel()}
          aria-label="Prompt predictions"
          disabled={noFastModel() || props.store.pendingPredictions() !== null || !props.connected}
          onChange={() => void props.store.togglePredictions()}
        />
      </div>
      <Show when={showModel()}>
        <div class={styles.predictionsModel}>
          <div class={styles.predictionsModelRow}>
            <label class={styles.predictionsModelLabel} for="prompt-predictions-model">
              Model
            </label>
            <ModelField
              mode="combined"
              id="prompt-predictions-model"
              emptyLabel="Auto"
              emptyDetail={describeAutoDetail(props.autoPick)}
              value={props.predictions.model}
              catalog={props.catalog}
              disabled={saving() || !props.connected}
              menuLabel="Model"
              aria-describedby={showsHint() ? HINT_ID : undefined}
              onSelect={chooseModel}
            />
          </div>
          <Show when={showsHint()}>
            <Show
              when={autoLine()}
              fallback={
                <p id={HINT_ID} class={form.hint}>
                  Auto prefers the fastest available model
                </p>
              }
            >
              {(line) => <AutoHint id={HINT_ID} line={line()} />}
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  );
}
