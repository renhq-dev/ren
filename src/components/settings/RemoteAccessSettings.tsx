import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, Match, onCleanup, Show, Switch } from "solid-js";
import ExternalLink from "@lucide/solid/icons/external-link";
import Lock from "@lucide/solid/icons/lock";
import MonitorSmartphone from "@lucide/solid/icons/monitor-smartphone";
import Server from "@lucide/solid/icons/server";
import TriangleAlert from "@lucide/solid/icons/triangle-exclamation-point";
import { createAction } from "../../lib/actionStatus";
import { t } from "../../lib/i18n/runtime";
import { openExternalUrl } from "../../lib/links";
import { createDelayedPending } from "../../lib/pending";
import { encodeQr, qrPath } from "../../lib/platform/qrCode";
import type { RemoteAccessAction, RemoteAccessStatus } from "../../lib/platform/remoteAccess";
import type { RemoteAccessStore } from "../../lib/platform/remoteAccessStore";
import { useCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { CopyButton } from "../ui/CopyButton";
import { Button } from "../ui/Button";
import buttonStyles from "../ui/Button.module.css";
import { CollapseToggle } from "../ui/CollapseToggle";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import { Disclosure } from "../ui/Disclosure";
import {
  EditorialCommand,
  EditorialCompactCard,
  EditorialPoints,
  EditorialSplitCard,
  EditorialStatus,
  EditorialSteps,
} from "../ui/EditorialCard";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner } from "../ui/Notice";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import styles from "./RemoteAccessSettings.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

const DOWNLOAD_URL = "https://tailscale.com/download";
const HTTPS_ADMIN_URL = "https://login.tailscale.com/admin/dns";
const QUIET_MODULES = 4;
const MODULE_PX = 4;

const deviceSteps = () => [
  { detail: t("settings.remoteAccess.deviceStep1") },
  { detail: t("settings.remoteAccess.deviceStep2") },
  { detail: t("settings.remoteAccess.deviceStep3") },
];

const tailscaleSteps = () => [
  {
    title: t("settings.remoteAccess.tailscaleStep1Title"),
    detail: t("settings.remoteAccess.tailscaleStep1Detail"),
  },
  {
    title: t("settings.remoteAccess.tailscaleStep2Title"),
    detail: t("settings.remoteAccess.tailscaleStep2Detail"),
  },
];

const httpsSteps = () => [
  { detail: t("settings.remoteAccess.httpsStep1") },
  { detail: t("settings.remoteAccess.httpsStep2") },
  { detail: t("settings.remoteAccess.httpsStep3") },
];

const readyPoints = () => [
  {
    icon: MonitorSmartphone,
    title: t("settings.remoteAccess.readyPoint1Title"),
    detail: t("settings.remoteAccess.readyPoint1Detail"),
  },
  {
    icon: Lock,
    title: t("settings.remoteAccess.readyPoint2Title"),
    detail: t("settings.remoteAccess.readyPoint2Detail"),
  },
];

interface AccessCopy {
  title: string;
  detail: string;
}

function describeAccess(status: RemoteAccessStatus): AccessCopy {
  switch (status.state) {
    case "missing":
      return {
        title: t("settings.remoteAccess.status.missingTitle"),
        detail: t("settings.remoteAccess.status.missingDetail"),
      };
    case "stopped":
      return status.signedOut
        ? {
            title: t("settings.remoteAccess.status.signedOutTitle"),
            detail: t("settings.remoteAccess.status.signedOutDetail"),
          }
        : {
            title: t("settings.remoteAccess.status.disconnectedTitle"),
            detail: t("settings.remoteAccess.status.disconnectedDetail"),
          };
    case "no_https":
      return {
        title: t("settings.remoteAccess.status.noHttpsTitle"),
        detail: t("settings.remoteAccess.status.noHttpsDetail"),
      };
    case "ready":
      return {
        title: t("settings.remoteAccess.status.readyTitle"),
        detail: t("settings.remoteAccess.status.readyDetail"),
      };
    case "active":
      return status.exposure === "public"
        ? {
            title: t("settings.remoteAccess.status.publicTitle"),
            detail: t("settings.remoteAccess.status.publicDetail"),
          }
        : {
            title: t("settings.remoteAccess.status.activeTitle"),
            detail: t("settings.remoteAccess.status.activeDetail"),
          };
    case "conflict": {
      const port = String(status.servePort);
      if (status.exposure === "public") {
        return {
          title: t("settings.remoteAccess.status.conflictPublicTitle"),
          detail: t("settings.remoteAccess.status.conflictPublicDetail", { port }),
        };
      }
      if (status.exposure === "tailnet") {
        return {
          title: t("settings.remoteAccess.status.conflictTailnetTitle"),
          detail: t("settings.remoteAccess.status.conflictTailnetDetail", { port }),
        };
      }
      return {
        title: t("settings.remoteAccess.status.conflictPortTitle", { port }),
        detail: status.conflict
          ? t("settings.remoteAccess.status.conflictPortDetailNamed", { service: status.conflict })
          : t("settings.remoteAccess.status.conflictPortDetailOther"),
      };
    }
    default:
      return status.state satisfies never;
  }
}

