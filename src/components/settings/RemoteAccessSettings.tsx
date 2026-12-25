import { createMemo, createSignal, Match, onCleanup, Show, Switch, type JSX } from "solid-js";
import Lock from "lucide-solid/icons/lock";
import MonitorSmartphone from "lucide-solid/icons/monitor-smartphone";
import Server from "lucide-solid/icons/server";
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point";
import { createAction } from "../../lib/actionStatus";
import { openExternalUrl } from "../../lib/links";
import { createDelayedPending } from "../../lib/pending";
import { encodeQr, qrPath } from "../../lib/platform/qrCode";
import type { RemoteAccessAction, RemoteAccessStatus } from "../../lib/platform/remoteAccess";
import type { RemoteAccessStore } from "../../lib/platform/remoteAccessStore";
import { useCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { CopyButton } from "../ui/CopyButton";
import { Button } from "../ui/Button";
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
import { InlineExternalLink } from "../ui/InlineLink";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "../ui/States";
import styles from "./RemoteAccessSettings.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

const DOWNLOAD_URL = "https://tailscale.com/download";
const HTTPS_ADMIN_URL = "https://login.tailscale.com/admin/dns";
const QUIET_MODULES = 4;
const MODULE_PX = 4;

const DEVICE_STEPS = [
  { detail: "Install Tailscale on the device and sign in to the same Tailscale network." },
  { detail: "Scan the code with the Camera app to open ren in Safari." },
  { detail: "Tap Share, then Add to Home Screen." },
];

const TAILSCALE_STEPS = [
  {
    title: "Private connection",
    detail:
      "Your devices reach the primary host over your own Tailscale network, not the open internet.",
  },
  {
    title: "Automatic HTTPS",
    detail: "Tailscale gives ren a secure address and renews its certificate.",
  },
];

const HTTPS_STEPS = [
  { detail: "Open Tailscale's admin page and go to DNS." },
  { detail: "Under HTTPS Certificates, choose Enable HTTPS." },
  { detail: "Come back here and turn on remote access." },
];

const READY_POINTS = [
  {
    icon: MonitorSmartphone,
    title: "Private to your tailnet",
    detail: "Only devices signed in to your Tailscale network can connect.",
  },
  { icon: Lock, title: "Automatic HTTPS", detail: "Tailscale issues and renews the certificate." },
];

interface AccessCopy {
  title: string;
  detail: string;
}

function describeAccess(status: RemoteAccessStatus): AccessCopy {
  switch (status.state) {
    case "missing":
      return {
        title: "Tailscale isn't installed",
        detail:
          "ren uses Tailscale to reach the primary host from your other devices. Install it here first.",
      };
    case "stopped":
      return status.signedOut
        ? {
            title: "Tailscale is signed out",
            detail: "Sign in to Tailscale on the primary host, then check again.",
          }
        : {
            title: "Tailscale isn't connected",
            detail: "Open Tailscale on the primary host and connect, then check again.",
          };
    case "no_https":
      return {
        title: "Tailscale needs HTTPS",
        detail:
          "Turn on HTTPS certificates for your Tailscale network, then turn on remote access.",
      };
    case "ready":
      return {
        title: "Remote access is off",
        detail: "Open ren from your phone, tablet, or another computer.",
      };
    case "active":
      return status.exposure === "public"
        ? {
            title: "Remote access is public",
            detail:
              "Tailscale Funnel lets anyone on the internet open ren. Turn remote access off to stop it.",
          }
        : {
            title: "Remote access is on",
            detail: "Only devices on your Tailscale network can open ren.",
          };
    case "conflict":
      if (status.exposure === "public") {
        return {
          title: "ren may be public",
          detail: `Tailscale Funnel opens ren's port to the internet through port ${status.servePort}. Stop it, then check again.`,
        };
      }
      if (status.exposure === "tailnet") {
        return {
          title: "Tailscale already uses ren's port",
          detail: `Its settings for port ${status.servePort} point there, and ren can't change them. Remove them, then check again.`,
        };
      }
      return {
        title: `Port ${status.servePort} is taken`,
        detail: `Tailscale already serves ${status.conflict ?? "something else"} there. Free the port, then check again.`,
      };
    default:
      return status.state satisfies never;
  }
}

function accessTone(status: RemoteAccessStatus): "neutral" | "warn" | "danger" {
  if (status.exposure === "public") return "danger";
  return status.state === "no_https" || status.state === "conflict" ? "warn" : "neutral";
}

const COMMAND_TITLES: Partial<Record<RemoteAccessStatus["state"], string>> = {
  active: "Command to turn it off",
  conflict: "Command to see what's there",
};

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
          aria-label={`QR code for ${props.url}`}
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
          title="iPhone and iPad"
          steps={DEVICE_STEPS}
          note="In the ren app, enter the address above instead."
        />
      </div>
    </div>
  );
}

function AccessCommand(props: { status: RemoteAccessStatus }) {
  return (
    <Show when={props.status.command}>
      {(command) => (
        <EditorialCommand
          label={COMMAND_TITLES[props.status.state] ?? "Command to turn it on"}
          command={command()}
        />
      )}
    </Show>
  );
}

function ActiveTurnOffCommand(props: { command: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <div class={styles.commandDisclosure}>
      <CollapseToggle
        open={open()}
        bleed
        class={styles.commandToggle}
        onToggle={() => setOpen((shown) => !shown)}
      >
        Command to turn it off
      </CollapseToggle>
      <Disclosure open={open()}>
        <EditorialCommand command={props.command} />
      </Disclosure>
    </div>
  );
}

