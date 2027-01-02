import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, merge, onCleanup, onFlush, Show } from "solid-js";
import type { BuiltInSkill, HostSkill } from "@ren/protocol/ren/skills";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { daemonErrorText } from "../../lib/daemon/daemonRpc";
import { t } from "../../lib/i18n/runtime";
import {
  describeSkillHarnesses,
  describeSkillRuns,
  filterHostSkills,
  getHostSkillsStore,
  type HostSkillsStore,
} from "../../lib/settings/hostSkillsStore";
import { bindHostResource, bindVanishedDetailFallback } from "../../lib/settings/hostResource";
import { useCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { clearSearchOnEscape, createSettingsDrilldown } from "../../lib/settings/settingsListPage";
import { Keyed } from "../../lib/keyed";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { createDelayedPending } from "../../lib/pending";
import { Markdown } from "../shared/Markdown";
import { useArmAnnouncement } from "../ui/ArmedButton";
import { Button } from "../ui/Button";
import { useTrailStep } from "../ui/DialogTrail";
import { InlineAction } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import { SearchField } from "../ui/SearchField";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner } from "../ui/Notice";
import { InlineEmpty, MessagePane } from "../ui/EmptyPane";
import { Switch as Toggle } from "../ui/Switch";
import { glideSplitRowsRef } from "./settingsGlide";
import { SplitRow } from "../ui/SplitRow";
import split from "../ui/SplitRow.module.css";
import type { AdminSettingsProps } from "./SettingsDialog";
import { FactList, FactRow, OfflinePane, SettingsAsyncView, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import styles from "./SkillsSettings.module.css";

interface SkillsSettingsProps extends AdminSettingsProps {
  harnessCatalog: readonly HarnessCatalogEntry[];
  hostId: string | null;
  onOpenInstructions: () => void;
}

const confirmLabel = (on: boolean) =>
  on ? t("settings.skills.confirmReplace") : t("settings.skills.confirmDeleteEdits");
const confirmDetail = (on: boolean) =>
  on ? t("settings.skills.replacesCopy") : t("settings.skills.deletesEdits");

function createSkillSwitches(
  store: HostSkillsStore,
  view: () => HTMLElement | undefined,
  visible: (name: string) => boolean,
) {
  let disposed = false;
  let inFlight = 0;
  onCleanup(() => {
    disposed = true;
  });
  const [asking, setAsking] = createSignal<{ name: string; on: boolean; rest: string[] } | null>(
    null,
  );
  const control = (name: string) =>
    view()?.querySelector<HTMLElement>(`[data-skill-control="${CSS.escape(name)}"]`);
  const focus = (name: string) => {
    const el = control(name);
    el?.focus({ preventScroll: true });
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  };
  const focusAfterUpdate = (name: string) => {
    onFlush(() => {
      if (!disposed) focus(name);
    });
  };
  const confirm = createArmConfirm({
    targetKey: () => {
      const name = asking()?.name;
      return name && visible(name) ? name : null;
    },
    onConfirm: (name) => {
      const pending = asking();
      if (!pending) return;
      void press([name, ...pending.rest], pending.on, [name]);
    },
    onCancel: focusAfterUpdate,
  });
  const press = async (
    names: readonly string[],
    on: boolean,
    confirmed: readonly string[] = [],
  ) => {
    const pressed = document.activeElement;
    inFlight++;
    let pending: string[];
    try {
      pending = await store.set(names, on, confirmed);
    } finally {
      inFlight--;
    }
    if (disposed) return;
    const name = pending.at(0);
    const rest = pending.slice(1);
    const stillOwned =
      document.activeElement === pressed ||
      (!pressed?.isConnected && document.activeElement === document.body);
    if (name !== undefined) {
      if (!visible(name)) return;
      confirm.disarm();
      setAsking({ name, on, rest });
      confirm.arm(name);
      if (stillOwned) focusAfterUpdate(name);
      return;
    }
    const firstName = names[0];
    if (
      firstName !== undefined &&
      !pressed?.isConnected &&
      document.activeElement === document.body
    ) {
      focus(firstName);
    }
  };

  return {
    asking: (name: string) => (confirm.isArmed(name) ? asking() : null),
    busy: () => inFlight > 0,
    press: (names: readonly string[], on: boolean) => press(names, on),
    confirm: (name: string) => {
      const held = document.activeElement === control(name);
      confirm.press(name);
      if (held) focusAfterUpdate(name);
    },
    blur: confirm.blur,
  };
}

type SkillSwitches = ReturnType<typeof createSkillSwitches>;

function SkillSwitch(props: {
  skill: BuiltInSkill;
  store: HostSkillsStore;
  switches: SkillSwitches;
  connected: boolean;
}) {
  const name = createMemo(() => props.skill.name);
  const switches = createMemo(() => props.switches);
  useArmAnnouncement(
    () => Boolean(switches().asking(name())),
    () => {
      const asked = switches().asking(name());
      return asked ? confirmLabel(asked.on) : "";
    },
  );
  return (
    <Show
      when={switches().asking(name())}
      fallback={
        <Toggle
          class={split.control}
          checked={props.store.switching().get(name()) ?? props.skill.on}
          aria-label={t("settings.skills.enabledAria", { name: name() })}
          data-skill-control={name()}
          disabled={!props.connected}
          onChange={(next) => void switches().press([name()], next)}
        />
      }
    >
      {(asked) => (
        <Button
          variant="danger"
          size="sm"
          class={`${parts.action} ${split.control}`}
          data-arm={name()}
          data-skill-control={name()}
          aria-label={
            asked().on
              ? t("settings.skills.confirmReplaceAria", { name: name() })
              : t("settings.skills.confirmDeleteAria", { name: name() })
          }
          disabled={!props.connected}
          onKeyDown={(e) => {
            blockRepeatedEnter(e);
          }}
          onClick={() => switches().confirm(name())}
          onBlur={(e) => switches().blur(e)}
        >
          {confirmLabel(asked().on)}
        </Button>
      )}
    </Show>
  );
}

function SkillRow(props: {
  skill: HostSkill;
  warning?: string | null;
  muted?: boolean;
  onOpen: () => void;
  children?: JSX.Element;
}) {
  return (
    <SplitRow
      off={props.muted}
      data-skill={props.skill.name}
      onClick={() => props.onOpen()}
      control={props.children}
    >
      <span class={list.body}>
        <span
          class={list.title}
          translate="no"
          data-tooltip={props.skill.name}
          data-tooltip-overflow="true"
        >
          <bdi>{props.skill.name}</bdi>
        </span>
        <Show
          when={props.warning}
          fallback={
            <Show when={props.skill.description}>
              <span class={`${list.subtitle} ${list.subtitleClamp2}`}>
                {props.skill.description}
              </span>
            </Show>
          }
        >
          <span class={list.subtitle}>{props.warning}</span>
        </Show>
      </span>
      <Show when={!props.skill.modelInvocable}>
        <span class={list.state}>{t("settings.skills.onlyWhenAsked")}</span>
      </Show>
    </SplitRow>
  );
}

function SkillDetail(props: {
  skill: HostSkill;
  store: HostSkillsStore;
  harnessCatalog: readonly HarnessCatalogEntry[];
  client: RenDaemonClient;
  hostId: string | null;
  connected: boolean;
}) {
  const [body, setBody] = createSignal<string | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [attempt, setAttempt] = createSignal(0);
  const name = createMemo(() => props.skill.name);
  bindHostResource(
    () => props.connected && { store: props.store, name: name(), attempt: attempt() },
    async ({ store, name }, isLive) => {
      setBody(null);
      setProblem(null);
      try {
        const next = await store.read(name);
        if (isLive()) setBody(next);
      } catch (err) {
        if (isLive())
          setProblem(t("settings.skills.loadSkillMdFailed", { error: daemonErrorText(err) }));
      }
    },
  );

  return (
    <>
      <ErrorBanner
        class={parts.banner}
        message={problem()}
        action={t("settings.actions.retry")}
        disabled={!props.connected}
        onAction={() => setAttempt((n) => n + 1)}
      />
      <SettingsScroll tabindex={0} role="region" aria-label={props.skill.name}>
        <div class={list.list}>
          <Show when={props.skill.description}>
            <p class={parts.lead} data-selectable="true">
              {props.skill.description}
            </p>
          </Show>
          <div class={list.groupCard}>
            <FactList>
              <Show when={props.harnessCatalog.length > 0 || props.skill.providers.length === 0}>
                <FactRow label={t("settings.nav.harnesses")}>
                  {describeSkillHarnesses(props.skill, props.harnessCatalog)}
                </FactRow>
              </Show>
              <Show when={props.skill.providers.length > 0}>
                <FactRow label={t("settings.skills.fact.runs")}>
                  {describeSkillRuns(props.skill)}
                </FactRow>
              </Show>
              <Show when={props.skill.paths.length > 0}>
                <FactRow label={t("settings.skills.fact.path")} mono full>
                  {props.skill.paths.join("\n")}
                </FactRow>
              </Show>
            </FactList>
          </div>
          <Show when={body()}>
            {(text) => (
              <>
                <SectionHeader as="h3" translate="no">
                  SKILL.md
                </SectionHeader>
                <div class={styles.document} data-host-id={props.hostId ?? ""}>
                  <Markdown
                    text={text()}
                    compact
                    hostId={props.hostId}
                    readFile={props.client.readFile}
                  />
                </div>
              </>
            )}
          </Show>
        </div>
      </SettingsScroll>
    </>
  );
}

function SkillsView(props: SkillsSettingsProps & { client: RenDaemonClient }) {
  const currentStore = createMemo(() => getHostSkillsStore(props.client));
  const store = merge(() => currentStore());
  const connected = createMemo(() => props.connected);
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal<string | null>(null);
  let viewEl: HTMLDivElement | undefined;
  const drilldown = createSettingsDrilldown({ getRoot: () => viewEl });
  const turningOn = createDelayedPending(() => store.switching().size > 1);

  bindHostResource(
    () => props.connected && currentStore(),
    (current) => {
      void current.reload();
    },
  );

  const builtIn = createMemo(() => filterHostSkills(store.skills()?.builtIn ?? [], query()));
  const personal = createMemo(() => filterHostSkills(store.skills()?.personal ?? [], query()));
  const allOff = () => store.skills()?.builtIn.every((skill) => !skill.on) ?? false;
  const openSkill = createMemo(() => {
    const all = store.skills();
    const skills: HostSkill[] = all ? [...all.builtIn, ...all.personal] : [];
    return skills.find((skill) => skill.name === selected()) ?? null;
  });

  const visible = (name: string) => !openSkill() && builtIn().some((skill) => skill.name === name);
  const switches = createMemo(() => {
    const current = currentStore();
    void connected();
    return createSkillSwitches(current, () => viewEl, visible);
  });

  const goBack = () => {
    const name = selected();
    setSelected(null);
    if (name) drilldown.focusSelector(`[data-skill="${CSS.escape(name)}"]`, { reveal: true });
  };

  bindVanishedDetailFallback({
    inDetail: () => selected() !== null,
    loaded: () => Boolean(store.skills()),
    found: () => openSkill() !== null,
    onVanished: goBack,
  });

  useCloseGuard(
    (guard) => props.onRegisterCloseGuard(guard),
    (reason) => {
      if (reason !== "escape") return false;
      if (selected() !== null) goBack();
      else if (query()) clearSearchOnEscape(viewEl, () => setQuery(""));
      else return false;
      return true;
    },
  );

  useTrailStep({
    label: () => openSkill()?.name ?? t("settings.skills.fallbackTitle"),
    back: goBack,
    when: () => openSkill() !== null,
  });

  const listView = () => (
    <>
      <div class={parts.search}>
        <p class={`${parts.lead} ${parts.searchLead}`}>{t("settings.skills.lead")}</p>
        <SearchField
          variant="inline"
          query={query()}
          onQuery={setQuery}
          placeholder={t("settings.skills.searchPlaceholder")}
          aria-label={t("settings.skills.searchAria")}
        />
      </div>
      <SettingsScroll>
        <div class={list.list}>
          <Show when={builtIn().length > 0}>
            <SectionHeader
              as="h3"
              action={
                <Show when={allOff() && !query()}>
                  <Button
                    variant="ghost"
                    size="sm"
                    pending={turningOn()}
                    disabled={!props.connected}
                    aria-disabled={store.switching().size > 0 ? "true" : undefined}
                    onClick={() => {
                      const skills = store.skills();
                      if (!skills || switches().busy()) return;
                      void switches().press(
                        skills.builtIn.map((skill) => skill.name),
                        true,
                      );
                    }}
                  >
                    {t("settings.skills.turnAllOn")}
                  </Button>
                </Show>
              }
            >
              {t("settings.skills.section.builtIn")}
            </SectionHeader>
            <div ref={glideSplitRowsRef()} class={list.groupCard} data-skill-group="built-in">
              <Keyed each={builtIn()} by={(skill) => skill.name}>
                {(skill) => {
                  const warning = createMemo(() => {
                    const asked = switches().asking(skill().name);
                    return asked && confirmDetail(asked.on);
                  });
                  return (
                    <SkillRow
                      skill={skill()}
                      warning={warning()}
                      muted={!(store.switching().get(skill().name) ?? skill().on)}
                      onOpen={() => setSelected(skill().name)}
                    >
                      <SkillSwitch
                        skill={skill()}
                        store={store}
                        switches={switches()}
                        connected={props.connected}
                      />
                    </SkillRow>
                  );
                }}
              </Keyed>
            </div>
          </Show>
          <Show when={personal().length > 0 || !query()}>
            <SectionHeader as="h3" meta={personal().length || undefined}>
              {t("settings.skills.section.yours")}
            </SectionHeader>
            <Show
              when={personal().length > 0}
              fallback={
                <InlineEmpty class={parts.listInset}>{t("settings.skills.yoursEmpty")}</InlineEmpty>
              }
            >
              <div ref={glideSplitRowsRef()} class={list.groupCard} data-skill-group="personal">
                <Keyed each={personal()} by={(skill) => skill.name}>
                  {(skill) => <SkillRow skill={skill()} onOpen={() => setSelected(skill().name)} />}
                </Keyed>
              </div>
            </Show>
          </Show>
          <Show when={!query()}>
            <p class={parts.crossLink}>
              <Localized
                id="settings.skills.useInstructionsPrompt"
                slots={{
                  action: (label) => (
                    <InlineAction onClick={() => props.onOpenInstructions()}>{label}</InlineAction>
                  ),
                }}
              />
            </p>
          </Show>
          <Show when={query() && builtIn().length + personal().length === 0}>
            <MessagePane
              title={t("settings.harnesses.noMatches", { query: query().trim() })}
              detail={t("settings.skills.tryAnotherWord")}
            />
          </Show>
        </div>
      </SettingsScroll>
    </>
  );

  return (
    <div
      ref={(el) => {
        viewEl = el;
      }}
      class={parts.view}
    >
      <ErrorBanner
        class={parts.banner}
        message={store.actionError()}
        onDismiss={() => store.dismissError()}
      />
      <ErrorBanner
        class={parts.banner}
        message={(() => {
          const err = store.skills() ? store.loadError() : null;
          return err ? t("settings.skills.refreshFailed", { error: err }) : null;
        })()}
        action={t("settings.actions.retry")}
        disabled={!props.connected}
        onAction={() => void store.reload()}
      />
      <SettingsAsyncView
        when={store.skills()}
        loadingLabel={t("settings.skills.loading")}
        connected={props.connected}
        offlineFirst
        offlineDetail={t("settings.skills.offlineDetail")}
        error={store.loadError()}
        errorTitle={t("settings.skills.loadErrorTitle")}
        onRetry={() => void store.reload()}
      >
        <Show when={openSkill()} fallback={listView()}>
          {(skill) => (
            <SkillDetail
              skill={skill()}
              store={currentStore()}
              harnessCatalog={props.harnessCatalog}
              client={props.client}
              hostId={props.hostId}
              connected={props.connected}
            />
          )}
        </Show>
      </SettingsAsyncView>
    </div>
  );
}

export default function SkillsSettings(props: SkillsSettingsProps) {
  return (
    <Show when={props.client} fallback={<OfflinePane />}>
      {(client) => <SkillsView {...props} client={client()} />}
    </Show>
  );
}