function accessTone(status: RemoteAccessStatus): "neutral" | "warn" | "danger" {
  if (status.exposure === "public") return "danger";
  return status.state === "no_https" || status.state === "conflict" ? "warn" : "neutral";
}

function commandTitle(state: RemoteAccessStatus["state"]): string {
  if (state === "active") return t("settings.remoteAccess.commandTurnOff");
  if (state === "conflict") return t("settings.remoteAccess.commandInspect");
  return t("settings.remoteAccess.commandTurnOn");
}

function CopyRow(props: { title: string; value: string; label: string }) {
  return (
    <div class={list.row}>
      <div class={list.body}>
        <span class={list.title}>{props.title}</span>
        <span class={`${list.subtitle} ${parts.mono}`} data-selectable="true">
          {props.value}
        </span>
      </div>
      <CopyButton text={props.value} label={props.label} />
    </div>
  );
}

function QrCode(props: { url: string }) {
  const code = createMemo(() => {
    try {
      const modules = encodeQr(props.url);
      return { size: modules.length + QUIET_MODULES * 2, path: qrPath(modules, QUIET_MODULES) };
    } catch {
      return null;
    }
  });
  return (
    <Show when={code()}>
      {(qr) => (
        <svg
          class={styles.qr}
          viewBox={`0 0 ${qr().size} ${qr().size}`}
          width={qr().size * MODULE_PX}
          height={qr().size * MODULE_PX}
          role="img"
          aria-label={t("settings.remoteAccess.qrAria", { url: props.url })}
        >
          <path d={qr().path} />
        </svg>
      )}
    </Show>
  );
}

function DeviceGuide(props: { url: string | null }) {
  return (
    <div class={styles.guide}>
      <Show when={props.url}>{(url) => <QrCode url={url()} />}</Show>
      <div class={styles.steps}>
        <EditorialSteps
          title={t("settings.remoteAccess.deviceGuideTitle")}
          steps={deviceSteps()}
          note={t("settings.remoteAccess.deviceGuideNote")}
        />
      </div>
    </div>
  );
}

function AccessCommand(props: { status: RemoteAccessStatus }) {
  return (
    <Show when={props.status.command}>
      {(command) => (
        <EditorialCommand label={commandTitle(props.status.state)} command={command()} />
      )}
    </Show>
  );
}

function ActiveTurnOffCommand(props: { command: string }) {
  const commandId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  return (
    <div class={styles.commandDisclosure}>
      <CollapseToggle
        controlsId={commandId}
        open={open()}
        bleed
        class={styles.commandToggle}
        onToggle={() => setOpen((shown) => !shown)}
      >
        {t("settings.remoteAccess.commandTurnOff")}
      </CollapseToggle>
      <Disclosure id={commandId} open={open()}>
        <EditorialCommand command={props.command} />
      </Disclosure>
    </div>
  );
}

function conflictSteps(status: RemoteAccessStatus) {
  const port = String(status.servePort);
  const look = status.command ? [{ detail: t("settings.remoteAccess.conflictStepLook") }] : [];
  return [
    ...look,
    {
      detail:
        status.exposure === "public"
          ? t("settings.remoteAccess.conflictStepFunnel", { port })
          : t("settings.remoteAccess.conflictStepRemove", { port }),
    },
    { detail: t("settings.remoteAccess.conflictStepRecheck") },
  ];
}

