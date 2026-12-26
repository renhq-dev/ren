import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  Show,
  untrack,
  type Accessor,
} from "solid-js";
import CalendarClock from "lucide-solid/icons/calendar-clock";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Pencil from "lucide-solid/icons/pencil";
import Plus from "lucide-solid/icons/plus";
import type { RegisteredAlternateAccount } from "../../../lib/harnesses/accountRegistry";
import { resolveHarnessIdentity } from "../../../lib/harnesses/harnessAccounts";
import { t } from "../../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../../lib/interaction/keyGuards";
import { createStableOrder } from "../../../lib/interaction/stableOrder";
import { Keyed } from "../../../lib/keyed";
import { resolveModelBrand, resolveModelIconLabel } from "../../../lib/harnesses/models";
import { describeCadenceInZone } from "../../../lib/settings/scheduleCron";
import { listScheduleProjects } from "../../../lib/settings/scheduleDraft";
import {
  formatScheduleState,
  type Schedule,
  type TimeContext,
} from "../../../lib/settings/schedules";
import { createSchedulesStore, type SchedulesStore } from "../../../lib/settings/schedulesStore";
import { BaseButton } from "../../ui/BaseButton";
import { AccountTag } from "../../ui/AccountTag";
import { Button } from "../../ui/Button";
import dialogHeader from "../../ui/DialogHeader.module.css";
import { useDialogTrail, useTrailRoot, useTrailStep } from "../../ui/DialogTrail";
import { ModelIcon } from "../../ui/ModelIcon";
import { LiveDot } from "../../ui/LiveDot";
import { glideSettingsRows } from "../settingsGlide";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../../ui/States";
import { ScheduleDetail } from "./ScheduleDetail";
import { ScheduleEditor, type ScheduleEditorStep } from "./ScheduleEditor";
import type { HarnessCatalogEntry } from "../../../lib/harnesses/models";
import {
  useCloseGuard,
  type RegisterCloseGuard,
  type SettingsCloseGuard,
} from "../../../lib/settings/settingsDirtyGuard";
import { HeaderAddButton, SettingsScroll } from "../SettingsParts";
import parts from "../SettingsParts.module.css";
import list from "../../ui/SettingsList.module.css";
import type { SchedulesSettingsData } from "../../../lib/settings/settingsData";
import styles from "./SchedulesSettings.module.css";

export type { SchedulesSettingsData };

const DEVICE_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

interface SchedulesSettingsProps extends SchedulesSettingsData {
  open: boolean;
  isMobile: boolean;
  panelEl: () => HTMLElement | undefined;
  keepStore: (create: () => SchedulesStore) => SchedulesStore;
  onRegisterCloseGuard: RegisterCloseGuard;
  onRequestDialogClose: () => void;
}

