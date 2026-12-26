import { createMemo, createSignal, Match, Show, Switch, untrack } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import { createAnimationFrames } from "../../lib/platform/clock";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { createAutoPick, lacksFastModel, noFastModelLabel } from "../../lib/settings/autoModel";
import {
  ENABLED_LOCALES,
  isSupportedLocale,
  LOCALE_AUTONYMS,
  PSEUDO_LOCALE,
  PSEUDO_LOCALE_AUTONYM,
  SYSTEM_LANGUAGE_PREFERENCE,
  type LanguagePreference,
} from "../../lib/i18n/locales";
import { i18n, localePreference, setLanguagePreference, t } from "../../lib/i18n/runtime";
import { nativeShell } from "../../lib/platform/platform";
import { summarizePromptPredictions, summarizeThreadTitles } from "../../lib/settings/systemAdmin";
import { getSystemStore } from "../../lib/settings/systemStore";
import { setSurface, surface, type Surface } from "../../lib/surface";
import { VOICE_CHOICE_LABELS } from "../../lib/voice/voiceChoice";
import { voiceChoice } from "../../lib/voice/voiceConfig";
import { usePageCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { getVoiceConfigStore } from "../../lib/voice/voiceConfigStore";
import { BaseButton } from "../ui/BaseButton";
import { AccountTag } from "../ui/AccountTag";
import { SectionHeader } from "../ui/SectionHeader";
import { Select } from "../ui/Select";
import { glideSettingsRows, glideSplitRows } from "./settingsGlide";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner, InlineEmpty, InlineLoading } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import { Tabs, type TabItem } from "../ui/Tabs";
import DictationSettings from "./DictationSettings";
import { PromptPredictionsSection } from "./PromptPredictionsSection";
import type { AdminSettingsProps, GeneralEntryPage } from "./SettingsDialog";
import { HostBanner, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";
import { ThreadTitlesSection } from "./ThreadTitlesSection";

type GeneralPage = "list" | "titles" | "predictions" | GeneralEntryPage;

const SURFACE_ITEMS: readonly TabItem<Surface>[] = [
  {
    id: "slate",
    get label() {
      return t("settings.general.surface.slate");
    },
  },
  {
    id: "amoled",
    get label() {
      return t("settings.general.surface.black");
    },
  },
];

const PAGE_ROWS: Record<Exclude<GeneralPage, "list">, string> = {
  dictation: "[data-dictation]",
  titles: '[data-titles] button:not([role="switch"])',
  predictions: '[data-predictions] button:not([role="switch"])',
};

function Chevron() {
  return (
    <ChevronRight size={15} strokeWidth={1.85} class={list.chevron ?? ""} aria-hidden="true" />
  );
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

interface GeneralSettingsProps extends AdminSettingsProps {
  harnessCatalog: readonly HarnessCatalogEntry[];
  entryPage: GeneralEntryPage | null;
  onEntryPageShown: () => void;
  onRequestDialogClose: () => void;
}

export default function GeneralSettings(props: GeneralSettingsProps) {
  const frames = createAnimationFrames();
  const store = createMemo(() => (props.client ? getSystemStore(props.client) : null));
  const currentSurface = createMemo(() => surface());
  const shell = nativeShell();
  const [pendingLanguage, setPendingLanguage] = createSignal<LanguagePreference | null>(null);
  const [languageError, setLanguageError] = createSignal<string | null>(null);
  let languageSwitchSeq = 0;
  const languageOptions = createMemo(() => [
    { value: SYSTEM_LANGUAGE_PREFERENCE, label: t("settings.general.language.system") },
    ...ENABLED_LOCALES.map((locale) => ({
      value: locale,
      label: LOCALE_AUTONYMS[locale],
    })),
  ]);
  const activeLanguageLabel = createMemo(() => {
    const current = i18n().locale;
    return current === PSEUDO_LOCALE ? PSEUDO_LOCALE_AUTONYM : LOCALE_AUTONYMS[current];
  });
  const nativeLanguageGuidance = () =>
    shell?.platform === "ios"
      ? t("settings.general.language.nativeIos")
      : t("settings.general.language.nativeMacos");
  const handleLanguageChange = async (next: string) => {
    const pref =
      next === SYSTEM_LANGUAGE_PREFERENCE
        ? SYSTEM_LANGUAGE_PREFERENCE
        : isSupportedLocale(next)
          ? next
          : null;
    if (!pref) return;
    const seq = ++languageSwitchSeq;
    setPendingLanguage(pref);
    setLanguageError(null);
    const result = await setLanguagePreference(pref);
    if (seq !== languageSwitchSeq) return;
    setPendingLanguage(null);
    if (!result.ok && !result.stale) {
      setLanguageError(result.error);
    }
  };
  const voice = getVoiceConfigStore();
  const [page, setPage] = createSignal<GeneralPage>(untrack(() => props.entryPage) ?? "list");
  if (untrack(() => props.entryPage)) untrack(() => props.onEntryPageShown());
  let viewEl: HTMLDivElement | undefined;

  const dictationLabel = createMemo(() => {
    if (!voice.loaded() || !voice.engineKnown()) return null;
    const chosen = voiceChoice(voice.config().engine, store()?.dictation()?.enabled ?? null);
    return VOICE_CHOICE_LABELS[chosen];
  });

  const titlesAutoPick = createAutoPick(
    () => {
      const current = store();
      return props.connected && current?.titles() ? current : null;
    },
    (current) => current.autoPick("ren-thread-titles"),
  );
  const predictionsAutoPick = createAutoPick(
    () => {
      const current = store();
      return props.connected && current?.predictions() ? current : null;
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
    frames.replace(() =>
      viewEl?.querySelector<HTMLElement>(PAGE_ROWS[from])?.focus({ preventScroll: true }),
    );
  };

  const registerPage = usePageCloseGuard((guard) => props.onRegisterCloseGuard(guard), {
    isNested: () => page() !== "list",
    back: goBack,
  });

  const banner = () => <HostBanner store={store()} connected={props.connected} />;

  const hostPending = () => {
    const current = store();
    return !current || (!current.loaded() && !current.loadError());
  };

  const hasThreadAssistance = () => Boolean(store()?.titles() || store()?.predictions());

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
            <ErrorBanner
              class={parts.banner}
              message={languageError()}
              dismissible
              onDismiss={() => setLanguageError(null)}
            />
            <SettingsScroll>
              <div class={list.list}>
                <SectionHeader as="h3">
                  {t("settings.general.section.readingAndInput")}
                </SectionHeader>
                <div ref={glideSettingsRows} class={list.groupCard}>
                  <div class={list.row} data-surface-row="">
                    <div class={list.body}>
                      <span class={list.title}>{t("settings.general.surface.title")}</span>
                      <span class={list.subtitle}>{t("settings.general.surface.subtitle")}</span>
                    </div>
                    <Tabs
                      variant="rail"
                      aria-label={t("settings.general.surface.title")}
                      items={SURFACE_ITEMS}
                      value={currentSurface()}
                      onChange={setSurface}
                    />
                  </div>
                  <div
                    class={`${list.row} ${shell ? "" : (parts.selectRow ?? "")}`}
                    data-language-row=""
                    data-language-native={shell ? shell.platform : undefined}
                  >
                    <div class={list.body}>
                      <span class={list.title}>{t("settings.language.title")}</span>
                      <span class={list.subtitle}>
                        {shell ? nativeLanguageGuidance() : t("settings.general.language.subtitle")}
                      </span>
                    </div>
                    <Show
                      when={shell}
                      fallback={
                        <Select
                          class={parts.rowSelect}
                          aria-label={t("settings.language.title")}
                          value={pendingLanguage() ?? localePreference()}
                          options={languageOptions()}
                          onChange={(value) => void handleLanguageChange(value)}
                        />
                      }
                    >
                      <span class={list.state} data-selectable="true">
                        {activeLanguageLabel()}
                      </span>
                    </Show>
                  </div>
                  <Show when={store()?.visuals()}>
                    {(visuals) => (
                      <div class={list.row}>
                        <div class={list.body}>
                          <span class={list.title}>{t("settings.general.visuals.title")}</span>
                          <span class={list.subtitle}>
                            {t("settings.general.visuals.subtitle")}
                          </span>
                        </div>
                        <Toggle
                          checked={store()?.pendingVisuals() ?? visuals().enabled}
                          aria-label={t("settings.general.visuals.title")}
                          disabled={store()?.pendingVisuals() !== null || !props.connected}
                          onChange={() => void store()?.toggleVisuals()}
                        />
                      </div>
                    )}
                  </Show>
                  <BaseButton
                    class={list.row}
                    data-dictation=""
                    onClick={() => setPage("dictation")}
                  >
                    <span class={list.body}>
                      <span class={list.title}>{t("settings.dictation.title")}</span>
                      <span class={list.subtitle}>{t("settings.general.dictation.subtitle")}</span>
                    </span>
                    <Show when={dictationLabel()}>
                      {(label) => <span class={list.state}>{label()}</span>}
                    </Show>
                    <Chevron />
                  </BaseButton>
                </div>

                <Show when={hasThreadAssistance()}>
                  <SectionHeader as="h3">
                    {t("settings.general.section.threadAssistance")}
                  </SectionHeader>
                  <div ref={glideSplitRows} class={list.groupCard}>
                    <Show when={store()?.titles()}>
                      {(titles) => {
                        const enabled = () =>
                          !titlesLackModel() && (store()?.pendingTitles() ?? titles().enabled);
                        return (
                          <SplitRow
                            rowData={{ "data-titles": "" }}
                            onClick={() => setPage("titles")}
                            control={
                              <Toggle
                                class={split.control}
                                checked={enabled()}
                                disabled={
                                  titlesLackModel() ||
                                  store()?.pendingTitles() !== null ||
                                  !props.connected
                                }
                                aria-label={t("settings.threadTitles.title")}
                                onChange={() => void store()?.toggleTitles()}
                              />
                            }
                          >
                            <span class={list.body}>
                              <span class={list.title}>{t("settings.threadTitles.title")}</span>
                              <span class={list.subtitle}>
                                <Show
                                  when={titlesLackModel()}
                                  fallback={summarizeThreadTitles(titles(), props.harnessCatalog)}
                                >
                                  {noFastModelLabel()}
                                </Show>
                                <SummaryTag harnessId={titles().primary?.provider ?? null} />
                              </span>
                            </span>
                          </SplitRow>
                        );
                      }}
                    </Show>
                    <Show when={store()?.predictions()}>
                      {(predictions) => {
                        const enabled = () =>
                          !predictionsLackModel() &&
                          (store()?.pendingPredictions() ?? predictions().enabled);
                        return (
                          <SplitRow
                            rowData={{ "data-predictions": "" }}
                            onClick={() => setPage("predictions")}
                            control={
                              <Toggle
                                class={split.control}
                                checked={enabled()}
                                disabled={
                                  predictionsLackModel() ||
                                  store()?.pendingPredictions() !== null ||
                                  !props.connected
                                }
                                aria-label={t("settings.promptPredictions.title")}
                                onChange={() => void store()?.togglePredictions()}
                              />
                            }
                          >
                            <span class={list.body}>
                              <span class={list.title}>
                                {t("settings.promptPredictions.title")}
                              </span>
                              <span class={list.subtitle}>
                                <Show
                                  when={predictionsLackModel()}
                                  fallback={summarizePromptPredictions(
                                    predictions(),
                                    props.harnessCatalog,
                                  )}
                                >
                                  {noFastModelLabel()}
                                </Show>
                                <SummaryTag harnessId={predictions().model?.provider ?? null} />
                              </span>
                            </span>
                          </SplitRow>
                        );
                      }}
                    </Show>
                  </div>
                </Show>

                <Show when={hostPending()}>
                  <Show
                    when={props.connected}
                    fallback={
                      <InlineEmpty class={parts.pending}>
                        {t("settings.general.hostPrefsOffline")}
                      </InlineEmpty>
                    }
                  >
                    <InlineLoading
                      class={parts.pending}
                      label={t("settings.general.loadingHostPrefs")}
                    />
                  </Show>
                </Show>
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