function AccessAside(props: { status: RemoteAccessStatus }) {
  const is = (state: RemoteAccessStatus["state"]) => props.status.state === state;
  return (
    <Switch>
      <Match when={is("missing")}>
        <EditorialSteps
          title={t("settings.remoteAccess.aside.whatTailscaleAdds")}
          steps={tailscaleSteps()}
        />
      </Match>
      <Match when={is("stopped")}>
        <EditorialStatus tone="success">
          {t("settings.remoteAccess.aside.tailscaleInstalled")}
        </EditorialStatus>
        <EditorialStatus>
          {props.status.signedOut
            ? t("settings.remoteAccess.aside.signedOut")
            : t("errors.common.notConnected")}
        </EditorialStatus>
        <EditorialStatus>{t("settings.remoteAccess.aside.waitingForTailscale")}</EditorialStatus>
      </Match>
      <Match when={is("no_https")}>
        <EditorialSteps
          title={t("settings.remoteAccess.aside.enableHttpsTitle")}
          steps={httpsSteps()}
        />
        <AccessCommand status={props.status} />
      </Match>
      <Match when={is("ready")}>
        <EditorialStatus tone="success">
          {t("settings.remoteAccess.aside.httpsEnabled")}
        </EditorialStatus>
        <EditorialStatus>
          {t("settings.remoteAccess.aside.portFree", { port: String(props.status.servePort) })}
        </EditorialStatus>
        <AccessCommand status={props.status} />
      </Match>
      <Match when={is("active") && props.status.exposure === "public"}>
        <EditorialSteps
          title={t("settings.remoteAccess.aside.makePrivateTitle")}
          steps={[
            { detail: t("settings.remoteAccess.aside.makePrivateStep1") },
            { detail: t("settings.remoteAccess.aside.makePrivateStep2") },
          ]}
        />
        <AccessCommand status={props.status} />
      </Match>
      <Match when={is("active")}>
        <DeviceGuide url={props.status.url} />
      </Match>
      <Match when={is("conflict")}>
        <EditorialSteps
          title={
            props.status.exposure === "public"
              ? t("settings.remoteAccess.aside.makePrivateTitle")
              : t("settings.remoteAccess.aside.freePortTitle")
          }
          steps={conflictSteps(props.status)}
        />
        <AccessCommand status={props.status} />
      </Match>
    </Switch>
  );
}

function AccessState(props: { status: RemoteAccessStatus }) {
  return (
    <Switch>
      <Match when={props.status.exposure === "public"}>
        <EditorialStatus tone="danger">
          {t("settings.remoteAccess.state.publicFunnel")}
        </EditorialStatus>
      </Match>
      <Match when={props.status.state === "active"}>
        <EditorialStatus tone="success">
          {t("settings.remoteAccess.state.privateTailscale")}
        </EditorialStatus>
      </Match>
      <Match when={props.status.state === "ready"}>
        <EditorialStatus tone="success">
          {t("settings.remoteAccess.state.tailscaleConnected")}
        </EditorialStatus>
      </Match>
    </Switch>
  );
}

interface AccessProps {
  store: RemoteAccessStore;
  onAct: (action: RemoteAccessAction) => void;
  status: RemoteAccessStatus;
  checking: boolean;
}

function ActionButton(
  props: AccessProps & {
    run: RemoteAccessAction;
    primary?: boolean;
    compact?: boolean;
    children: JSX.Element;
  },
) {
  const running = () => props.store.pending() === props.run;
  const slow = createDelayedPending(running);
  return (
    <Button
      variant={props.primary ? "primary" : "secondary"}
      size={props.compact ? "sm" : "md"}
      data-access-action=""
      disabled={props.checking || props.store.pending() !== null}
      pending={slow()}
      aria-busy={running() ? "true" : undefined}
      onClick={() => props.onAct(props.run)}
    >
      {props.children}
    </Button>
  );
}

