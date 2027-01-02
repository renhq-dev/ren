import { createMemo, Errored, lazy, Loading, onSettled, Show, untrack } from "solid-js";
import Folder from "@lucide/solid/icons/folder";
import X from "@lucide/solid/icons/x";
import type { ProjectLocationDefaults } from "../../lib/sidebar/sidebar";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { formatCrashEntry, recordClientCrash } from "../../lib/platform/crashLog";
import { isCoarsePointer } from "../../lib/platform/media";
import { describeLocationTrigger, type DraftHostPicker } from "../../lib/composer/locationTrigger";
import { t } from "../../lib/i18n/runtime";
import { createPressToggle, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { attachOverlay } from "../../lib/interaction/overlay";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import type { NewThreadCatalog } from "../../lib/locations/locationCatalog";
import type { LocationHost } from "../../lib/locations/locationFlow";
import type { LocationPresentation } from "../../lib/locations/locationSurface";
import type { NewWorktreeOptions } from "../../lib/locations/worktreeOptions";
import { CrashDetails } from "../shared/CrashDetails";
import { MessagePane, PaneAction } from "../ui/EmptyPane";
import { BaseButton } from "../ui/BaseButton";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { Pill } from "../ui/Pill";
import { LocationHostMenu } from "./LocationHostMenu";
import { LocationTriggerButton } from "./LocationTriggerButton";
import styles from "./NewThreadLocationBar.module.css";

const LocationPicker = lazy(() => import("./LocationPicker"));
export const preloadLocationPicker = () => LocationPicker.preload();

export type { DraftHostPicker } from "../../lib/composer/locationTrigger";

export interface NewThreadLocationBarProps {
  catalog: NewThreadCatalog;
  defaults?: ProjectLocationDefaults | null | undefined;
  location: NewThreadLocation | null;
  chosenLocation: NewThreadLocation | null;
  worktreeOptions: NewWorktreeOptions | null;
  draftWorktreeOptions: NewWorktreeOptions | null;
  defaultBaseBranch: (projectId: string) => string | null;
  host: LocationHost;
  hostPicker?: DraftHostPicker | null | undefined;
  hostOnly?: boolean | undefined;
  projectSetup?: "pending" | HTMLButtonElement | undefined;
  connected: boolean;
  isMobile: boolean;
  bottomInset?: number;
  unavailable?: boolean;
  openRequest?: { seq: number; byKeyboard: boolean } | null;
  folderName?: string | null;
  onClearFolder?: () => void;
  onSelectLocation: (location: NewThreadLocation, options?: NewWorktreeOptions | null) => void;
  onDonePicker?: () => void;
}

export function NewThreadLocationBar(props: NewThreadLocationBarProps) {
  const hostOnly = createMemo(() => Boolean(props.hostOnly));
  const projectSetup = createMemo(() => props.projectSetup);
  const hostPicker = createMemo(() => props.hostPicker ?? null);
  const draftCatalog = createMemo(() => props.catalog);
  const draftLocation = createMemo(() => props.location);
  const defaultBaseBranch = createMemo(() => props.defaultBaseBranch);
  const connected = createMemo(() => props.connected);
  const onDonePicker = createMemo(() => props.onDonePicker);
  const onClearFolder = createMemo(() => props.onClearFolder);
  const folderName = createMemo(() => (!hostOnly() && onClearFolder() ? props.folderName : null));
  const bottomInset = createMemo(() => props.bottomInset);
  const [presentation, setPresentation] = createKeyedSignal(
    hostOnly,
    (): LocationPresentation => "closed",
  );
  const pickerOpen = createMemo(() => presentation() === "picker");
  let triggerEl: HTMLButtonElement | undefined;
  const triggerView = createMemo(() =>
    describeLocationTrigger({
      catalog: draftCatalog(),
      location: draftLocation(),
      worktreeOptions: props.worktreeOptions,
      defaultBaseBranch: defaultBaseBranch(),
      connected: connected(),
      hostPicker: hostPicker(),
      hostOnly: hostOnly(),
      projectSetup: Boolean(projectSetup()),
      unavailable: props.unavailable,
    }),
  );

  const showTrigger = createMemo(() => triggerView().showTrigger);
  const triggerButton = () => {
    if (showTrigger()) return triggerEl;
    const setup = projectSetup();
    return setup === "pending" ? undefined : setup;
  };

  const [request, setRequest] = createKeyedSignal(
    hostOnly,
    (): { byKeyboard: boolean } | null => null,
  );
  const expanded = createMemo(() => pickerOpen() || !!request());
  const pickerMounted = createMemo<boolean>((mounted = false) => mounted || expanded());
  const trigger = createPressToggle(expanded);
  const close = () => {
    setRequest(null);
    setPresentation("closed");
  };
  const clickTrigger = (e: MouseEvent) => {
    const byKeyboard = isKeyboardActivation(e);
    if (trigger.closes(e) || (byKeyboard && request())) close();
    else setRequest({ byKeyboard });
  };
  bindObserver(
    () => props.openRequest,
    (req) => {
      if (!hostOnly() && presentation() === "closed") setRequest(req);
    },
    { defer: true },
  );
  let failed = false;
  const PendingPicker = () => {
    onSettled(() =>
      attachOverlay({
        modal: false,
        contains: (target) => triggerButton()?.contains(target) ?? false,
        opener: triggerButton,
        onClose: () => {
          if (!failed) setRequest(null);
        },
      }),
    );
    return null;
  };
  return (
    <div class={styles.wrap}>
      <LocationHostMenu
        hostOnly={hostOnly()}
        hostPicker={hostPicker()}
        bottomInset={bottomInset()}
        pickerOpen={pickerOpen()}
        onBeforeOpen={close}
        onDonePicker={onDonePicker()}
      />

      <Show when={showTrigger()}>
        <LocationTriggerButton
          view={triggerView()}
          open={expanded()}
          buttonRef={(el) => {
            triggerEl = el;
          }}
          onPointerDown={() => {
            void preloadLocationPicker().catch(() => {});
            trigger.press();
          }}
          onClick={clickTrigger}
        />
      </Show>

      <Show when={folderName()}>
        {(folder) => (
          <Pill class={styles.folderChip} data-folder-chip="">
            <Folder
              size={13}
              strokeWidth={1.85}
              class={styles.folderChipIcon ?? ""}
              aria-hidden="true"
            />
            <span
              class={styles.folderChipLabel}
              data-tooltip={folder()}
              data-tooltip-overflow="true"
            >
              {folder()}
            </span>
            <BaseButton
              class={styles.folderChipRemove}
              aria-label={t("composer.location.moveToInbox")}
              data-tooltip={t("composer.location.moveToInbox")}
              onClick={(e) => {
                const hadFocus = document.activeElement === e.currentTarget;
                const byKeyboard = isKeyboardActivation(e);
                onClearFolder()?.();
                if (hadFocus && (byKeyboard || !isCoarsePointer())) {
                  triggerButton()?.focus({ preventScroll: true });
                }
              }}
            >
              <X size={12} strokeWidth={2} />
            </BaseButton>
          </Pill>
        )}
      </Show>

      <Show when={pickerMounted()}>
        <Errored
          fallback={(readError) => {
            failed = true;
            const entry = recordClientCrash("lazy-boundary", readError(), {
              boundary: untrack(() => t("composer.location.pickerLoadError")),
            });
            return (
              <Dialog
                when={expanded()}
                sheet={props.isMobile}
                byKeyboard={request()?.byKeyboard}
                data-host-id={props.catalog.hostId ?? ""}
                class={styles.formDialog}
                aria-label={t("composer.location.chooseLocation")}
                returnFocus={triggerButton}
                onClose={close}
              >
                {() => (
                  <>
                    <DialogHeader
                      title={t("composer.location.chooseLocation")}
                      closeLabel={t("composer.location.closePicker")}
                      onClose={close}
                    />
                    <MessagePane error title={t("composer.location.pickerLoadError")}>
                      <PaneAction onClick={() => window.location.reload()}>
                        {t("ui.actions.reload")}
                      </PaneAction>
                      <CrashDetails details={formatCrashEntry(entry)} />
                    </MessagePane>
                  </>
                )}
              </Dialog>
            );
          }}
        >
          <Loading
            fallback={
              <Show when={request()}>
                <PendingPicker />
              </Show>
            }
          >
            <LocationPicker
              {...props}
              trigger={triggerButton}
              triggerView={triggerView()}
              presentation={presentation()}
              setPresentation={setPresentation}
              request={request()}
              onConsume={() => setRequest(null)}
            />
          </Loading>
        </Errored>
      </Show>
    </div>
  );
}
