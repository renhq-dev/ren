import {
  createSignal,
  Match,
  onCleanup,
  onMount,
  Show,
  splitProps,
  Switch,
  type Accessor,
  type JSX,
  type ParentProps,
} from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Plus from "lucide-solid/icons/plus";
import { Keyed } from "../../lib/keyed";
import type { Fact } from "../../lib/harnesses/harnessesAdmin";
import { t } from "../../lib/i18n/runtime";
import { bindObserver } from "../../lib/interaction/reactive";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { subscribeMediaQuery } from "../../lib/platform/media";
import type { SystemLoadSource, SystemStore } from "../../lib/settings/systemStore";
import { BaseButton, type BaseButtonProps } from "../ui/BaseButton";
import { Button, type ButtonProps } from "../ui/Button";
import dialogHeader from "../ui/DialogHeader.module.css";
import list from "../ui/SettingsList.module.css";
import { SplitRow } from "../ui/SplitRow";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import styles from "./SettingsParts.module.css";

const SHORT_VIEWPORT_QUERY = "(max-height: 420px)";

type ScrollFadeOpts = Parameters<typeof attachScrollFade>[1];

export interface SettingsScrollProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "ref"> {
  ref?: (el: HTMLDivElement) => void;
  scrollFadeOptions?: ScrollFadeOpts | (() => ScrollFadeOpts);
}

export function SettingsScroll(props: SettingsScrollProps) {
  const [local, rest] = splitProps(props, ["class", "ref", "scrollFadeOptions", "hidden"]);
  let scrollEl: HTMLDivElement | undefined;
  const [mounted, setMounted] = createSignal(false);
  const [shortViewport, setShortViewport] = createSignal(false);

  onMount(() => {
    setMounted(true);
    onCleanup(subscribeMediaQuery(SHORT_VIEWPORT_QUERY, setShortViewport, { immediate: true }));
  });

  bindObserver(
    () => {
      if (!mounted() || !scrollEl || local.hidden) return null;
      const viewClass = styles.view;
      const viewEl =
        shortViewport() && viewClass ? scrollEl.closest<HTMLElement>(`.${viewClass}`) : null;
      return viewEl ?? scrollEl;
    },
    (target) => {
      const opts =
        typeof local.scrollFadeOptions === "function"
          ? local.scrollFadeOptions()
          : local.scrollFadeOptions;
      const fade = attachScrollFade(
        target,
        target !== scrollEl ? { ...opts, observeMutations: true } : opts,
      );
      return () => fade.stop();
    },
  );

  return (
    <div class={styles.paneFrame} hidden={local.hidden}>
      <div
        {...rest}
        ref={(el) => {
          scrollEl = el;
          local.ref?.(el);
        }}
        class={`${styles.scroll} ${local.class ?? ""}`}
      />
    </div>
  );
}

interface AddRowProps extends Omit<BaseButtonProps, "type" | "children"> {
  label: string;
  split?: boolean;
}

export function AddRow(props: AddRowProps) {
  const [local, button] = splitProps(props, ["label", "split", "class"]);
  const content = () => (
    <>
      <Plus size={18} strokeWidth={2} class={`${list.icon} ${styles.addIcon}`} aria-hidden="true" />
      <span class={list.body}>
        <span class={list.title}>{local.label}</span>
      </span>
    </>
  );
  return (
    <Show
      when={local.split}
      fallback={
        <BaseButton {...button} class={`${list.row} ${local.class ?? ""}`}>
          {content()}
          <ChevronRight
            size={15}
            strokeWidth={1.85}
            class={list.chevron ?? ""}
            aria-hidden="true"
          />
        </BaseButton>
      }
    >
      <SplitRow {...button}>{content()}</SplitRow>
    </Show>
  );
}

interface HeaderAddButtonProps extends ButtonProps {
  label: string;
  isMobile: boolean;
}