function conflictSteps(status: RemoteAccessStatus) {
  const look = status.command ? [{ detail: "Run the command to see what Tailscale serves." }] : [];
  return [
    ...look,
    {
      detail:
        status.exposure === "public"
          ? `Turn off Tailscale Funnel for port ${status.servePort} on the primary host.`
          : `Remove what Tailscale serves on port ${status.servePort}.`,
    },
    { detail: "Come back here and check again." },
  ];
}

function AccessAside(props: { status: RemoteAccessStatus }) {
  const is = (state: RemoteAccessStatus["state"]) => props.status.state === state;
  return (
    <Switch>
      <Match when={is("missing")}>
        <EditorialSteps title="What Tailscale adds" steps={TAILSCALE_STEPS} />
      </Match>
      <Match when={is("stopped")}>
        <EditorialStatus tone="success">Tailscale is installed</EditorialStatus>
        <EditorialStatus>{props.status.signedOut ? "Signed out" : "Not connected"}</EditorialStatus>
        <EditorialStatus>Remote access is waiting for Tailscale</EditorialStatus>
      </Match>
      <Match when={is("no_https")}>
        <EditorialSteps title="Turn on HTTPS certificates" steps={HTTPS_STEPS} />
        <AccessCommand status={props.status} />
      </Match>
      <Match when={is("ready")}>
        <EditorialStatus tone="success">HTTPS certificates are on</EditorialStatus>
        <EditorialStatus>{`Port ${props.status.servePort} is free`}</EditorialStatus>
        <AccessCommand status={props.status} />
      </Match>
      <Match when={is("active") && props.status.exposure === "public"}>
        <EditorialSteps
          title="Make ren private again"
          steps={[
            { detail: "Turn off remote access here, or run the command on the primary host." },
            {
              detail:
                "If ren is still public after that, turn off Tailscale Funnel on the primary host too.",
            },
          ]}
        />
        <AccessCommand status={props.status} />
      </Match>
      <Match when={is("active")}>
        <DeviceGuide url={props.status.url} />
      </Match>
      <Match when={is("conflict")}>
        <EditorialSteps
          title={props.status.exposure === "public" ? "Make ren private again" : "Free the port"}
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
        <EditorialStatus tone="danger">Public through Tailscale Funnel</EditorialStatus>
      </Match>
      <Match when={props.status.state === "active"}>
        <EditorialStatus tone="success">Private over Tailscale</EditorialStatus>
      </Match>
      <Match when={props.status.state === "ready"}>
        <EditorialStatus tone="success">Tailscale connected</EditorialStatus>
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
      aria-busy={running() || undefined}
      onClick={() => props.onAct(props.run)}
    >
      {props.children}
    </Button>
  );
}

function ServiceSection(props: AccessProps) {
  const hasCommand = createMemo(() => Boolean(props.status.serviceCommand));
  const installAction = createMemo(() =>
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
        Install
      </ActionButton>
    ) : undefined,
  );
  return (
    <section>
      <SectionHeader as="h3">Background service</SectionHeader>
      <div class={`${parts.listInset} ${styles.access}`} data-access-row="service" tabIndex={-1}>
        <EditorialCompactCard
          as="h3"
          tone="neutral"
          icon={<Server size={15} strokeWidth={1.85} aria-hidden="true" />}
          title={props.status.serviceInstalled ? "Installed" : "ren is running in a terminal"}
          detail={
            props.status.serviceInstalled
              ? "It takes over once you stop ren in the terminal."
              : "ren stops when you close the terminal. The background service keeps it running and starts it at login."
          }
          actions={installAction()}
        >
          <Show when={props.status.serviceCommand}>
            {(command) => <EditorialCommand label="Command to install it" command={command()} />}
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
      <div class={`${parts.listInset} ${styles.access}`} data-access-row="access" tabIndex={-1}>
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
                  Get Tailscale
                </Button>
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
                    Check again
                  </Button>
                }
              >
                <ActionButton
                  store={props.store}
                  onAct={props.onAct}
                  status={props.status}
                  checking={props.checking}
                  run={on() ? "disable" : "enable"}
                  primary={!on()}
                >
                  {on() ? "Turn off" : "Turn on"}
                </ActionButton>
              </Show>
              <Show when={props.status.state === "no_https"}>
                <span class={styles.link}>
                  <InlineExternalLink href={props.store.adminUrl() ?? HTTPS_ADMIN_URL}>
                    Open Tailscale's admin page
                  </InlineExternalLink>
                </span>
              </Show>
            </>
          }
          aside={<AccessAside status={props.status} />}
        >
          <Show when={props.status.state === "ready"}>
            <EditorialPoints points={READY_POINTS} />
          </Show>
          <Show when={on() && props.status.exposure !== "public"}>
            <div class={styles.commands}>
              <Show when={props.status.url}>
                {(url) => <EditorialCommand label="Address" command={url()} />}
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
          <span class={list.title}>Connected from another device</span>
          <span class={list.subtitle}>
            To change remote access, open this page on the host that runs ren.
          </span>
        </div>
      </div>
      <CopyRow
        title="Address"
        value={props.status.url ?? window.location.origin}
        label="Copy address"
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
        action={props.store.actionError() ? undefined : "Retry"}
        dismissible
        onAction={() => void recheck()}
        onDismiss={() => props.store.dismissError()}
      />
      <Show
        when={props.store.status()}
        fallback={
          <Show
            when={props.store.loadError()}
            fallback={<LoadingPane label="Checking remote access" />}
          >
            {(message) => (
              <MessagePane error title="Couldn't check remote access" detail={message()}>
                <PaneAction disabled={check.busy()} onClick={() => void recheck()}>
                  Retry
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
    label: () => "Remote access",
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
  onCleanup(() => props.store.dismissError());
  return <RemoteAccessBody store={props.store} />;
}
