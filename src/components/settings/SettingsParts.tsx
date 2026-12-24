import { For, Show, splitProps, type JSX, type ParentProps } from "solid-js";
import Plus from "lucide-solid/icons/plus";
import type { Fact } from "../../lib/harnesses/harnessesAdmin";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { SystemLoadSource, SystemStore } from "../../lib/settings/systemStore";
import { Button, type ButtonProps } from "../ui/Button";
import { ErrorBanner } from "../ui/States";
import styles from "./SettingsParts.module.css";

export function SettingsScroll(props: Omit<JSX.HTMLAttributes<HTMLDivElement>, "ref">) {
  const [local, rest] = splitProps(props, ["class"]);
  return <div {...rest} ref={attachScrollFade} class={`${styles.scroll} ${local.class ?? ""}`} />;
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
      class={local.isMobile ? styles.addCompact : styles.toolButton}
      aria-label={local.label}
      data-tooltip={local.isMobile ? local.label : undefined}
    >
      <Plus size={14} strokeWidth={1.85} aria-hidden="true" />
      <Show when={!local.isMobile}>{local.label}</Show>
    </Button>
  );
}

export function FactRow(props: ParentProps<Omit<Fact, "value">>) {
  return (
    <div class={styles.fact}>
      <dt class={styles.factLabel}>{props.label}</dt>
      <dd
        class={`${styles.factValue} ${props.mono ? styles.mono : ""} ${props.danger ? styles.danger : ""}`}
        data-selectable="true"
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

export function FactList(props: ParentProps<{ facts?: readonly Fact[] }>) {
  return (
    <dl class={styles.facts}>
      <For each={props.facts}>{(fact) => <FactRow {...fact}>{fact.value}</FactRow>}</For>
      {props.children}
    </dl>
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
    return message ? `Couldn't load everything from the host. ${message}` : null;
  };
  return (
    <ErrorBanner
      class={styles.banner}
      message={actionError() ?? problem()}
      action={actionError() ? undefined : "Retry"}
      disabled={!props.connected}
      dismissible
      onAction={() => (props.onRetry ? props.onRetry() : void props.store?.load())}
      onDismiss={() => actionError() && props.store?.dismissError()}
    />
  );
}