function ScheduleRow(props: {
  schedule: Schedule;
  time: TimeContext;
  catalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
  onOpen: (e: MouseEvent) => void;
}) {
  const isOff = () => props.schedule.status !== "active";
  const identity = createMemo(() =>
    resolveHarnessIdentity(props.schedule.provider, props.catalog, props.alternateAccounts),
  );
  const cadence = () => describeCadenceInZone(props.schedule.cadence, props.time);
  return (
    <BaseButton
      data-schedule-id={props.schedule.id}
      class={`${list.row} ${styles.row} ${isOff() ? `${list.off} ${styles.rowOff}` : ""}`}
      onClick={(e) => props.onOpen(e)}
    >
      <ModelIcon
        brand={resolveModelBrand(
          props.schedule.model,
          props.schedule.provider,
          identity().parentHarnessByAccountId,
        )}
        label={resolveModelIconLabel(
          props.catalog,
          props.schedule.provider,
          props.schedule.model,
          identity().parentHarnessByAccountId,
        )}
        size={18}
        monochrome={isOff()}
        class={list.icon}
      />
      <span class={list.body}>
        <span class={styles.rowLine}>
          <span class={styles.rowTitleGroup}>
            <span class={`${list.title} ${styles.rowTitle}`}>{props.schedule.title}</span>
            <AccountTag label={identity().accountTag} />
          </span>
          <Show
            when={props.schedule.isRunning}
            fallback={
              <span class={styles.rowState}>{formatScheduleState(props.schedule, props.time)}</span>
            }
          >
            <span class={`${styles.rowState} ${styles.rowRunning}`}>
              <LiveDot />
              {t("settings.schedules.liveBadge")}
            </span>
          </Show>
        </span>
        <span class={styles.rowMeta}>
          <span class={styles.rowSummary}>
            <span class={styles.rowCadence} data-tooltip={cadence()} data-tooltip-overflow="true">
              {cadence()}
            </span>
            <Show when={props.schedule.locationName}>
              {(location) => (
                <span
                  class={styles.rowLocation}
                  data-tooltip={location()}
                  data-tooltip-overflow="true"
                >
                  {location()}
                </span>
              )}
            </Show>
          </span>
          <Show when={props.schedule.lastRunFailed}>
            <span class={styles.rowFailed}>{t("settings.schedules.lastRunFailed")}</span>
          </Show>
        </span>
      </span>
      <ChevronRight size={15} strokeWidth={1.85} class={list.chevron ?? ""} aria-hidden="true" />
    </BaseButton>
  );
}

export const openSchedulesStore = (data: SchedulesSettingsData, isOpen: () => boolean) =>
  createSchedulesStore({
    client: () => data.client,
    clientEpoch: () => data.clientEpoch,
    connState: () => data.connState,
    isOpen,
    reconnect: () => data.onReconnect(),
  });

