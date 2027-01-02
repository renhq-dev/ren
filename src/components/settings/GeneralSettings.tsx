import { createMemo, createSignal, lazy, Match, Show, Switch, untrack } from "solid-js";
import { bindObserver } from "../../lib/interaction/reactive";
import ChevronRight from "@lucide/solid/icons/chevron-right";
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
} from "../../lib/i18n/locales";
import {
  i18n,
  localePreference,
  pendingLocalePreference,
  setLanguagePreference,
  t,
} from "../../lib/i18n/runtime";
import { nativeShell } from "../../lib/platform/platform";
import { summarizePromptPredictions, summarizeThreadTitles } from "../../lib/settings/systemAdmin";
import { getSystemStore } from "../../lib/settings/systemStore";
import { setSurface, surface, type Surface } from "../../lib/surface";
import { DICTATION_CHOICE_LABELS } from "../../lib/dictation/dictationChoice";
import { dictationChoice } from "../../lib/dictation/dictationConfig";
import { usePageCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { getDictationConfigStore } from "../../lib/dictation/dictationConfigStore";
import { AccountTag } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { SectionHeader } from "../ui/SectionHeader";
import { Select } from "../ui/Select";
import { glideSettingsRowsRef, glideSplitRowsRef } from "./settingsGlide";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner } from "../ui/Notice";
import { InlineEmpty, InlineLoading } from "../ui/EmptyPane";
import { Switch as Toggle } from "../ui/Switch";
import { Tabs, type TabItem } from "../ui/Tabs";
import { LazyBoundary } from "../shared/LazyBoundary";
import { PromptPredictionsSection } from "./PromptPredictionsSection";
import type { AdminSettingsProps, GeneralEntryPage } from "./SettingsDialog";
import { HostBanner, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";
import { ThreadTitlesSection } from "./ThreadTitlesSection";

const DictationSettings = lazy(() => import("./DictationSettings"));
const preloadDictationSettings = () => {
  void DictationSettings.preload().catch(() => {});
};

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
  const [languageError, setLanguageError] = createSignal<string | null>(null);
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
    setLanguageError(null);
    const result = await setLanguagePreference(pref);
    if (!result.ok && !result.stale) {
      setLanguageError(result.error);
    }
  };
  const dictationConfig = getDictationConfigStore();
  const [page, setPage] = createSignal<GeneralPage>(untrack(() => props.entryPage) ?? "list");
  bindObserver(
    () => props.entryPage,
    (entry) => {
      setPage(entry);
      props.onEntryPageShown();
    },
  );
  let viewEl: HTMLDivElement | undefined;

  const dictationLabel = createMemo(() => {
    if (!dictationConfig.loaded() || !dictationConfig.engineKnown()) return null;
    const chosen = dictationChoice(
      dictationConfig.config().engine,
      store()?.dictation()?.enabled ?? null,
    );
    return DICTATION_CHOICE_LABELS[chosen];
  });

  const isAutoDetailPage = () => page() === "titles" || page() === "predictions";
  const needsAutoPick = createMemo(() => {
    const current = store();
    if (!props.connected || !current) return false;
    const titles = current.titles();
    const predictions = current.predictions();
    if (!titles && !predictions) return false;
    if (isAutoDetailPage()) return true;
    return (Boolean(titles) && !titles?.primary) || (Boolean(predictions) && !predictions?.model);
  });
  const autoPickSource = createMemo(() => (needsAutoPick() ? store() : null));
  const autoPick = createAutoPick(
    autoPickSource,
    (current) => current.autoPick("ren-thread-titles"),
    () => props.harnessCatalog,
    isAutoDetailPage,
  );
  const titlesLackModel = createMemo(() => {
    const titles = store()?.titles();
    return !!titles && lacksFastModel(titles.primary, autoPick());
  });
  const predictionsLackModel = createMemo(() => {
    const predictions = store()?.predictions();
    return !!predictions && lacksFastModel(predictions.model, autoPick());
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

  const banner = () => (
    <HostBanner
      store={store()}
      connected={props.connected}
      sources={["config"]}
      onRetry={() => void store()?.loadConfig()}
    />
  );

  const hasThreadAssistance = () => Boolean(store()?.titles() || store()?.predictions());
  const hostPending = createMemo(() => !hasThreadAssistance() && !store()?.loadError(["config"]));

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
                <div ref={glideSettingsRowsRef()} class={list.groupCard}>
                  <div class={list.row} data-surface-row="">
                    <div class={list.body}>
                      <span class={list.title}>{t("settings.general.surface.title")}</span>
                      <span id="settings-surface-desc" class={list.subtitle}>
                        {t("settings.general.surface.subtitle")}
                      </span>
                    </div>
                    <Tabs
                      variant="rail"
                      aria-label={t("settings.general.surface.title")}
                      aria-describedby="settings-surface-desc"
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
                      <span id="settings-language-desc" class={list.subtitle}>
                        {shell ? nativeLanguageGuidance() : t("settings.general.language.subtitle")}
                      </span>
                    </div>
                    <Show
                      when={shell}
                      fallback={
                        <Select
                          class={parts.rowSelect}
                          aria-label={t("settings.language.title")}
                          aria-describedby="settings-language-desc"
                          value={pendingLocalePreference() ?? localePreference()}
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
                          <span id="settings-visuals-desc" class={list.subtitle}>
                            {t("settings.general.visuals.subtitle")}
                          </span>
                        </div>
                        <Toggle
                          checked={store()?.pendingVisuals() ?? visuals().enabled}
                          aria-label={t("settings.general.visuals.title")}
                          aria-describedby="settings-visuals-desc"
                          disabled={store()?.pendingVisuals() !== null || !props.connected}
                          onChange={() => void store()?.toggleVisuals()}
                        />
                      </div>
                    )}
                  </Show>
                  <BaseButton
                    class={list.row}
                    data-dictation=""
                    onPointerEnter={preloadDictationSettings}
                    onFocus={preloadDictationSettings}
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
                  <div ref={glideSplitRowsRef()} class={list.groupCard}>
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
                                aria-describedby="settings-titles-desc"
                                onChange={() => void store()?.toggleTitles()}
                              />
                            }
                          >
                            <span class={list.body}>
                              <span class={list.title}>{t("settings.threadTitles.title")}</span>
                              <span id="settings-titles-desc" class={list.subtitle}>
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
                                aria-describedby="settings-predictions-desc"
                                onChange={() => void store()?.togglePredictions()}
                              />
                            }
                          >
                            <span class={list.body}>
                              <span class={list.title}>
                                {t("settings.promptPredictions.title")}
                              </span>
                              <span id="settings-predictions-desc" class={list.subtitle}>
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
                      class={parts.pendingLoading}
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
          <LazyBoundary
            title={t("settings.dialog.loadPageFailed", { page: t("settings.dictation.title") })}
            label={t("settings.dialog.loadingPage", { page: t("settings.dictation.title") })}
          >
            <DictationSettings
              client={props.client}
              connected={props.connected}
              onBack={goBack}
              onRequestDialogClose={props.onRequestDialogClose}
              onRegisterCloseGuard={registerPage}
            />
          </LazyBoundary>
        </Match>
        <Match when={page() === "titles" && store()} keyed>
          {(current) => (
            <ThreadTitlesSection
              store={current}
              catalog={props.harnessCatalog}
              autoPick={autoPick()}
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
              autoPick={autoPick()}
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
