import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createSignal, createUniqueId, Match, onSettled, Show, Switch } from "solid-js";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import Check from "@lucide/solid/icons/check";
import Folder from "@lucide/solid/icons/folder";
import Mic from "@lucide/solid/icons/mic";
import MonitorSmartphone from "@lucide/solid/icons/monitor-smartphone";
import Server from "@lucide/solid/icons/server";
import { useBootGate } from "../../lib/bootBarrier";
import { shouldCollapseList } from "../../lib/collapsibleList";
import { primaryHostConfig, primaryHostConfigStore } from "../../lib/daemon/hostConfigStore";
import { i18n, t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { getRemoteAccessStore } from "../../lib/platform/remoteAccessStore";
import {
  hostSetupFinished,
  hostSetupSteps,
  type HostSetupItem,
  type HostSetupStep,
} from "../../lib/threads/hostSetup";
import { dictationChoice } from "../../lib/dictation/dictationConfig";
import { getDictationConfigStore } from "../../lib/dictation/dictationConfigStore";
import { glideSettingsRows } from "../settings/settingsGlide";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { EditorialCompactCard, EditorialList } from "../ui/EditorialCard";
import list from "../ui/SettingsList.module.css";
import { NoticeDismiss } from "../ui/Callout";
import styles from "./HostSetupCard.module.css";

const ITEMS = {
  "remote-access": {
    icon: MonitorSmartphone,
    titleKey: "chrome.hostSetup.item.remoteAccessTitle",
    detailKey: "chrome.hostSetup.item.remoteAccessDetail",
  },
  service: {
    icon: Server,
    titleKey: "chrome.hostSetup.item.serviceTitle",
    detailKey: "chrome.hostSetup.item.serviceDetail",
  },
  dictation: {
    icon: Mic,
    titleKey: "chrome.hostSetup.item.dictationTitle",
    detailKey: "chrome.hostSetup.item.dictationDetail",
  },
} as const satisfies Record<HostSetupItem, unknown>;

const DONE_TITLE_KEYS = {
  harness: "chrome.hostSetup.done.harness",
  project: "chrome.hostSetup.done.project",
  "remote-access": "chrome.hostSetup.done.remoteAccess",
  service: "chrome.hostSetup.done.service",
  dictation: "chrome.hostSetup.done.dictation",
} as const satisfies Record<HostSetupStep["id"], string>;

const itemOf = (step: HostSetupStep): HostSetupItem | null =>
  step.id === "harness" || step.id === "project" ? null : step.id;

interface HostSetupCardViewProps {
  steps: readonly HostSetupStep[];
  hostLabel: string | null;
  harnessLabel: string | null;
  as?: "h2" | "h3";
  addProjectRef?: ((button: HTMLButtonElement | undefined) => void) | undefined;
  onAddProject: (byKeyboard?: boolean) => void;
  onOpen: (item: HostSetupItem, opener: HTMLElement) => void;
  onDismiss: () => void;
}

export function HostSetupCardView(props: HostSetupCardViewProps) {
  const [doneOpen, setDoneOpen] = createSignal(false);
  const doneBodyId = createUniqueId();
  const hasProject = createMemo(() =>
    props.steps.some((step) => step.id === "project" && step.done),
  );
  const pendingSteps = createMemo(() => props.steps.filter((step) => !step.done));
  const doneSteps = createMemo(() => props.steps.filter((step) => step.done));
  const collapseDone = createMemo(() => shouldCollapseList(doneSteps().length));
  const doneSummary = createMemo(() =>
    i18n().format.list(
      doneSteps().map((step) => t(DONE_TITLE_KEYS[step.id])),
      { type: "unit", style: "short" },
    ),
  );
  const progress = createMemo(() =>
    hasProject()
      ? t("chrome.hostSetup.progress", {
          done: doneSteps().length,
          total: props.steps.length,
        })
      : null,
  );
  const renderDoneRow = (step: () => HostSetupStep) => (
    <div class={`${list.row} ${styles.done}`}>
      <Check size={14} strokeWidth={2} class={styles.check ?? ""} aria-hidden="true" />
      <span class={list.body}>
        <span class={`${list.title} ${styles.doneTitle}`}>{t(DONE_TITLE_KEYS[step().id])}</span>
      </span>
      <Show when={step().id === "harness" && props.harnessLabel}>
        {(label) => <span class={list.state}>{label()}</span>}
      </Show>
    </div>
  );
  return (
    <Show when={!hostSetupFinished(props.steps)}>
      <EditorialCompactCard
        as={props.as}
        class={styles.card}
        title={
          props.hostLabel
            ? t("chrome.hostSetup.titleNamed", { host: props.hostLabel })
            : t("chrome.hostSetup.titleFallback")
        }
        badge={progress()}
        dismiss={
          <Show when={hasProject()}>
            <NoticeDismiss
              aria-label={t("chrome.hostSetup.dismissAria")}
              onClick={() => props.onDismiss()}
            />
          </Show>
        }
      >
        <EditorialList ref={glideSettingsRows}>
          <Keyed each={pendingSteps()} by={(step) => step.id}>
            {(step) => (
              <Switch>
                <Match when={step().id === "project"}>
                  <div class={list.row}>
                    <Folder
                      size={18}
                      strokeWidth={2}
                      class={`${list.icon} ${styles.next}`}
                      aria-hidden="true"
                    />
                    <span class={list.body}>
                      <span class={list.title}>{t("chrome.hostSetup.addFirstProjectTitle")}</span>
                      <span class={list.subtitle}>
                        {t("chrome.hostSetup.addFirstProjectDetail")}
                      </span>
                    </span>
                    <Button
                      ref={ownedRef((button) => {
                        const register = props.addProjectRef;
                        register?.(button);
                        return () => register?.(undefined);
                      })}
                      variant="primary"
                      size="sm"
                      onClick={(e) => props.onAddProject(isKeyboardActivation(e))}
                    >
                      {t("chrome.hostSetup.addProject")}
                    </Button>
                  </div>
                </Match>
                <Match when={itemOf(step())} keyed>
                  {(item) => {
                    const { icon: Icon, titleKey, detailKey } = ITEMS[item];
                    return (
                      <BaseButton
                        class={list.row}
                        onClick={(e) => props.onOpen(item, e.currentTarget)}
                      >
                        <Icon
                          size={18}
                          strokeWidth={2}
                          class={`${list.icon} ${styles.next}`}
                          aria-hidden="true"
                        />
                        <span class={list.body}>
                          <span class={list.title}>{t(titleKey)}</span>
                          <span class={list.subtitle}>{t(detailKey)}</span>
                        </span>
                        <ArrowUpRight
                          size={14}
                          strokeWidth={1.85}
                          class={list.chevron ?? ""}
                          aria-hidden="true"
                        />
                      </BaseButton>
                    );
                  }}
                </Match>
              </Switch>
            )}
          </Keyed>
          <Show
            when={collapseDone()}
            fallback={
              <Keyed each={doneSteps()} by={(step) => step.id}>
                {renderDoneRow}
              </Keyed>
            }
          >
            <div class={styles.doneGroup}>
              <BaseButton
                class={`${list.row} ${styles.done} ${styles.doneToggle}`}
                aria-expanded={doneOpen() ? "true" : "false"}
                aria-controls={doneBodyId}
                onClick={() => setDoneOpen((open) => !open)}
              >
                <Check size={14} strokeWidth={2} class={styles.check ?? ""} aria-hidden="true" />
                <span class={list.body}>
                  <span
                    class={`${list.title} ${styles.doneTitle}`}
                    data-tooltip={doneSummary()}
                    data-tooltip-overflow="true"
                  >
                    {doneSummary()}
                  </span>
                </span>
                <DisclosureChevron down open={doneOpen()} class={list.chevron} />
              </BaseButton>
              <Disclosure open={doneOpen()} id={doneBodyId} class={styles.doneDisclosure}>
                <div class={styles.doneList}>
                  <Keyed each={doneSteps()} by={(step) => step.id}>
                    {renderDoneRow}
                  </Keyed>
                </div>
              </Disclosure>
            </div>
          </Show>
        </EditorialList>
      </EditorialCompactCard>
    </Show>
  );
}

export default function HostSetupCard(
  props: Omit<HostSetupCardViewProps, "steps"> & {
    needsProject: boolean;
    onMounted?: ((mounted: boolean) => void) | undefined;
  },
) {
  const access = getRemoteAccessStore();
  const dictationConfig = getDictationConfigStore();
  const onMounted = createMemo(() => props.onMounted);
  const hostConfigSettled = () => {
    const store = primaryHostConfigStore();
    return !store || store.loaded() || Boolean(store.error());
  };
  const settled = createMemo(
    () =>
      Boolean(access.status() || access.loadError()) &&
      dictationConfig.loaded() &&
      hostConfigSettled(),
  );

  useBootGate("host-setup", () => props.needsProject || settled());

  onSettled(() => {
    onMounted()?.(true);
    const stopAccess = access.open();
    return () => {
      stopAccess();
      onMounted()?.(false);
    };
  });

  const dictationOff = createMemo(() =>
    dictationConfig.engineKnown()
      ? dictationChoice(
          dictationConfig.config().engine,
          primaryHostConfig()?.features?.dictation.enabled ?? null,
        ) === "off"
      : null,
  );
  const steps = createMemo(() =>
    props.needsProject || settled()
      ? hostSetupSteps({
          needsProject: props.needsProject,
          access: access.status(),
          dictationOff: dictationOff(),
        })
      : [],
  );

  return (
    <HostSetupCardView
      steps={steps()}
      hostLabel={props.hostLabel}
      harnessLabel={props.harnessLabel}
      addProjectRef={props.addProjectRef}
      onAddProject={props.onAddProject}
      onOpen={props.onOpen}
      onDismiss={props.onDismiss}
    />
  );
}