export function HeaderAddButton(props: HeaderAddButtonProps) {
  const [local, button] = splitProps(props, ["label", "isMobile"]);
  return (
    <Button
      {...button}
      icon={local.isMobile}
      variant="secondary"
      size="sm"
      class={local.isMobile ? dialogHeader.iconAction : styles.toolButton}
      aria-label={local.label}
      data-tooltip={local.isMobile ? local.label : undefined}
    >
      <Plus size={14} strokeWidth={1.85} aria-hidden="true" />
      <Show when={!local.isMobile}>{local.label}</Show>
    </Button>
  );
}

export function FactRow(props: ParentProps<Omit<Fact, "value"> & { full?: boolean }>) {
  return (
    <div class={`${styles.fact} ${props.full ? styles.factFull : ""}`}>
      <dt class={styles.factLabel}>{props.label}</dt>
      <dd
        class={`${styles.factValue} ${props.mono ? styles.mono : ""} ${props.danger ? styles.danger : ""}`}
        data-selectable="true"
        translate={props.mono ? "no" : undefined}
        data-tooltip={props.tooltip}
      >
        {props.children}
        <Show when={props.detail}>
          <span class={styles.factDetail}>
            {" "}
            <span class={styles.factDetailText}>{props.detail}</span>
          </span>
        </Show>
      </dd>
    </div>
  );
}

export function FactList(props: ParentProps<{ facts?: readonly (Fact & { id: string })[] }>) {
  return (
    <dl class={styles.facts}>
      <Keyed each={props.facts ?? []} by={(fact) => fact.id}>
        {(fact) => <FactRow {...fact()}>{fact().value.trim() ? fact().value : "—"}</FactRow>}
      </Keyed>
      {props.children}
    </dl>
  );
}

export interface SettingsAsyncViewProps<T> {
  when: T | null | undefined | false;
  loadingLabel: string;
  connected?: boolean;
  offlineFirst?: boolean;
  offlineDetail?: string | null | undefined;
  error?: string | null | undefined;
  errorTitle?: string;
  errorClass?: string | undefined;
  retryDisabled?: boolean;
  onRetry?: () => void;
  children: JSX.Element | ((value: Accessor<NonNullable<T>>) => JSX.Element);
}

export function SettingsAsyncView<T>(props: SettingsAsyncViewProps<T>) {
  const errorPane = () => (
    <MessagePane error title={props.errorTitle ?? ""} detail={props.error} class={props.errorClass}>
      <Show when={props.onRetry}>
        {(retry) => (
          <PaneAction disabled={props.retryDisabled} onClick={() => retry()()}>
            {t("settings.actions.retry")}
          </PaneAction>
        )}
      </Show>
    </MessagePane>
  );
  const offlinePane = () => (
    <MessagePane title={t("errors.common.notConnected")} detail={props.offlineDetail} />
  );

  return (
    <Show
      when={props.when}
      fallback={
        <Switch fallback={<LoadingPane label={props.loadingLabel} />}>
          <Match when={props.offlineFirst && props.connected === false}>{offlinePane()}</Match>
          <Match when={props.error}>{errorPane()}</Match>
          <Match when={props.connected === false}>{offlinePane()}</Match>
        </Switch>
      }
    >
      {props.children}
    </Show>
  );
}

export function HostBanner(props: {
  store: SystemStore | null;
  connected: boolean;
  sources?: readonly SystemLoadSource[];
  onRetry?: () => void;
}) {
  const actionError = () => props.store?.actionError();
  const problem = () => {
    const message = props.store?.loadError(props.sources);
    return message ? t("settings.hostBanner.loadFailed", { error: message }) : null;
  };
  return (
    <ErrorBanner
      class={styles.banner}
      message={actionError() ?? problem()}
      action={actionError() ? undefined : t("settings.actions.retry")}
      disabled={!props.connected}
      dismissible
      onAction={() => (props.onRetry ? props.onRetry() : void props.store?.load())}
      onDismiss={() => actionError() && props.store?.dismissError()}
    />
  );
}
