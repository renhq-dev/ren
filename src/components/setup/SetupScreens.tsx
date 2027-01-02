import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, onSettled, Show } from "solid-js";
import ArrowUpCircle from "@lucide/solid/icons/circle-arrow-up";
import Laptop from "@lucide/solid/icons/laptop";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Server from "@lucide/solid/icons/server";
import { ownedRef } from "../../lib/ownedRef";
import { t } from "../../lib/i18n/runtime";
import { focusablesInScope, focusFirstAvailable } from "../../lib/interaction/focusHandoff";
import { openExternalUrl } from "../../lib/links";
import { RELEASES_URL, TESTFLIGHT_URL } from "../../lib/platform/appUpdateState";
import { clearCrashLog, formatCrashLog, readCrashLog } from "../../lib/platform/crashLog";
import type { MacSetupCommands } from "../../lib/platform/shellBridge";
import type { MacFailure } from "../../lib/setup/setupController";
import { CrashDetails } from "../shared/CrashDetails";
import { ReleasesLabel } from "../shared/ReleasesLabel";
import { Button } from "../ui/Button";
import { BaseButton } from "../ui/BaseButton";
import { Callout } from "../ui/Callout";
import list from "../ui/SettingsList.module.css";
import { EditorialCommand, EditorialCompactCard, EditorialList } from "../ui/EditorialCard";
import styles from "./HostSetup.module.css";

function SetupCrashLog() {
  const [crashes, setCrashes] = createSignal(readCrashLog());
  const details = createMemo(() => formatCrashLog(crashes()));
  let sectionEl: HTMLDivElement | undefined;
  const sectionRef = ownedRef<HTMLDivElement>((el) => {
    sectionEl = el;
    return () => {
      if (sectionEl === el) sectionEl = undefined;
    };
  });
  const handleClear = () => {
    const owned = Boolean(sectionEl?.contains(document.activeElement));
    const scope = sectionEl?.closest("main") ?? undefined;
    clearCrashLog();
    setCrashes([]);
    if (owned && scope) {
      focusFirstAvailable(focusablesInScope(scope), { reveal: true });
    }
  };
  return (
    <Show when={crashes().length > 0}>
      <div ref={sectionRef} class={styles.crashLog}>
        <CrashDetails
          details={details()}
          clearLabel={t("settings.actions.clear")}
          onClear={handleClear}
        />
      </div>
    </Show>
  );
}

export function SetupScreen(props: { children: JSX.Element }) {
  return (
    <main class={styles.screen}>
      {props.children}
      <SetupCrashLog />
    </main>
  );
}

export function UpdateRequired(props: { hostUrl?: string | undefined; onChangeHost?: () => void }) {
  const hostUrl = createMemo(() => props.hostUrl);
  let primary: HTMLButtonElement | undefined;
  onSettled(() => primary?.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={styles.update}
        tone="warn"
        icon={<ArrowUpCircle size={16} strokeWidth={1.85} aria-hidden="true" />}
        title={
          hostUrl()
            ? t("platform.updates.iosRequiredTitle")
            : t("platform.updates.updateClientTitle")
        }
        detail={
          hostUrl()
            ? t("platform.updates.iosRequiredDetail")
            : t("platform.updates.clientRequiredDetail")
        }
        meta={
          <Show when={props.onChangeHost}>
            {(change) => (
              <Button variant="ghost" size="sm" onClick={() => change()()}>
                {t("settings.hosts.changeHost")}
              </Button>
            )}
          </Show>
        }
        actions={
          <>
            <Button
              ref={(el) => (primary = el)}
              variant="primary"
              size="sm"
              external={Boolean(hostUrl())}
              onClick={() => openExternalUrl(hostUrl() ?? RELEASES_URL)}
            >
              <Show when={hostUrl()} fallback={<ReleasesLabel />}>
                {t("platform.updates.actionOpenSafari")}
              </Show>
            </Button>
            <Show when={hostUrl()}>
              <Button
                variant="secondary"
                size="sm"
                external
                onClick={() => openExternalUrl(TESTFLIGHT_URL)}
              >
                {t("platform.updates.actionTestFlight")}
              </Button>
            </Show>
          </>
        }
      >
        <Show when={props.hostUrl}>
          {(hostUrl) => (
            <span class={styles.address} translate="no">
              {hostUrl()}
            </span>
          )}
        </Show>
      </EditorialCompactCard>
    </SetupScreen>
  );
}

