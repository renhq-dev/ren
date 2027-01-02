import { ownedRef } from "../../lib/ownedRef";
import { untrack, createMemo, Match, onSettled, Show, Switch } from "solid-js";
import Plus from "@lucide/solid/icons/plus";
import TerminalIcon from "@lucide/solid/icons/terminal";
import { asHostId, toHostKey } from "../../lib/daemon/hostRef";
import { blockRepeatedEnter } from "../../lib/interaction/inputGuards";
import { t } from "../../lib/i18n/runtime";
import { isCoarsePointer } from "../../lib/platform/media";
import type { TerminalLocation } from "../../lib/terminals/terminalLocations";
import type { TerminalsStore } from "../../lib/terminals/terminalsStore";
import type { TerminalCreatePress } from "../../lib/terminals/terminalViewController";
import { HostTag } from "../shared/EntityTags";
import { Button } from "../ui/Button";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import styles from "./TerminalDialog.module.css";

interface PickerTriggerProps {
  opensPicker: boolean;
  pickerTrigger: HTMLElement | null;
  triggerRef: (el: HTMLButtonElement) => () => void;
  onPress: (e: TerminalCreatePress) => void;
}

interface EmptyStateProps extends PickerTriggerProps {
  store: TerminalsStore;
  hasTabs: boolean;
  location: TerminalLocation | null;
}

export function TerminalEmptyState(props: EmptyStateProps) {
  return (
    <Switch fallback={<LoadingPane label={t("terminals.loading.list")} />}>
      <Match when={props.store.listState() === "ready"}>
        <ConfirmedEmpty {...props} />
      </Match>
      <Match when={props.store.listState() === "failed"}>
        <MessagePane
          error
          title={t("terminals.error.loadTitle")}
          detail={props.store.listError() ?? t("terminals.error.loadListDetail")}
        >
          <PaneAction onClick={props.store.retryList}>{t("terminals.actions.retry")}</PaneAction>
        </MessagePane>
      </Match>
      <Match when={props.store.listState() === "offline"}>
        <MessagePane
          icon={<TerminalIcon size={18} strokeWidth={1.85} aria-hidden="true" />}
          title={t("errors.common.notConnected")}
          detail={t("terminals.empty.offlineDetail")}
        />
      </Match>
    </Switch>
  );
}

function ConfirmedEmpty(props: EmptyStateProps) {
  let buttonEl: HTMLButtonElement | undefined;
  const triggerRef = createMemo(() => props.triggerRef);
  const bindButton = ownedRef((el: HTMLButtonElement) => {
    buttonEl = el;
    return untrack(triggerRef)(el);
  });
  const opensPicker = createMemo(() => !props.location && props.opensPicker);
  const remoteHostId = createMemo(() => {
    if (props.hasTabs) return null;
    const hostId = props.location?.scope.hostId ?? props.store.quickCreateScope()?.hostId ?? null;
    return hostId ? asHostId(hostId) : null;
  });
  const remoteHostLabel = createMemo(() => {
    const hostId = remoteHostId();
    return hostId ? props.store.keyHostLabelFor(toHostKey(hostId, "empty")) : null;
  });
  onSettled(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const resting = active === document.body || active === buttonEl?.closest('[role="dialog"]');
      if (resting && !isCoarsePointer()) buttonEl?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  });

  return (
    <MessagePane
      icon={
        props.hasTabs ? undefined : <TerminalIcon size={18} strokeWidth={1.85} aria-hidden="true" />
      }
      title={props.hasTabs ? t("terminals.empty.chooseTitle") : t("terminals.empty.noneTitle")}
      detail={props.hasTabs ? null : t("terminals.empty.noneDetail")}
    >
      <Show when={remoteHostId()}>
        {(hostId) => (
          <div class={styles.emptyHost}>
            <HostTag hostId={hostId()} label={remoteHostLabel()} />
          </div>
        )}
      </Show>
      <PaneAction
        primary
        ref={bindButton}
        class={styles.emptyCreate}
        data-terminal-create=""
        disabled={!props.store.connected()}
        aria-haspopup={opensPicker() ? "dialog" : undefined}
        aria-expanded={
          opensPicker() ? (props.pickerTrigger === buttonEl ? "true" : "false") : undefined
        }
        onKeyDown={(e) => {
          blockRepeatedEnter(e);
        }}
        onClick={(e) => props.onPress(e)}
      >
        <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
        <Show when={props.location} fallback={t("terminals.actions.new")}>
          {(location) => (
            <span
              class={styles.emptyCreateLabel}
              data-tooltip={location().label}
              data-tooltip-overflow="true"
            >
              {t("terminals.actions.newIn", { location: location().label })}
            </span>
          )}
        </Show>
      </PaneAction>
    </MessagePane>
  );
}

interface TerminalCreateButtonProps extends PickerTriggerProps {
  variant?: "ghost" | undefined;
  disabled: boolean;
  blocked: string | undefined;
  creatingSlow: boolean;
}

export function TerminalCreateButton(props: TerminalCreateButtonProps) {
  let buttonEl: HTMLButtonElement | undefined;
  const triggerRef = createMemo(() => props.triggerRef);
  const bindButton = ownedRef((el: HTMLButtonElement) => {
    buttonEl = el;
    return untrack(triggerRef)(el);
  });
  return (
    <Button
      icon
      size="xs"
      ref={bindButton}
      class={styles.create}
      variant={props.variant}
      disabled={props.disabled}
      pending={props.creatingSlow}
      onKeyDown={(e) => {
        blockRepeatedEnter(e);
      }}
      onClick={(e) => props.onPress(e)}
      aria-haspopup={props.opensPicker ? "dialog" : undefined}
      aria-expanded={
        props.opensPicker ? (props.pickerTrigger === buttonEl ? "true" : "false") : undefined
      }
      aria-label={t("terminals.actions.new")}
      aria-description={props.blocked}
      data-tooltip={props.blocked ?? t("terminals.actions.new")}
    >
      <Plus size={15} strokeWidth={1.85} />
    </Button>
  );
}