export default function SchedulesSettings(props: SchedulesSettingsProps) {
  const store = untrack(() => {
    const keepStore = props.keepStore;
    return keepStore(() => openSchedulesStore(props, () => props.open));
  });
  const trail = useDialogTrail();
  const [openId, setOpenId] = createSignal<string | null>(null);
  const [editing, setEditing] = createSignal<{ id: string | null; byKeyboard: boolean } | null>(
    null,
  );
  const projects = createMemo(() => listScheduleProjects(props.projects));
  const pinnedSchedules = createStableOrder({
    items: () => store.schedules() ?? [],
    key: (schedule) => schedule.id,
    when: () => props.open && store.schedules() !== null,
    resetKey: () => [props.hostId ?? "", props.clientEpoch].join(":"),
    onAdd: "append",
    onRemove: "drop",
  });
  const hasScheduleRows = () => pinnedSchedules().length > 0;
  const selected = createMemo(
    () => store.schedules()?.find((schedule) => schedule.id === openId()) ?? null,
  );
  const detail = createMemo<Schedule | null>((prev) => selected() ?? prev, null);
  const time = createMemo<TimeContext>(() => ({
    nowMs: store.nowMs(),
    timeZone: DEVICE_TIME_ZONE,
  }));
  const bannerTitle = () => {
    const error = store.actionError();
    return error && error.id !== openId() ? error.title : null;
  };
  const topBanner = () => {
    if (editing()) return null;
    if (selected()) return store.actionError()?.message ?? null;
    if (hasScheduleRows()) return null;
    return store.actionError()?.message ?? (store.schedules() === null ? null : store.loadError());
  };
  const listBanner = () =>
    !editing() && !selected() && hasScheduleRows()
      ? (store.actionError()?.message ?? store.loadError())
      : null;
  const detailLoadError = () =>
    !editing() && selected() && !store.actionError() ? store.loadError() : null;
  let listEl: HTMLDivElement | undefined;
  let newEl: HTMLButtonElement | undefined;
  let listScrollTop = 0;
  let editorGuard: SettingsCloseGuard | null = null;
  let editorStep: ScheduleEditorStep | null = null;
  let exitByKeyboard = false;

  const openSchedule = (id: string, byKeyboard: boolean) => {
    listScrollTop = listEl?.scrollTop ?? 0;
    store.clearActionError();
    setOpenId(id);
    (byKeyboard ? trail?.backEl() : props.panelEl())?.focus({ preventScroll: true });
  };

  const showList = (byKeyboard: boolean) => {
    const id = openId();
    setOpenId(null);
    if (listEl) listEl.scrollTop = listScrollTop;
    const row =
      byKeyboard && id
        ? props.panelEl()?.querySelector<HTMLElement>(`[data-schedule-id="${CSS.escape(id)}"]`)
        : null;
    (row ?? props.panelEl())?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  };

  const back = (byKeyboard: boolean) => {
    store.clearActionError();
    showList(byKeyboard);
  };

  const openEditor = (id: string | null, byKeyboard = false) => {
    if (!id) listScrollTop = listEl?.scrollTop ?? 0;
    store.clearActionError();
    setEditing({ id, byKeyboard });
  };

  const closeEditor = (savedId: string | null, byKeyboard: boolean) => {
    const wasNew = editing()?.id === null;
    batch(() => {
      setEditing(null);
      if (savedId) setOpenId(savedId);
    });
    if (wasNew && !savedId) {
      if (listEl) listEl.scrollTop = listScrollTop;
      ((byKeyboard ? newEl : null) ?? props.panelEl())?.focus({ preventScroll: true });
      return;
    }
    (byKeyboard ? trail?.backEl() : props.panelEl())?.focus({ preventScroll: true });
  };

  useTrailRoot({
    action: () => (
      <Show when={(store.schedules()?.length ?? 0) > 0}>
        <HeaderAddButton
          ref={(el) => {
            newEl = el;
          }}
          label={t("settings.schedules.newSchedule")}
          isMobile={props.isMobile}
          disabled={!store.connected()}
          onClick={(e) => openEditor(null, isKeyboardActivation(e))}
        />
      </Show>
    ),
  });
  useTrailStep({
    when: () => selected() !== null,
    focus: false,
    label: () => selected()?.title ?? "",
    back,
    action: () => (
      <Show when={!editing() && selected()?.status !== "completed"}>
        <Button
          icon
          size="xs"
          variant="ghost"
          class={dialogHeader.iconAction}
          disabled={!store.connected() || store.pending() !== null || store.startingId() !== null}
          aria-label={t("settings.schedules.editScheduleAria")}
          data-tooltip={t("settings.schedules.editScheduleAria")}
          onClick={(e) => {
            const item = selected();
            if (item) openEditor(item.id, isKeyboardActivation(e));
          }}
        >
          <Pencil size={15} strokeWidth={1.85} />
        </Button>
      </Show>
    ),
  });
  useTrailStep({
    when: () => editing() !== null,
    focus: false,
    label: () => (editing()?.id ? t("settings.actions.edit") : t("settings.schedules.newSchedule")),
    busy: store.saving,
    confirming: () => editorStep?.confirming() ?? false,
    back: (byKeyboard) => {
      exitByKeyboard = byKeyboard;
      editorStep?.back(byKeyboard);
    },
  });

  useCloseGuard(
    (guard) => props.onRegisterCloseGuard(guard),
    (reason, departing) => {
      if (editing()) {
        if (reason === "close") return editorGuard?.("close", departing) ?? true;
        exitByKeyboard = true;
        editorGuard?.("escape");
        exitByKeyboard = editorStep?.confirming() ?? false;
        return true;
      }
      if (reason !== "escape" || !selected()) return false;
      back(true);
      return true;
    },
  );

  createEffect(
    on(selected, (current, previous) => {
      if (previous && !current && openId()) showList(false);
    }),
  );

  const renderRow = (schedule: Accessor<Schedule>) => (
    <ScheduleRow
      schedule={schedule()}
      time={time()}
      catalog={props.harnessCatalog}
      alternateAccounts={props.alternateAccounts}
      onOpen={(e) => openSchedule(schedule().id, isKeyboardActivation(e))}
    />
  );

  const renderStage = () => (
    <Show
      when={store.loadError()}
      fallback={<LoadingPane label={t("settings.schedules.loading")} />}
    >
      {(message) => (
        <MessagePane
          error
          title={t("settings.schedules.loadErrorTitle")}
          detail={message()}
          class={styles.stage}
        >
          <PaneAction onClick={store.retry}>{t("settings.actions.retry")}</PaneAction>
        </MessagePane>
      )}
    </Show>
  );

  const renderEmpty = () => (
    <MessagePane
      icon={<CalendarClock size={18} strokeWidth={1.85} aria-hidden="true" />}
      title={t("settings.schedules.emptyTitle")}
      detail={t("settings.schedules.emptyDetail")}
      class={styles.stage}
    >
      <PaneAction
        primary
        ref={(el: HTMLButtonElement) => {
          newEl = el;
        }}
        disabled={!store.connected()}
        onClick={(e) => openEditor(null, isKeyboardActivation(e))}
      >
        <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
        {t("settings.schedules.newSchedule")}
      </PaneAction>
    </MessagePane>
  );

  return (
    <div class={parts.view}>
      <ErrorBanner
        class={parts.banner}
        title={bannerTitle()}
        message={topBanner()}
        action={store.actionError() ? undefined : t("settings.actions.retry")}
        dismissible
        onAction={() => store.retry()}
        onDismiss={() => store.actionError() && store.clearActionError()}
      />
      <Show when={store.schedules()} fallback={renderStage()}>
        <Show when={hasScheduleRows()} fallback={editing() ? null : renderEmpty()}>
          <SettingsScroll
            ref={(el) => {
              listEl = el;
            }}
            hidden={selected() !== null || editing() !== null}
          >
            <div class={list.list}>
              <p class={parts.lead}>{t("settings.schedules.lead")}</p>
              <div ref={glideSettingsRows} class={list.groupCard}>
                <Keyed each={pinnedSchedules()} by={(schedule) => schedule.id}>
                  {renderRow}
                </Keyed>
              </div>
              <ErrorBanner
                class={`${parts.listInset} ${styles.listBanner}`}
                title={bannerTitle()}
                message={listBanner()}
                action={store.actionError() ? undefined : t("settings.actions.retry")}
                dismissible
                onAction={() => store.retry()}
                onDismiss={() => store.actionError() && store.clearActionError()}
              />
            </div>
          </SettingsScroll>
        </Show>
      </Show>
      <Show when={editing() ? null : selected()?.id} keyed>
        {(_id) => (
          <Show when={detail()}>
            {(currentDetail) => (
              <ScheduleDetail
                schedule={currentDetail()}
                store={store}
                time={time()}
                harnessCatalog={props.harnessCatalog}
                alternateAccounts={props.alternateAccounts}
                hostId={props.hostId}
                readFile={props.readFile}
                canOpenThread={props.canOpenThread}
                onOpenThread={props.onOpenThread}
                loadError={detailLoadError()}
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={editing()} keyed>
        {(edit) => (
          <ScheduleEditor
            schedule={edit.id ? (selected() ?? null) : null}
            store={store}
            profiles={props.profiles}
            projects={projects()}
            harnessCatalog={props.harnessCatalog}
            timeZone={DEVICE_TIME_ZONE}
            openedByKeyboard={edit.byKeyboard}
            onRegisterCloseGuard={(guard) => {
              editorGuard = guard;
            }}
            onRegisterStep={(step) => {
              editorStep = step;
            }}
            onExit={(savedId, byKeyboard) => {
              closeEditor(savedId, byKeyboard ?? exitByKeyboard);
              exitByKeyboard = false;
            }}
            onCloseDialog={() => {
              closeEditor(null, false);
              props.onRequestDialogClose();
            }}
          />
        )}
      </Show>
    </div>
  );
}
