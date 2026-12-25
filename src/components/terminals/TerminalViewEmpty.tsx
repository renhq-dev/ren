import { createMemo, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import Plus from "lucide-solid/icons/plus";
import TerminalIcon from "lucide-solid/icons/terminal";
import { blockRepeatedEnter } from "../../lib/interaction/keyGuards";
import { isCoarsePointer } from "../../lib/platform/media";
import type { TerminalLocation } from "../../lib/terminals/terminalLocations";
import type { TerminalsStore } from "../../lib/terminals/terminalsStore";
import type { TerminalCreatePress } from "../../lib/terminals/terminalViewController";
import { Button } from "../ui/Button";
import { LoadingPane, MessagePane, PaneAction } from "../ui/States";
import styles from "./TerminalDialog.module.css";

interface PickerTriggerProps {
  opensPicker: boolean;
  pickerTrigger: HTMLElement | null;
  triggerRef: (el: HTMLButtonElement) => void;
  onPress: (e: TerminalCreatePress) => void;
}

interface EmptyStateProps extends PickerTriggerProps {
  store: TerminalsStore;
  hasTabs: boolean;
  location: TerminalLocation | null;
}

export function TerminalEmptyState(props: EmptyStateProps) {
  return (
    <Switch fallback={<LoadingPane label="Loading terminals" />}>
      <Match when={props.store.listState() === "ready"}>
        <ConfirmedEmpty {...props} />
      </Match>
      <Match when={props.store.listState() === "failed"}>
        <MessagePane
          error
          title="Couldn't load terminals"
          detail={props.store.listError() ?? "The host's terminal list didn't load."}
        >
          <PaneAction onClick={props.store.retryList}>Retry</PaneAction>
        </MessagePane>
      </Match>
      <Match when={props.store.listState() === "offline"}>
        <MessagePane
          icon={<TerminalIcon size={18} strokeWidth={1.85} aria-hidden="true" />}
          title="Not connected"
          detail="Terminals show here once the host reconnects."
        />
      </Match>
    </Switch>
  );
}

function ConfirmedEmpty(props: EmptyStateProps) {
  let buttonEl: HTMLButtonElement | undefined;
  const opensPicker = createMemo(() => !props.location && props.opensPicker);
  onMount(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const resting = active === document.body || active === buttonEl?.closest('[role="dialog"]');
      if (resting && !isCoarsePointer()) buttonEl?.focus({ preventScroll: true });
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  return (
    <MessagePane
      icon={
        props.hasTabs ? undefined : <TerminalIcon size={18} strokeWidth={1.85} aria-hidden="true" />
      }
      title={props.hasTabs ? "Choose a terminal" : "No terminals running"}
      detail={props.hasTabs ? null : "Terminals keep running after you close this window."}
    >
      <PaneAction
        ref={(el) => {
          buttonEl = el;
          props.triggerRef(el);
        }}
        class={styles.emptyCreate}
        data-terminal-create=""
        disabled={!props.store.connected()}
        aria-haspopup={opensPicker() ? "dialog" : undefined}
        aria-expanded={opensPicker() ? props.pickerTrigger === buttonEl : undefined}
        onKeyDown={(e) => {
          blockRepeatedEnter(e);
        }}
        onClick={(e) => props.onPress(e)}
      >
        <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
        <Show when={props.location} fallback="New terminal">
          {(location) => (
            <span
              class={styles.emptyCreateLabel}
              data-tooltip={location().label}
              data-tooltip-overflow="true"
            >
              {`New terminal in ${location().label}`}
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
  creatingSlow: boolean;
}

export function TerminalCreateButton(props: TerminalCreateButtonProps) {
  let buttonEl: HTMLButtonElement | undefined;
  return (
    <Button
      icon
      size="xs"
      ref={(el) => {
        buttonEl = el;
        props.triggerRef(el);
      }}
      class={styles.create}
      variant={props.variant}
      disabled={props.disabled}
      pending={props.creatingSlow}
      onKeyDown={(e) => {
        blockRepeatedEnter(e);
      }}
      onClick={(e) => props.onPress(e)}
      aria-haspopup={props.opensPicker ? "dialog" : undefined}
      aria-expanded={props.opensPicker ? props.pickerTrigger === buttonEl : undefined}
      aria-label="New terminal"
      data-tooltip="New terminal"
    >
      <Plus size={15} strokeWidth={1.85} />
    </Button>
  );
}
