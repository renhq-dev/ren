import { createEffect, createMemo, on, Show, useContext } from "solid-js";
import type { RenAgent } from "@ren/client";
import ArrowUp from "lucide-solid/icons/arrow-up";
import ListPlus from "lucide-solid/icons/list-plus";
import Mic from "lucide-solid/icons/mic";
import Plus from "lucide-solid/icons/plus";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import Square from "lucide-solid/icons/square";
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
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { Profile } from "../../lib/harnesses/profiles";
import type { PromptRequest } from "../../lib/composer/prompts";
import {
  describeLooserPermissions,
  describeSendButton,
} from "../../lib/composer/pendingHarnessSwitch";
import { AccountTag } from "../ui/AccountTag";
import { Button } from "../ui/Button";
import type { createComposerDictation } from "./composerDictation";
import { ContextMeter } from "./ContextMeter";
import type { DraftProjectDefault } from "../../lib/threads/newThreadStore";
import { ModelPicker } from "./ModelPicker";
import { OptionButtons, OptionsPicker } from "./OptionsPicker";
import { PermissionsPicker } from "./PermissionsPicker";
import { ReasoningPicker } from "./ReasoningPicker";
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
  client: RenDaemonClient | null;
  thread: RenAgent | null;
  threads: readonly RenAgent[];
  threadId: string | null;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly AlternateAccount[] | undefined;
  profiles: readonly Profile[];
  hostLabel?: string | null | undefined;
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
  let fileInputEl: HTMLInputElement | undefined;

  const threadId = createMemo(() => props.threadId);
  const isCreating = createMemo(() => props.isCreating);
  const inputLocked = createMemo(() => props.inputLocked);
  const answersPrompt = createMemo(() => props.prompts.length > 0);
  const createBusy = createMemo(() => props.isCreatePending && props.drafts.hasContent());
  const createSlow = createDelayedPending(createBusy);

  const wakeTargets = createMemo(() => {
    const id = threadId();
    return id ? resolveWakeTargets(id, props.threads, primaryHostId()) : [];
  });
  const wakePill = createMemo(() => describeWakePill(wakeTargets()));

  const optionsMode = createMemo(() =>
    optionsToolbarMode(
      props.settings.harnessOptions().length,
      props.columnWidth,
      wakePill() ? WAKE_PILL_RESERVE : 0,
    ),
  );

  createEffect(
    on(
      optionsMode,
      (mode, previous) => {
        if (closesOptionsMenu(props.openMenu, previous ?? null, mode)) props.onSetOpenMenu(null);
      },
      { defer: true },
    ),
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

  const stopping = createMemo(() => {
    const id = threadId();
    return Boolean(id && props.drafts.isStopping(id));
  });
  const stopSlow = createDelayedPending(stopping);
  const stopThread = () => {
    const id = threadId();
    if (!id) return;
    haptic("confirm");
    void props.drafts.stopThread(id);
  };

  return (
    <div ref={(el) => props.toolbarRef(el)} class={styles.toolbar} inert={props.dictation.active()}>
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
            if (files && files.length > 0 && !inputLocked()) props.drafts.addFiles(files);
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
          currentHarness={props.isDraftMode ? null : (props.thread?.provider ?? null)}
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
          onOpenChange={(v) => props.onSetPickerOpen("model", v)}
        />
        <ReasoningPicker
          activeModel={props.settings.activeModel()}
          value={props.settings.reasoningId()}
          applying={props.settings.applyingReasoning()}
          onChange={props.settings.pickReasoning}
          disabled={props.isHostOffline}
          open={props.openMenu === "reasoning"}
          onOpenChange={(v) => props.onSetPickerOpen("reasoning", v)}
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
          onOpenChange={(v) => props.onSetPickerOpen("permissions", v)}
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
              onOpenChange={(key, v) => props.onSetPickerOpen(`option:${key}`, v)}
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
            onOpenChange={(v) => props.onSetPickerOpen("options", v)}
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
        <Show when={props.hostLabel}>
          {(host) => <AccountTag label={host()} class={styles.hostTag} />}
        </Show>
        <Show when={wakePill()}>
          {(pill) => <WakePill class={styles.wakePill} pill={pill()} />}
        </Show>
        <Show when={threadId()} keyed>
          {(_id) => (
            <ContextMeter
              class={styles.contextMeter}
              lastUsage={props.thread?.lastUsage}
              open={contextOpen()}
              onOpenChange={(v) => props.onSetPickerOpen("context", v)}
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
            disabled={!props.dictation.ready()}
            onKeyDown={(e) => {
              blockRepeatedEnter(e);
            }}
            onClick={(e) => props.dictation.toggle(isKeyboardActivation(e))}
            aria-label={t("composer.toolbar.dictate")}
            data-tooltip={t("composer.toolbar.dictate")}
          >
            <Mic size={17} strokeWidth={2} />
          </Button>
        </Show>

        <Show
          when={
            props.isRunning &&
            props.drafts.hasContent() &&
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
            disabled={
              props.dictation.active() ||
              props.isSending ||
              props.drafts.reading() ||
              props.drafts.uploading() ||
              props.isOffline ||
              !props.client
            }
            onClick={() => props.onSubmit("queue")}
            aria-label={t("composer.toolbar.queueMessage")}
            data-tooltip={t("composer.toolbar.queueTooltip")}
          >
            <ListPlus size={17} strokeWidth={2} />
          </Button>
        </Show>

        <Show
          when={(props.isRunning || props.isCreatePending) && !props.drafts.hasContent()}
          fallback={
            <Button
              type="submit"
              variant="primary"
              size="lg"
              icon
              disabled={
                (props.isDraftMode ? !props.canSubmitDraft : !props.drafts.hasContent()) ||
                props.dictation.active() ||
                props.inputLocked ||
                props.isCreating ||
                sendPlan()?.issue === "model" ||
                props.isSending ||
                props.drafts.reading() ||
                props.drafts.uploading() ||
                props.isOffline ||
                !props.client
              }
              pending={createSlow()}
              aria-busy={createBusy() || undefined}
              aria-label={sendButton().label}
              data-tooltip={
                props.drafts.uploading()
                  ? t("composer.toolbar.waitingForUploads")
                  : (sendButton().title ?? sendButton().label)
              }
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
            disabled={props.isOffline || !props.client || stopping() || props.isCreatePending}
            pending={stopSlow()}
            onClick={stopThread}
            aria-label={t("composer.toolbar.stopThread")}
            data-tooltip={
              props.isCreatePending
                ? t("composer.toolbar.startingThread")
                : t("composer.toolbar.stop")
            }
          >
            <Square size={14} fill="currentColor" strokeWidth={0} />
          </Button>
        </Show>
      </div>
    </div>
  );
}