function ServiceSection(props: AccessProps) {
  const hasCommand = createMemo(() => Boolean(props.status.serviceCommand));

  return (
    <section>
      <SectionHeader as="h3">{t("settings.remoteAccess.service.heading")}</SectionHeader>
      <div
        class={`${parts.listInset} ${styles.access}`}
        data-access-row="service"
        role="group"
        aria-label={t("settings.remoteAccess.service.heading")}
        tabindex={-1}
      >
        <EditorialCompactCard
          as="h3"
          tone="neutral"
          icon={<Server size={15} strokeWidth={1.85} aria-hidden="true" />}
          title={
            props.status.serviceInstalled
              ? t("settings.remoteAccess.service.installedTitle")
              : t("settings.remoteAccess.service.terminalTitle")
          }
          detail={
            props.status.serviceInstalled
              ? t("settings.remoteAccess.service.installedDetail")
              : t("settings.remoteAccess.service.terminalDetail")
          }
          actions={
            hasCommand() ? (
              <ActionButton
                store={props.store}
                onAct={props.onAct}
                status={props.status}
                checking={props.checking}
                run="install-service"
                primary
                compact
              >
                {t("settings.harnesses.install")}
              </ActionButton>
            ) : undefined
          }
        >
          <Show when={props.status.serviceCommand}>
            {(command) => (
              <EditorialCommand
                label={t("settings.remoteAccess.service.commandLabel")}
                command={command()}
              />
            )}
          </Show>
        </EditorialCompactCard>
      </div>
    </section>
  );
}

