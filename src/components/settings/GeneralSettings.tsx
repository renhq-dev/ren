import { createMemo, createSignal, Match, Show, Switch, untrack } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import {
  createUpdateCheck,
  formatBuildTooltip,
  isIosShell,
  type AppUpdatesStore,
} from "../../lib/platform/appUpdates";
import { createAction } from "../../lib/actionStatus";
import { createDelayedPending } from "../../lib/pending";
import { copyText } from "../../lib/platform/clipboard";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { openExternalUrl } from "../../lib/links";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { createAutoPick, lacksFastModel, NO_FAST_MODEL } from "../../lib/settings/autoModel";
import { summarizePromptPredictions, summarizeThreadTitles } from "../../lib/settings/systemAdmin";
import { getSystemStore } from "../../lib/settings/systemStore";
import { VOICE_CHOICE_LABELS } from "../../lib/voice/voiceChoice";
import { voiceChoice } from "../../lib/voice/voiceConfig";
import { usePageCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { getVoiceConfigStore } from "../../lib/voice/voiceConfigStore";
import { AccountTag } from "../ui/AccountTag";
import { Button } from "../ui/Button";
import { SectionHeader } from "../ui/SectionHeader";
import { glideSettingsRows } from "./settingsGlide";
import list from "../ui/SettingsList.module.css";
import { InlineEmpty, InlineLoading } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import DictationSettings from "./DictationSettings";
import styles from "./GeneralSettings.module.css";
import { PromptPredictionsSection } from "./PromptPredictionsSection";
import type { AdminSettingsProps, GeneralEntryPage } from "./SettingsDialog";
import { HostBanner, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { ShortcutsView } from "./ShortcutsView";
import { ThreadTitlesSection } from "./ThreadTitlesSection";
import { UpdateStatus } from "./UpdateStatus";

type GeneralPage = "list" | "titles" | "predictions" | GeneralEntryPage;

const PAGE_ROWS: Record<Exclude<GeneralPage, "list">, string> = {
  dictation: "[data-dictation]",
  titles: "[data-titles]",
  predictions: "[data-predictions]",
  shortcuts: "[data-shortcuts]",
};

const PASEO_SOURCE_URL = "https://github.com/getpaseo/paseo";

const onOff = (on: boolean) => (on ? "On" : "Off");

function Chevron() {
  return <ChevronRight size={15} strokeWidth={1.85} class={list.chevron} aria-hidden="true" />;
}

function SummaryTag(props: { harnessId: string | null }) {
  return (
    <Show when={resolveAccountTag(props.harnessId)}>
      {(tag) => (
        <>
          {" "}
          <AccountTag label={tag()} />
        </>
      )}
    </Show>
  );
}

function FeatureSwitchRow(props: {
  title: string;
  subtitle: string;
  enabled: boolean;
  pending: boolean | null;
  connected: boolean;
  onToggle: () => void;
}) {
  return (
    <div class={list.row}>
      <div class={list.body}>
        <span class={list.title}>{props.title}</span>
        <span class={list.subtitle}>{props.subtitle}</span>
      </div>
      <Toggle
        checked={props.pending ?? props.enabled}
        aria-label={props.title}
        disabled={props.pending !== null || !props.connected}
        onChange={() => props.onToggle()}
      />
    </div>
  );
}

function RenRow(props: { updates: AppUpdatesStore }) {
  const { check, status } = createUpdateCheck(() => props.updates);
  const checkSlow = createDelayedPending(() => props.updates.manualChecking());
  const copy = createAction(() => copyText(UPDATE_COMMAND));
  const ready = () => props.updates.state() === "update-ready";
  const { bundleId, builtAt } = props.updates.current;
  return (
    <div class={list.row}>
      <div class={list.body}>
        <span class={list.title}>ren</span>
        <span
          class={`${list.subtitle} ${styles.build}`}
          data-selectable="true"
          data-tooltip={formatBuildTooltip(bundleId, builtAt)}
        >
          {`v${__REN_VERSION__}`}
        </span>
        <UpdateStatus status={status()} />
      </div>
      <Show
        when={props.updates.state() === "release-available" && !isIosShell(props.updates.shell)}
      >
        <Button
          variant="secondary"
          size="sm"
          class={parts.action}
          disabled={copy.busy()}
          done={copy.done()}
          aria-label={`Copy ${UPDATE_COMMAND}`}
          onClick={() => void copy.start()}
        >
          Copy command
        </Button>
      </Show>
      <Button
        variant={ready() ? "primary" : "secondary"}
        size="sm"
        class={parts.action}
        disabled={props.updates.manualChecking()}
        pending={checkSlow()}
        aria-label={ready() ? undefined : "Check for updates"}
        onClick={() => void (ready() ? props.updates.reload() : check())}
      >
        {ready() ? "Reload" : "Check"}
      </Button>
    </div>
  );
}

function AboutRow() {
  return (
    <div class={list.row}>
      <div class={list.body}>
        <span class={list.title}>About</span>
        <span class={list.subtitle} data-selectable="true">
          The daemon is based on Paseo, © Paseo contributors, Apache License 2.0
        </span>
      </div>
      <Button
        variant="secondary"
        size="sm"
        class={parts.action}
        onClick={() => openExternalUrl(PASEO_SOURCE_URL)}
      >
        View source
      </Button>
    </div>
  );
}

interface GeneralSettingsProps extends AdminSettingsProps {
  harnessCatalog: readonly HarnessCatalogEntry[];
  appUpdates: AppUpdatesStore;
  entryPage: GeneralEntryPage | null;
  onEntryPageShown: () => void;
  onRequestDialogClose: () => void;
}

export default function GeneralSettings(props: GeneralSettingsProps) {
  const store = createMemo(() => (props.client ? getSystemStore(props.client) : null));
  const voice = getVoiceConfigStore();
  const [page, setPage] = createSignal<GeneralPage>(untrack(() => props.entryPage) ?? "list");
  if (untrack(() => props.entryPage)) untrack(() => props.onEntryPageShown());
  let viewEl: HTMLDivElement | undefined;

  const dictationSummary = createMemo(() => {
    if (!voice.loaded() || !voice.engineKnown()) return null;
    const chosen = voiceChoice(voice.config().engine, store()?.dictation()?.enabled ?? null);
    return {
      subtitle: chosen === "off" ? null : VOICE_CHOICE_LABELS[chosen],
      state: onOff(chosen !== "off"),
    };
  });

  const titlesAutoPick = createAutoPick(
    () => {
      const current = store();
      return props.connected && props.harnessCatalog && current?.titles() ? current : null;
    },
    (current) => current.autoPick("ren-thread-titles"),
  );
  const predictionsAutoPick = createAutoPick(
    () => {
      const current = store();
      return props.connected && props.harnessCatalog && current?.predictions() ? current : null;
    },
    (current) => current.autoPick("ren-prompt-predictions"),
  );
  const titlesLackModel = createMemo(() => {
    const titles = store()?.titles();
    return !!titles && lacksFastModel(titles.primary, titlesAutoPick());
  });
  const predictionsLackModel = createMemo(() => {
    const predictions = store()?.predictions();
    return !!predictions && lacksFastModel(predictions.model, predictionsAutoPick());
  });

  const goBack = () => {
    const from = page();
    if (from === "list") return;
    setPage("list");
    requestAnimationFrame(() =>
      viewEl?.querySelector<HTMLElement>(PAGE_ROWS[from])?.focus({ preventScroll: true }),
    );
  };

  const registerPage = usePageCloseGuard(props.onRegisterCloseGuard, {
    isNested: () => page() !== "list",
    back: goBack,
  });

  const banner = () => <HostBanner store={store()} connected={props.connected} />;

  const hostPending = () => {
    const current = store();
    return !current || (!current.loaded() && !current.loadError());
  };

  return (
    <div
      ref={(el) => {
        viewEl = el;
      }}
      class={parts.view}
    >
      <Switch
        fallback={
          <>
            {banner()}
            <SettingsScroll>
              <div class={list.list}>
                <SectionHeader as="h3">Features</SectionHeader>
                <div ref={glideSettingsRows} class={list.groupCard}>
                  <Show when={store()}>
                    {(current) => (
                      <>
                        <Show when={current().visuals()}>
                          {(visuals) => (
                            <FeatureSwitchRow
                              title="Visuals"
                              subtitle="Renders inline charts and interactive mockups"
                              enabled={visuals().enabled}
                              pending={current().pendingVisuals()}
                              connected={props.connected}
                              onToggle={() => void current().toggleVisuals()}
                            />
                          )}
                        </Show>
                        <Show when={current().mainCheckoutAutoUpdate()}>
                          {(autoUpdate) => (
                            <FeatureSwitchRow
                              title="Keep main checkout up to date"
                              subtitle="Fast-forwards clean, idle main checkouts after fetch"
                              enabled={autoUpdate().enabled}
                              pending={current().pendingMainCheckoutAutoUpdate()}
                              connected={props.connected}
                              onToggle={() => void current().toggleMainCheckoutAutoUpdate()}
                            />
                          )}
                        </Show>
                      </>
                    )}
                  </Show>
                  <button
                    type="button"
                    class={list.row}
                    data-dictation
                    onClick={() => setPage("dictation")}
                  >
                    <span class={list.body}>
                      <span class={list.title}>Voice dictation</span>
                      <Show when={dictationSummary()?.subtitle}>
                        {(subtitle) => <span class={list.subtitle}>{subtitle()}</span>}
                      </Show>
                    </span>
                    <Show when={dictationSummary()}>
                      {(summary) => <span class={list.state}>{summary().state}</span>}
                    </Show>
                    <Chevron />
                  </button>
                  <Show when={store()}>
                    {(current) => (
                      <>
                        <Show when={current().titles()}>
                          {(titles) => (
                            <button
                              type="button"
                              class={list.row}
                              data-titles
                              onClick={() => setPage("titles")}
                            >
                              <span class={list.body}>
                                <span class={list.title}>Thread titles</span>
                                <span class={list.subtitle}>
                                  {titlesLackModel()
                                    ? NO_FAST_MODEL
                                    : summarizeThreadTitles(titles(), props.harnessCatalog)}
                                  <SummaryTag harnessId={titles().primary?.provider ?? null} />
                                </span>
                              </span>
                              <span class={list.state}>
                                {onOff(
                                  !titlesLackModel() &&
                                    (current().pendingTitles() ?? titles().enabled),
                                )}
                              </span>
                              <Chevron />
                            </button>
                          )}
                        </Show>
                        <Show when={current().predictions()}>
                          {(predictions) => (
                            <button
                              type="button"
                              class={list.row}
                              data-predictions
                              onClick={() => setPage("predictions")}
                            >
                              <span class={list.body}>
                                <span class={list.title}>Prompt predictions</span>
                                <span class={list.subtitle}>
                                  {predictionsLackModel()
                                    ? NO_FAST_MODEL
                                    : summarizePromptPredictions(
                                        predictions(),
                                        props.harnessCatalog,
                                      )}
                                  <SummaryTag harnessId={predictions().model?.provider ?? null} />
                                </span>
                              </span>
                              <span class={list.state}>
                                {onOff(
                                  !predictionsLackModel() &&
                                    (current().pendingPredictions() ?? predictions().enabled),
                                )}
                              </span>
                              <Chevron />
                            </button>
                          )}
                        </Show>
                      </>
                    )}
                  </Show>
                </div>
                <Show when={hostPending()}>
                  <Show
                    when={props.connected}
                    fallback={
                      <InlineEmpty class={parts.pending}>
                        Host preferences load once connected
                      </InlineEmpty>
                    }
                  >
                    <InlineLoading class={parts.pending} label="Loading host preferences" />
                  </Show>
                </Show>
                <div ref={glideSettingsRows} class={list.groupCard}>
                  <button
                    type="button"
                    class={list.row}
                    data-shortcuts
                    onClick={() => setPage("shortcuts")}
                  >
                    <span class={list.body}>
                      <span class={list.title}>Keyboard shortcuts</span>
                    </span>
                    <Chevron />
                  </button>
                </div>
                <SectionHeader as="h3" class={styles.section}>
                  Updates &amp; about
                </SectionHeader>
                <div class={list.groupCard}>
                  <RenRow updates={props.appUpdates} />
                  <AboutRow />
                </div>
              </div>
            </SettingsScroll>
          </>
        }
      >
        <Match when={page() === "dictation"}>
          <DictationSettings
            client={props.client}
            connected={props.connected}
            onBack={goBack}
            onRequestDialogClose={props.onRequestDialogClose}
            onRegisterCloseGuard={registerPage}
          />
        </Match>
        <Match when={page() === "shortcuts"}>
          <ShortcutsView onBack={goBack} />
        </Match>
        <Match when={page() === "titles" && store()} keyed>
          {(current) => (
            <ThreadTitlesSection
              store={current}
              catalog={props.harnessCatalog}
              autoPick={titlesAutoPick()}
              connected={props.connected}
              banner={banner}
              onBack={goBack}
              onDiscardClose={props.onRequestDialogClose}
              onRegisterCloseGuard={registerPage}
            />
          )}
        </Match>
        <Match when={page() === "predictions" && store()} keyed>
          {(current) => (
            <PromptPredictionsSection
              store={current}
              catalog={props.harnessCatalog}
              autoPick={predictionsAutoPick()}
              connected={props.connected}
              banner={banner}
              onBack={goBack}
              onRegisterCloseGuard={registerPage}
            />
          )}
        </Match>
      </Switch>
    </div>
  );
}
