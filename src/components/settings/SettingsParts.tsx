import type { JSX } from "@solidjs/web";
import {
  createContext,
  createSignal,
  Match,
  omit,
  onSettled,
  Show,
  Switch,
  useContext,
  type Accessor,
  type ParentProps,
} from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Plus from "@lucide/solid/icons/plus";
import WifiOff from "@lucide/solid/icons/wifi-off";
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
import { ErrorBanner } from "../ui/Notice";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import styles from "./SettingsParts.module.css";

const SHORT_VIEWPORT_QUERY = "(max-height: 420px)";

type ScrollFadeOpts = Parameters<typeof attachScrollFade>[1];

export interface SettingsScrollProps extends Omit<
  JSX.HTMLAttributes<HTMLDivElement>,
  "ref" | "class"
> {
  class?: string | undefined;
  ref?: (el: HTMLDivElement) => void;
  scrollFadeOptions?: ScrollFadeOpts | (() => ScrollFadeOpts);
}

export function SettingsScroll(props: SettingsScrollProps) {
  const rest = omit(props, "class", "ref", "scrollFadeOptions", "hidden");
  let scrollEl: HTMLDivElement | undefined;
  const [mounted, setMounted] = createSignal(false);
  const [shortViewport, setShortViewport] = createSignal(false);

  onSettled(() => {
    setMounted(true);
    return subscribeMediaQuery(SHORT_VIEWPORT_QUERY, setShortViewport, { immediate: true });
  });

  bindObserver(
    () => {
      if (!mounted() || !scrollEl || props.hidden) return null;
      const viewClass = styles.view;
      const viewEl =
        shortViewport() && viewClass ? scrollEl.closest<HTMLElement>(`.${viewClass}`) : null;
      return viewEl ?? scrollEl;
    },
    (target) => {
      const opts =
        typeof props.scrollFadeOptions === "function"
          ? props.scrollFadeOptions()
          : props.scrollFadeOptions;
      const fade = attachScrollFade(
        target,
        target !== scrollEl ? { ...opts, observeMutations: true } : opts,
      );
      return () => fade.stop();
    },
  );

  return (
    <div class={styles.paneFrame} hidden={props.hidden}>
      <div
        {...rest}
        ref={(el) => {
          scrollEl = el;
          props.ref?.(el);
        }}
        class={`${styles.scroll} ${props.class ?? ""}`}
      />
    </div>
  );
}

interface AddRowProps extends Omit<BaseButtonProps, "type" | "children" | "class"> {
  class?: string | undefined;
  label: string;
  split?: boolean;
}

export function AddRow(props: AddRowProps) {
  const button = omit(props, "label", "split", "class");
  const content = () => (
    <>
      <Plus size={18} strokeWidth={2} class={`${list.icon} ${styles.addIcon}`} aria-hidden="true" />
      <span class={list.body}>
        <span class={list.title}>{props.label}</span>
      </span>
    </>
  );
  return (
    <Show
      when={props.split}
      fallback={
        <BaseButton {...button} class={`${list.row} ${props.class ?? ""}`}>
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
  const button = omit(props, "label", "isMobile", "data-tooltip");
  return (
    <Button
      {...button}
      {...(props.isMobile
        ? {
            icon: true as const,
            variant: "ghost" as const,
            size: "xs" as const,
            class: dialogHeader.iconAction,
          }
        : {
            icon: false as const,
            variant: "secondary" as const,
            size: "sm" as const,
            class: styles.toolButton,
          })}
      aria-label={props.label}
      data-tooltip={props["data-tooltip"] ?? (props.isMobile ? props.label : undefined)}
    >
      <Plus size={props.isMobile ? 16 : 14} strokeWidth={1.85} aria-hidden="true" />
      <Show when={!props.isMobile}>{props.label}</Show>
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
        tabindex={props.tooltip ? 0 : undefined}
        data-tooltip={props.tooltip?.text}
        data-tooltip-detail={props.tooltip?.detail ?? undefined}
      >
        {props.children}
        <Show when={props.detail}>
          <span class={styles.factDetail}> {props.detail}</span>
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

export const SettingsOfflinePaneContext = createContext<(() => () => void) | null>(null);

export function OfflinePane(props: { detail?: string | null | undefined }) {
  const register = useContext(SettingsOfflinePaneContext);
  onSettled(() => register?.());
  return (
    <MessagePane
      icon={<WifiOff size={18} strokeWidth={1.85} aria-hidden="true" />}
      title={t("errors.common.notConnected")}
      detail={props.detail ?? t("settings.common.offlineDetail")}
    />
  );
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
  const offlinePane = () => <OfflinePane detail={props.offlineDetail} />;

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
      {(value) => (
        <>{typeof props.children === "function" ? props.children(value) : props.children}</>
      )}
    </Show>
  );
}

export function HostBanner(props: {
  store: SystemStore | null;
  connected: boolean;
  sources: readonly SystemLoadSource[];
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