function ManageAccess(props: AccessProps & { onCheck: () => void; checkingSlow: boolean }) {
  const access = createMemo(() => describeAccess(props.status));
  const on = () => props.status.state === "active";
  const canSwitch = () =>
    on() || props.status.state === "ready" || props.status.state === "no_https";
  const showService = () =>
    props.status.serverMode === "terminal" &&
    Boolean(props.status.serviceCommand || props.status.serviceInstalled);

  return (
    <>
      <div
        class={`${parts.listInset} ${styles.access}`}
        data-access-row="access"
        role="group"
        aria-label={access().title}
        tabindex={-1}
      >
        <EditorialSplitCard
          as="h3"
          tone={accessTone(props.status)}
          icon={
            <Show
              when={accessTone(props.status) !== "neutral"}
              fallback={<MonitorSmartphone size={18} strokeWidth={1.85} aria-hidden="true" />}
            >
              <TriangleAlert size={18} strokeWidth={1.85} aria-hidden="true" />
            </Show>
          }
          status={<AccessState status={props.status} />}
          title={access().title}
          detail={access().detail}
          actions={
            <>
              <Show when={props.status.state === "missing"}>
                <Button variant="primary" onClick={() => openExternalUrl(DOWNLOAD_URL)}>
                  {t("settings.remoteAccess.actions.getTailscale")}
                </Button>
              </Show>
              <Show when={props.status.state === "no_https"}>
                <a
                  class={`${buttonStyles.button} ${buttonStyles.md} ${buttonStyles.primary} ${styles.adminAction}`}
                  href={props.store.adminUrl() ?? HTTPS_ADMIN_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span class={buttonStyles.label}>
                    {t("settings.remoteAccess.actions.openAdmin")}
                    <ExternalLink size={14} strokeWidth={1.85} aria-hidden="true" />
                  </span>
                </a>
              </Show>
              <Show
                when={canSwitch()}
                fallback={
                  <Button
                    variant={props.status.state === "missing" ? "secondary" : "primary"}
                    disabled={props.checking}
                    pending={props.checkingSlow}
                    onClick={() => props.onCheck()}
                  >
                    {t("settings.remoteAccess.actions.checkAgain")}
                  </Button>
                }
              >
                <ActionButton
                  store={props.store}
                  onAct={props.onAct}
                  status={props.status}
                  checking={props.checking}
                  run={on() ? "disable" : "enable"}
                  primary={!on() && props.status.state !== "no_https"}
                >
                  {on()
                    ? t("settings.remoteAccess.actions.turnOff")
                    : t("settings.remoteAccess.actions.turnOn")}
                </ActionButton>
              </Show>
            </>
          }
          aside={<AccessAside status={props.status} />}
        >
          <Show when={props.status.state === "ready"}>
            <EditorialPoints points={readyPoints()} />
          </Show>
          <Show when={on() && props.status.exposure !== "public"}>
            <div class={styles.commands}>
              <Show when={props.status.url}>
                {(url) => (
                  <EditorialCommand label={t("settings.remoteAccess.address")} command={url()} />
                )}
              </Show>
              <Show when={props.status.command}>
                {(command) => <ActiveTurnOffCommand command={command()} />}
              </Show>
            </div>
          </Show>
        </EditorialSplitCard>
      </div>
      <Show when={showService()}>
        <ServiceSection
          store={props.store}
          onAct={props.onAct}
          status={props.status}
          checking={props.checking}
        />
      </Show>
    </>
  );
}

function ViewAccess(props: { status: RemoteAccessStatus }) {
  return (
    <div class={list.groupCard}>
      <div class={list.row}>
        <div class={list.body}>
          <span class={list.title}>{t("settings.remoteAccess.viewOnly.title")}</span>
          <span class={list.subtitle}>{t("settings.remoteAccess.viewOnly.subtitle")}</span>
        </div>
      </div>
      <CopyRow
        title={t("settings.remoteAccess.address")}
        value={props.status.url ?? window.location.origin}
        label={t("settings.remoteAccess.copyAddress")}
      />
    </div>
  );
}

function RemoteAccessBody(props: { store: RemoteAccessStore }) {
  const check = createAction(() => props.store.load());
  let viewEl: HTMLDivElement | undefined;

  const restoreFocus = (row: "access" | "service") => {
    if (
      !viewEl?.isConnected ||
      (document.activeElement && document.activeElement !== document.body)
    )
      return;
    const target = viewEl.querySelector<HTMLElement>(`[data-access-row="${row}"]`) ?? viewEl;
    (
      target.querySelector<HTMLElement>(
        '[data-access-action]:not(:disabled):not([aria-disabled="true"])',
      ) ??
      target.querySelector<HTMLElement>('button:not(:disabled):not([aria-disabled="true"])') ??
      target
    ).focus({
      preventScroll: true,
    });
  };
  const act = async (action: RemoteAccessAction) => {
    await props.store.act(action);
    restoreFocus(action === "install-service" ? "service" : "access");
  };
  const recheck = async () => {
    await check.start();
    restoreFocus("access");
  };

  return (
    <div ref={(el) => (viewEl = el)} class={parts.view}>
      <ErrorBanner
        class={parts.banner}
        message={
          props.store.actionError() ?? (props.store.status() ? props.store.loadError() : null)
        }
        action={props.store.actionError() ? undefined : t("settings.actions.retry")}
        dismissible
        onAction={() => void recheck()}
        onDismiss={() => props.store.dismissError()}
      />
      <Show
        when={props.store.status()}
        fallback={
          <Show
            when={props.store.loadError()}
            fallback={<LoadingPane label={t("settings.remoteAccess.checking")} />}
          >
            {(message) => (
              <MessagePane
                error
                title={t("settings.remoteAccess.checkFailedTitle")}
                detail={message()}
              >
                <PaneAction disabled={check.busy()} onClick={() => void recheck()}>
                  {t("settings.actions.retry")}
                </PaneAction>
              </MessagePane>
            )}
          </Show>
        }
      >
        {(status) => (
          <SettingsScroll>
            <div class={list.list}>
              <Show when={status().canManage} fallback={<ViewAccess status={status()} />}>
                <ManageAccess
                  store={props.store}
                  onAct={(action) => void act(action)}
                  status={status()}
                  checking={check.busy()}
                  checkingSlow={check.slow()}
                  onCheck={() => void recheck()}
                />
              </Show>
            </div>
          </SettingsScroll>
        )}
      </Show>
    </div>
  );
}

export function RemoteAccessView(props: { store: RemoteAccessStore }) {
  useTrailRoot({ busy: () => props.store.pending() !== null });
  return <RemoteAccessBody store={props.store} />;
}

export function RemoteAccessPage(props: {
  store: RemoteAccessStore;
  onBack: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}) {
  const onBack = createMemo(() => props.onBack);
  useTrailStep({
    label: () => t("settings.remoteAccess.title"),
    back: () => onBack()(),
    busy: () => props.store.pending() !== null,
  });
  useCloseGuard(
    (guard) => props.onRegisterCloseGuard(guard),
    (reason) => {
      if (props.store.pending() !== null) return true;
      if (reason !== "escape") return false;
      onBack()();
      return true;
    },
  );
  onCleanup(() => queueMicrotask(() => props.store.dismissError()));
  return <RemoteAccessBody store={props.store} />;
}
