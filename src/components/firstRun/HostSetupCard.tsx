import { createEffect, createMemo, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import Check from "lucide-solid/icons/check";
import Folder from "lucide-solid/icons/folder";
import Mic from "lucide-solid/icons/mic";
import MonitorSmartphone from "lucide-solid/icons/monitor-smartphone";
import Server from "lucide-solid/icons/server";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { Keyed } from "../../lib/keyed";
import { getRemoteAccessStore } from "../../lib/platform/remoteAccessStore";
import { getSystemStore } from "../../lib/settings/systemStore";
import {
  hostSetupFinished,
  hostSetupSteps,
  type HostSetupItem,
  type HostSetupStep,
} from "../../lib/threads/hostSetup";
import { voiceChoice } from "../../lib/voice/voiceConfig";
import { getVoiceConfigStore } from "../../lib/voice/voiceConfigStore";
import { glideSettingsRows } from "../settings/settingsGlide";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { EditorialCompactCard, EditorialList } from "../ui/EditorialCard";
import list from "../ui/SettingsList.module.css";
import { NoticeDismiss } from "../ui/Callout";
import styles from "./HostSetupCard.module.css";

const ITEMS = {
  "remote-access": {
    icon: MonitorSmartphone,
    title: "Remote access",
    detail: "Open ren from your phone or tablet",
  },
  service: {
    icon: Server,
    title: "Background service",
    detail: "Keep ren running after you close the terminal",
  },
  dictation: {
    icon: Mic,
    title: "Voice dictation",
    detail: "Talk instead of typing",
  },
} satisfies Record<HostSetupItem, unknown>;

const DONE_TITLES: Record<HostSetupStep["id"], string> = {
  harness: "Harness ready",
  project: "First project added",
  "remote-access": "Remote access is on",
  service: "Background service installed",
  dictation: "Voice dictation is on",
};

const itemOf = (step: HostSetupStep): HostSetupItem | null =>
  step.id === "harness" || step.id === "project" ? null : step.id;

interface HostSetupCardViewProps {
  steps: readonly HostSetupStep[];
  hostLabel: string | null;
  harnessLabel: string | null;
  as?: "h2" | "h3";
  onAddProject: (byKeyboard?: boolean) => void;
  onOpen: (item: HostSetupItem, opener: HTMLElement) => void;
  onDismiss: () => void;
}

export function HostSetupCardView(props: HostSetupCardViewProps) {
  const hasProject = createMemo(() =>
    props.steps.some((step) => step.id === "project" && step.done),
  );
  const progress = createMemo(() =>
    hasProject()
      ? `${props.steps.filter((step) => step.done).length} of ${props.steps.length}`
      : null,
  );
  return (
    <Show when={!hostSetupFinished(props.steps)}>
      <EditorialCompactCard
        as={props.as}
        class={styles.card}
        title={props.hostLabel ? `Set up ${props.hostLabel}` : "Finish host setup"}
        badge={progress()}
        dismiss={
          <Show when={hasProject()}>
            <NoticeDismiss aria-label="Dismiss setup" onClick={() => props.onDismiss()} />
          </Show>
        }
      >
        <EditorialList ref={glideSettingsRows}>
          <Keyed each={props.steps} by={(step) => step.id}>
            {(step) => (
              <Switch>
                <Match when={step().done}>
                  <div class={`${list.row} ${styles.done}`}>
                    <Check
                      size={14}
                      strokeWidth={2}
                      class={styles.check ?? ""}
                      aria-hidden="true"
                    />
                    <span class={list.body}>
                      <span class={list.title}>{DONE_TITLES[step().id]}</span>
                    </span>
                    <Show when={step().id === "harness" && props.harnessLabel}>
                      {(label) => <span class={list.state}>{label()}</span>}
                    </Show>
                  </div>
                </Match>
                <Match when={step().id === "project"}>
                  <div class={list.row}>
                    <Folder
                      size={18}
                      strokeWidth={2}
                      class={`${list.icon} ${styles.next}`}
                      aria-hidden="true"
                    />
                    <span class={list.body}>
                      <span class={list.title}>Add your first project</span>
                      <span class={list.subtitle}>Threads run inside a project</span>
                    </span>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={(e) => props.onAddProject(isKeyboardActivation(e))}
                    >
                      Add project
                    </Button>
                  </div>
                </Match>
                <Match when={itemOf(step())} keyed>
                  {(item) => {
                    const { icon: Icon, title, detail } = ITEMS[item];
                    return (
                      <BaseButton
                        class={list.row}
                        onClick={(e) => props.onOpen(item, e.currentTarget)}
                      >
                        <Icon
                          size={18}
                          strokeWidth={2}
                          class={list.icon ?? ""}
                          aria-hidden="true"
                        />
                        <span class={list.body}>
                          <span class={list.title}>{title}</span>
                          <span class={list.subtitle}>{detail}</span>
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
        </EditorialList>
      </EditorialCompactCard>
    </Show>
  );
}

export default function HostSetupCard(
  props: Omit<HostSetupCardViewProps, "steps"> & {
    client: RenDaemonClient | null;
    needsProject: boolean;
  },
) {
  const access = getRemoteAccessStore();
  const voice = getVoiceConfigStore();
  const system = createMemo(() => (props.client ? getSystemStore(props.client) : null));

  onMount(() => onCleanup(access.open()));
  createEffect(() => {
    const store = system();
    if (store && !store.loaded()) void store.load({ reuseConfig: true });
  });

  const settled = createMemo(
    () =>
      Boolean(access.status() || access.loadError()) &&
      voice.loaded() &&
      Boolean(system()?.loaded() || system()?.loadError()),
  );
  const dictationOff = createMemo(() =>
    voice.engineKnown()
      ? voiceChoice(voice.config().engine, system()?.dictation()?.enabled ?? null) === "off"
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
      onAddProject={props.onAddProject}
      onOpen={props.onOpen}
      onDismiss={props.onDismiss}
    />
  );
}