export function MacChoice(props: { managed: boolean; onLocal: () => void; onRemote: () => void }) {
  let first: HTMLButtonElement | undefined;
  onSettled(() => first?.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={styles.choice}
        title={t("platform.setup.chooseHost")}
        detail={t("platform.setup.chooseDetail")}
      >
        <EditorialList>
          <BaseButton
            ref={(el) => (first = el)}
            class={`${list.row} ${styles.choiceRow}`}
            onClick={() => props.onLocal()}
          >
            <Laptop class={list.icon ?? ""} size={18} strokeWidth={1.85} aria-hidden="true" />
            <span class={list.body}>
              <span class={list.title}>{t("settings.hosts.useThisMac")}</span>
              <span class={list.subtitle}>
                {props.managed ? t("platform.host.detail") : t("platform.setup.localDetail")}
              </span>
            </span>
            <ChevronRight
              class={list.chevron ?? ""}
              size={16}
              strokeWidth={1.85}
              aria-hidden="true"
            />
          </BaseButton>
          <BaseButton class={`${list.row} ${styles.choiceRow}`} onClick={() => props.onRemote()}>
            <Server class={list.icon ?? ""} size={18} strokeWidth={1.85} aria-hidden="true" />
            <span class={list.body}>
              <span class={list.title}>{t("platform.setup.otherComputer")}</span>
              <span class={list.subtitle}>{t("platform.setup.remoteDetail")}</span>
            </span>
            <ChevronRight
              class={list.chevron ?? ""}
              size={16}
              strokeWidth={1.85}
              aria-hidden="true"
            />
          </BaseButton>
        </EditorialList>
      </EditorialCompactCard>
    </SetupScreen>
  );
}

export function MacLocalSetup(props: {
  commands: MacSetupCommands;
  onBack: () => void;
  onRetry: () => void;
  busy: boolean;
  retryFailed: boolean;
}) {
  let retry: HTMLButtonElement | undefined;
  onSettled(() => retry?.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={styles.choice}
        title={t("settings.hosts.useThisMac")}
        detail={t("platform.setup.localSteps")}
        actions={
          <>
            <Button size="sm" disabled={props.busy} onClick={() => props.onBack()}>
              {t("chrome.threadTitle.back")}
            </Button>
            <Button
              ref={(el) => (retry = el)}
              variant="primary"
              size="sm"
              disabled={props.busy}
              pending={props.busy}
              onClick={() => props.onRetry()}
            >
              {t("startup.retry")}
            </Button>
          </>
        }
      >
        <EditorialCommand command={props.commands.install} />
        <EditorialCommand command={props.commands.start} />
        <Show when={props.retryFailed}>
          <Callout variant="filled" tone="danger" role="alert">
            {t("platform.setup.localHint")}
          </Callout>
        </Show>
      </EditorialCompactCard>
    </SetupScreen>
  );
}

export function MacRecovery(props: {
  failure: MacFailure;
  busy: boolean;
  onRetry: () => void;
  onLocal: () => void;
  onChange: () => void;
}) {
  const update = createMemo(() => props.failure.kind === "update");
  const remote = createMemo(() => props.failure.kind !== "local");
  const title = createMemo(() =>
    update()
      ? t("platform.updates.updateClientTitle")
      : remote()
        ? props.failure.message
        : t("platform.splash.unreachableTitle"),
  );
  const detail = createMemo(() =>
    update() || !remote() ? props.failure.message : t("platform.splash.unreachableDetail"),
  );
  let primary: HTMLButtonElement | undefined;
  onSettled(() => primary?.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={styles.choice}
        title={title()}
        detail={detail()}
        tone="warn"
        actions={
          <>
            <Button
              ref={(el) => (primary = el)}
              variant="primary"
              size="sm"
              disabled={props.busy}
              onClick={() => (update() ? openExternalUrl(RELEASES_URL) : props.onRetry())}
            >
              <Show when={update()} fallback={t("startup.retry")}>
                <ReleasesLabel />
              </Show>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={props.busy}
              onClick={() => props.onChange()}
            >
              {t("settings.hosts.changeHost")}
            </Button>
            <Show when={remote()}>
              <Button size="sm" disabled={props.busy} onClick={() => props.onLocal()}>
                {t("settings.hosts.useThisMac")}
              </Button>
            </Show>
          </>
        }
      />
    </SetupScreen>
  );
}
