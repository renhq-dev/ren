import { createEffect, createMemo, Show, untrack, useContext } from "solid-js";
import type { RenAgent } from "@ren/client";
import ArrowUp from "@lucide/solid/icons/arrow-up";
import ListPlus from "@lucide/solid/icons/list-plus";
import Mic from "@lucide/solid/icons/mic";
import Plus from "@lucide/solid/icons/plus";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import Square from "@lucide/solid/icons/square";
import { deliveryPlan, type DeliveryMode } from "../../lib/composer/composerDelivery";
import { t } from "../../lib/i18n/runtime";
import type { createComposerDrafts } from "../../lib/composer/composerDrafts";
import type { createComposerSettings } from "../../lib/composer/composerSettings";
import { blockRepeatedEnter, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { dictationAvailable } from "../../lib/voice/hostDictation";
import type { AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { PrimaryHostContext } from "../../lib/daemon/hostRef";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import { closesOptionsMenu, optionsToolbarMode, toolbarOptions } from "../../lib/harnesses/options";
import { describeWakePill, resolveWakeTargets } from "../../lib/threads/subscriptions";
import { createDelayedPending } from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import type { RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import type { Profile } from "../../lib/harnesses/profiles";
import type { PromptRequest } from "../../lib/composer/prompts";
import {
  describeLooserPermissions,
  describeSendButton,
} from "../../lib/composer/pendingHarnessSwitch";
import { Button } from "../ui/Button";
import type { createComposerDictation } from "./composerDictation";
import { ContextMeter } from "./ContextMeter";
import type { DraftProjectDefault } from "../../lib/threads/newThreadStore";
import { ModelPicker } from "./ModelPicker";
import { OptionButtons, OptionsPicker } from "./OptionsPicker";
import { PermissionsPicker } from "./PermissionsPicker";
import { ReasoningPicker } from "./ReasoningPicker";
import { HostLabelContext } from "../ui/HostTag";
import { WAKE_PILL_RESERVE, WakePill } from "./WakePill";
import styles from "./Composer.module.css";

export type PickerMenuId =
  | "model"
  | "reasoning"
  | "permissions"
  | "options"
  | "context"
  | `option:${string}`;

type ComposerDrafts = ReturnType<typeof createComposerDrafts>;
type ComposerSettings = ReturnType<typeof createComposerSettings>;
type ComposerDictation = ReturnType<typeof createComposerDictation>;

interface ComposerToolbarProps {
  toolbarRef: (el: HTMLDivElement) => void;
  client: RoutedRenDaemonClient | null;
  thread: RenAgent | null;
  threads: readonly RenAgent[];
  threadId: string | null;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly AlternateAccount[] | undefined;
  profiles: readonly Profile[];
  drafts: ComposerDrafts;
  settings: ComposerSettings;
  dictation: ComposerDictation;
  prompts: readonly PromptRequest[];
  projectDefault?: DraftProjectDefault | null | undefined;
  isDraftMode: boolean;
  isCreating: boolean;
  isCreatePending: boolean;
  isHostOffline: boolean;
  isOffline: boolean;
  isRunning: boolean;
  isSending: boolean;
  inputLocked: boolean;
  canSubmitDraft: boolean;
  draftBlockedReason?: string | null | undefined;
  columnWidth: number | null;
  openMenu: PickerMenuId | null;
  onSetOpenMenu: (menu: PickerMenuId | null) => void;
  onSetPickerOpen: (menu: PickerMenuId, open: boolean) => void;
  onSubmit: (mode: DeliveryMode) => void;
}

export function ComposerToolbar(props: ComposerToolbarProps) {
  const primaryHostId = useContext(PrimaryHostContext);
  const hostLabelFor = useContext(HostLabelContext);
  let fileInputEl: HTMLInputElement | undefined;

  const drafts = createMemo(() => props.drafts);
  const dictation = createMemo(() => props.dictation);
  const setPickerOpen = createMemo(() => props.onSetPickerOpen);
  const submit = createMemo(() => props.onSubmit);
  const currentHarness = createMemo(() =>
    props.isDraftMode ? null : (props.thread?.provider ?? null),
  );
  const threadId = createMemo(() => props.threadId);
  const isCreating = createMemo(() => props.isCreating);
  const inputLocked = createMemo(() => props.inputLocked);
  const answersPrompt = createMemo(() => props.prompts.length > 0);
  const createBusy = createMemo(() => props.isCreatePending && drafts().hasContent());
  const createSlow = createDelayedPending(createBusy);

  const wakeTargets = createMemo(() => {
    const id = threadId();
    return id ? resolveWakeTargets(id, props.threads, primaryHostId()) : [];
  });
  const wakePill = createMemo(() => describeWakePill(wakeTargets(), threadId(), hostLabelFor));

  const optionsMode = createMemo(() =>
    optionsToolbarMode(
      props.settings.harnessOptions().length,
      props.columnWidth,
      wakePill() ? WAKE_PILL_RESERVE : 0,
    ),
  );

  let prevOptionsMode = untrack(optionsMode);
  createEffect(
    optionsMode,
    (mode) => {
      const previous = prevOptionsMode;
      prevOptionsMode = mode;
      if (
        closesOptionsMenu(
          untrack(() => props.openMenu),
          previous,
          mode,
        )
      ) {
        props.onSetOpenMenu(null);
      }
    },
    { defer: true },
  );

  const contextOpen = createMemo(() => props.openMenu === "context");
  const openOptionKey = createMemo(() => {
    const menu = props.openMenu;
    return menu?.startsWith("option:") ? menu.slice(7) : null;
  });

  const sendPlan = createMemo(() => deliveryPlan(props.settings.transferPlan(), props.prompts));
  const sendButton = createMemo(() =>
    describeSendButton({
      draft: props.isDraftMode,
      running: props.isRunning,
      plan: sendPlan(),
      blocked: props.draftBlockedReason,
    }),
  );

  const offline = createMemo(() => props.isOffline || !props.client);
  const deliveryBlocked = createMemo(
    () =>
      offline() ||
      dictation().active() ||
      props.isSending ||
      drafts().reading() ||
      drafts().uploading(),
  );
  const sendDisabled = createMemo(
    () =>
      deliveryBlocked() ||
      inputLocked() ||
      isCreating() ||
      sendPlan()?.issue === "model" ||
      (props.isDraftMode ? !props.canSubmitDraft : !drafts().hasContent()),
  );
  const sendTooltip = createMemo(() =>
    drafts().uploading()
      ? t("composer.toolbar.waitingForUploads")
      : (sendButton().title ?? sendButton().label),
  );
  const stopping = createMemo(() => {
    const id = threadId();
    return Boolean(id && drafts().isStopping(id));
  });
  const stopDisabled = createMemo(() => offline() || stopping() || props.isCreatePending);
  const stopTooltip = createMemo(() =>
    props.isCreatePending ? t("composer.toolbar.startingThread") : t("composer.toolbar.stop"),
  );
  const stopSlow = createDelayedPending(stopping);
  const stopThread = () => {
    const id = threadId();
    if (!id) return;
    haptic("confirm");
    void drafts().stopThread(id);
  };

  return (
    <div ref={(el) => props.toolbarRef(el)} class={styles.toolbar} inert={dictation().active()}>
      <div class={styles.leftActions}>
        <input
          ref={(el) => {
            fileInputEl = el;
          }}
          type="file"
          name="attachments"
          multiple
          class={styles.hiddenInput}
          onChange={(e) => {
            const files = e.currentTarget.files;
            if (files && files.length > 0 && !inputLocked()) drafts().addFiles(files);
            e.currentTarget.value = "";
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="lg"
          icon
          class={styles.attachBtn}
          disabled={props.inputLocked}
          onClick={() => {
            if (!isCreating()) fileInputEl?.click();
          }}
          aria-label={t("composer.toolbar.attachFiles")}
          data-tooltip={t("composer.toolbar.attachFiles")}
        >
          <Plus size={18} strokeWidth={2} />
        </Button>
        <ModelPicker
          projectDefault={props.projectDefault}
          harness={props.settings.effectiveHarness()}
          currentHarness={currentHarness()}
          harnesses={props.harnessCatalog}
          alternateAccounts={props.alternateAccounts}
          profiles={props.profiles}
          matchedProfileId={props.settings.matchedProfileId()}
          pending={Boolean(props.settings.pendingHarnessSwitch())}
          applying={props.settings.applyingModel()}
          entry={props.settings.effectiveEntry()}
          activeModel={props.settings.activeModel()}
          value={props.settings.selection().modelId}
          onSelectModel={props.settings.pickModel}
          onSelectProfile={props.settings.pickProfile}
          disabled={props.isHostOffline}
          open={props.openMenu === "model"}
          onOpenChange={(v) => setPickerOpen()("model", v)}
        />
        <ReasoningPicker
          activeModel={props.settings.activeModel()}
          value={props.settings.reasoningId()}
          applying={props.settings.applyingReasoning()}
          onChange={props.settings.pickReasoning}
          disabled={props.isHostOffline}
          open={props.openMenu === "reasoning"}
          onOpenChange={(v) => setPickerOpen()("reasoning", v)}
        />
        <PermissionsPicker
          permissions={props.settings.permissions()}
          value={props.settings.selection().permissionId}
          unresolved={props.settings.unresolvedPermissions()}
          applying={props.settings.applyingPermissions()}
          currentPermissionId={props.settings.currentPermissionId()}
          note={describeLooserPermissions(props.settings.pendingHarnessSwitch())}
          onChange={props.settings.pickPermissions}
          disabled={props.isHostOffline}
          open={props.openMenu === "permissions"}
          onOpenChange={(v) => setPickerOpen()("permissions", v)}
        />
        <Show when={optionsMode() === "toolbar" && toolbarOptions(props.settings.harnessOptions())}>
          {(options) => (
            <OptionButtons
              options={options()}
              values={props.settings.optionValues()}
              defaults={props.settings.optionDefaults()}
              onChange={props.settings.pickOptions}
              pending={props.settings.optionsPending()}
              applying={props.settings.applyingOptions()}
              disabled={props.isHostOffline}
              openKey={openOptionKey()}
              onOpenChange={(key, v) => setPickerOpen()(`option:${key}`, v)}
            />
          )}
        </Show>
        <Show when={optionsMode() === "overflow"}>
          <OptionsPicker
            options={props.settings.harnessOptions()}
            values={props.settings.optionValues()}
            defaults={props.settings.optionDefaults()}
            onChange={props.settings.pickOptions}
            pending={props.settings.optionsPending()}
            applying={props.settings.applyingOptions()}
            disabled={props.isHostOffline}
            open={props.openMenu === "options"}
            onOpenChange={(v) => setPickerOpen()("options", v)}
          />
        </Show>
        <Show when={optionsMode() === null && props.settings.optionsReserving()}>
          <Button
            type="button"
            variant="ghost"
            size="md"
            icon
            class={styles.optionsSlot}
            disabled
            aria-busy="true"
            aria-label={t("composer.toolbar.loadingOptions")}
            data-tooltip={t("composer.toolbar.loadingOptions")}
          >
            <SlidersHorizontal size={16} strokeWidth={1.85} />
          </Button>
        </Show>
      </div>

      <div class={styles.actions}>
        <Show when={wakePill()}>
          {(pill) => <WakePill class={styles.wakePill} pill={pill()} />}
        </Show>
        <Show when={threadId()} keyed>
          {(_id) => (
            <ContextMeter
              class={styles.contextMeter}
              lastUsage={props.thread?.lastUsage}
              open={contextOpen()}
              onOpenChange={(v) => setPickerOpen()("context", v)}
            />
          )}
        </Show>
        <Show when={dictationAvailable()}>
          <Button
            type="button"
            variant="ghost"
            size="lg"
            icon
            class={styles.micBtn}
            disabled={!dictation().ready()}
            onKeyDown={(e) => {
              blockRepeatedEnter(e);
            }}
            onClick={(e) => dictation().toggle(isKeyboardActivation(e))}
            aria-label={t("composer.toolbar.dictate")}
            data-tooltip={t("composer.toolbar.dictate")}
          >
            <Mic size={17} strokeWidth={2} />
          </Button>
        </Show>

        <Show
          when={
            props.isRunning &&
            drafts().hasContent() &&
            !props.settings.pendingHarnessSwitch() &&
            !answersPrompt()
          }
        >
          <Button
            type="button"
            variant="secondary"
            size="lg"
            icon
            class={styles.queueBtn}
            disabled={deliveryBlocked()}
            onClick={() => submit()("queue")}
            aria-label={t("composer.toolbar.queueMessage")}
            data-tooltip={t("composer.toolbar.queueTooltip")}
          >
            <ListPlus size={17} strokeWidth={2} />
          </Button>
        </Show>

        <Show
          when={(props.isRunning || props.isCreatePending) && !drafts().hasContent()}
          fallback={
            <Button
              type="submit"
              variant="primary"
              size="lg"
              icon
              disabled={sendDisabled()}
              pending={createSlow()}
              aria-busy={createBusy() ? "true" : undefined}
              aria-label={sendButton().label}
              data-tooltip={sendTooltip()}
            >
              <ArrowUp size={18} strokeWidth={2} />
            </Button>
          }
        >
          <Button
            type="button"
            variant="danger"
            size="lg"
            icon
            disabled={stopDisabled()}
            pending={stopSlow()}
            onClick={stopThread}
            aria-label={t("composer.toolbar.stopThread")}
            data-tooltip={stopTooltip()}
          >
            <Square size={14} fill="currentColor" strokeWidth={0} />
          </Button>
        </Show>
      </div>
    </div>
  );
}
