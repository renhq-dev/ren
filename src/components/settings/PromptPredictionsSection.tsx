import { createMemo, Show, type JSX } from "solid-js";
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
import { useTrailStep } from "../ui/DialogTrail";
import { ModelField } from "./ModelField";
import form from "../ui/FormControls.module.css";
import list from "../ui/SettingsList.module.css";
import { LoadingPane, MessagePane } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import { SettingsScroll } from "./SettingsParts";
import { AutoHint } from "./ThreadTitlesSection";
import styles from "./ThreadTitlesSection.module.css";

const HINT_ID = "prompt-predictions-model-hint";

interface PredictionsFormProps {
  store: SystemStore;
  predictions: PromptPredictions;
  catalog: readonly HarnessCatalogEntry[];
  autoPick: AutoPick | null;
  busy: boolean;
  connected: boolean;
}

function PredictionsForm(props: PredictionsFormProps) {
  const enabled = () => props.store.pendingPredictions() ?? props.predictions.enabled;
  const noFastModel = createMemo(() => lacksFastModel(props.predictions.model, props.autoPick));
  const autoLine = createMemo(() => describeAutoPick(props.autoPick, props.catalog));

  const showsHint = () => !props.predictions.model;

  const chooseModel = (pick: { provider: string; model: string } | null) => {
    const next = pick
      ? formatModelPickString({ provider: pick.provider, model: pick.model || undefined })
      : null;
    void props.store.savePredictionModel(next, next !== null && noFastModel());
  };

  return (
    <SettingsScroll>
      <div class={list.list}>
        <div class={list.groupCard}>
          <div class={list.row}>
            <div class={list.body}>
              <span class={list.title}>Suggest next prompts</span>
              <Show when={noFastModel()}>
                <span class={list.subtitle}>{NO_FAST_MODEL}</span>
              </Show>
            </div>
            <Toggle
              checked={enabled() && !noFastModel()}
              aria-label="Prompt predictions"
              disabled={
                noFastModel() || props.store.pendingPredictions() !== null || !props.connected
              }
              onChange={() => void props.store.togglePredictions()}
            />
          </div>
        </div>
      </div>
      <div class={styles.body}>
        <div class={form.field}>
          <label class={form.label} for="prompt-predictions-model">
            Model
          </label>
          <ModelField
            mode="combined"
            id="prompt-predictions-model"
            emptyLabel="Auto"
            emptyDetail={describeAutoDetail(props.autoPick)}
            value={props.predictions.model}
            catalog={props.catalog}
            disabled={props.busy}
            menuLabel="Model"
            aria-describedby={showsHint() ? HINT_ID : undefined}
            onSelect={chooseModel}
          />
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
      </div>
    </SettingsScroll>
  );
}

interface PromptPredictionsSectionProps {
  store: SystemStore;
  catalog: readonly HarnessCatalogEntry[];
  autoPick: AutoPick | null;
  connected: boolean;
  banner: () => JSX.Element;
  onBack: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

export function PromptPredictionsSection(props: PromptPredictionsSectionProps) {
  const saving = () => props.store.savingPredictions();
  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), saving);

  useTrailStep({
    label: () => "Prompt predictions",
    back: () => props.onBack(),
    busy: saving,
  });

  return (
    <>
      {props.banner()}
      <Show
        when={props.store.predictions()}
        fallback={
          <Show when={props.connected} fallback={<MessagePane title="Not connected" />}>
            <LoadingPane label="Loading prompt predictions" />
          </Show>
        }
      >
        {(predictions) => (
          <PredictionsForm
            store={props.store}
            predictions={predictions()}
            catalog={props.catalog}
            autoPick={props.autoPick}
            busy={saving()}
            connected={props.connected}
          />
        )}
      </Show>
    </>
  );
}
