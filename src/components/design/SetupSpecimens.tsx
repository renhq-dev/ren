import { createSignal, Show } from "solid-js";
import type { Harness, HarnessDetail } from "../../lib/harnesses/harnessesAdmin";
import type { HarnessesStore } from "../../lib/harnesses/harnessesStore";
import type { RemoteAccessAction, RemoteAccessStatus } from "../../lib/platform/remoteAccess";
import type { RemoteAccessStore } from "../../lib/platform/remoteAccessStore";
import type { HostSetupStep } from "../../lib/threads/hostSetup";
import { HarnessSetupView } from "../firstRun/HarnessSetup";
import { HostSetupCardView } from "../firstRun/HostSetupCard";
import { RemoteAccessView } from "../settings/RemoteAccessSettings";
import { PairServerView } from "../setup/ServerSetup";
import { Button } from "../ui/Button";
import { STRESS_PATH } from "./fixtures";
import { Caption, Specimen, useCopy } from "./Specimen";

const REMOTE_URL = "https://studio.tail0a1b2c.ts.net:5173";
const LONG_HOST = "aleksandra-wisniewska-kowalczyk-build-machine.tail0a1b2c.ts.net";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const harness = (id: string, label: string, patch: Partial<Harness> = {}): Harness => ({
  provider: id,
  label,
  status: "unavailable",
  enabled: false,
  error: null,
  modelCount: 0,
  ...patch,
});

const detail = (
  status: "installed" | "not_installed",
  installUrl: string | null = null,
): HarnessDetail =>
  ({
    installation: { inspection: { status, version: "2.1.4" }, installUrl, canUpdate: false },
    updateCheck: null,
  }) as HarnessDetail;

function createHarnessSpecimen(
  initial: readonly Harness[],
  details: ReadonlyMap<string, HarnessDetail>,
): HarnessesStore {
  const [harnesses, setHarnesses] = createSignal(initial);
  const store: Partial<HarnessesStore> = {
    harnesses,
    details: () => details,
    loadError: () => null,
    actionError: () => null,
    switching: () => new Map(),
    dismissError: () => null,
    refresh: () => wait(900),
    setEnabled: async (id: string, enabled: boolean) => {
      setHarnesses((list) =>
        list.map((item) =>
          item.provider === id
            ? { ...item, enabled, status: enabled ? "loading" : "unavailable" }
            : item,
        ),
      );
    },
  };
  return store as HarnessesStore;
}

const READY: RemoteAccessStatus = {
  state: "ready",
  signedOut: false,
  dnsName: "studio.tail0a1b2c.ts.net",
  url: null,
  servePort: 5173,
  conflict: null,
  exposure: "none",
  port: 5173,
  command: "tailscale serve --bg --https=5173 http://127.0.0.1:5173",
  canManage: true,
  serverMode: "service",
  serviceInstalled: true,
  serviceCommand: null,
};
const ACTIVE: RemoteAccessStatus = {
  ...READY,
  state: "active",
  url: REMOTE_URL,
  exposure: "tailnet",
  command: "tailscale serve --https=5173 off",
  serverMode: "terminal",
  serviceInstalled: false,
  serviceCommand: "ren service install",
};
const PUBLIC_CONFLICT: RemoteAccessStatus = {
  ...READY,
  state: "conflict",
  servePort: 443,
  conflict: "http://127.0.0.1:5173",
  exposure: "public",
  command: "tailscale serve status",
};

function createAccessSpecimen(initial: RemoteAccessStatus): RemoteAccessStore {
  const [status, setStatus] = createSignal<RemoteAccessStatus | null>(initial);
  const [pending, setPending] = createSignal<RemoteAccessAction | null>(null);
  return {
    status,
    pending,
    loadError: () => null,
    actionError: () => null,
    adminUrl: () => null,
    load: () => wait(900),
    act: async (action) => {
      setPending(action);
      await wait(900);
      setPending(null);
      if (action === "install-service") {
        setStatus((current) =>
          current ? { ...current, serviceInstalled: true, serviceCommand: null } : current,
        );
        return;
      }
      setStatus((current) => {
        const next = action === "enable" ? ACTIVE : READY;
        return current
          ? {
              ...next,
              serverMode: current.serverMode,
              serviceInstalled: current.serviceInstalled,
              serviceCommand: current.serviceCommand,
            }
          : next;
      });
    },
    dismissError: () => {},
    open: () => () => {},
  };
}

const HARNESS_DETAILS = {
  missing: new Map([
    ["claude", detail("not_installed", "https://code.claude.com/docs/en/setup")],
    ["codex", detail("not_installed", "https://developers.openai.com/codex/cli")],
    ["opencode", detail("not_installed", "https://opencode.ai/docs")],
  ]),
  installed: new Map([
    ["claude", detail("installed")],
    ["codex", detail("installed")],
    ["opencode", detail("installed")],
  ]),
};
const HARNESSES = [
  harness("claude", "Claude Code"),
  harness("codex", "Codex"),
  harness("opencode", "OpenCode"),
];

const DONE: readonly HostSetupStep[] = [
  { id: "harness", done: true },
  { id: "project", done: true },
];
const NO_PROJECT: readonly HostSetupStep[] = [DONE[0], { id: "project", done: false }];
const WITH_PROJECT: readonly HostSetupStep[] = [
  ...DONE,
  { id: "remote-access", done: false },
  { id: "service", done: false },
  { id: "dictation", done: false },
];

function HarnessSpecimens() {
  const copy = useCopy();
  const missing = createHarnessSpecimen(HARNESSES, HARNESS_DETAILS.missing);
  const off = createHarnessSpecimen(HARNESSES, HARNESS_DETAILS.installed);
  const blocked = (long: boolean) =>
    createHarnessSpecimen(
      [
        harness("claude", "Claude Code", {
          enabled: true,
          status: "error",
          error: long
            ? `ENOENT: no such file or directory, open ${STRESS_PATH}`
            : "spawn claude EACCES",
        }),
        harness("codex", "Codex", {
          enabled: true,
          status: "error",
          error: "codex app-server exited with code 1: not signed in",
        }),
      ],
      HARNESS_DETAILS.installed,
    );
  const stores = { normal: blocked(false), stressed: blocked(true) };
  const hostLabel = () => copy<string | null>(null, LONG_HOST);
  const view = (store: () => HarnessesStore) => (
    <HarnessSetupView
      as="h3"
      store={store()}
      hostLabel={hostLabel()}
      onOpenHarnesses={() => {}}
      onOpenHarness={() => {}}
      onReady={() => {}}
    />
  );
  return (
    <Specimen
      title="Harness setup"
      source="HarnessSetup.tsx"
      note="Takes over the new-thread canvas until one harness is ready."
      wide
    >
      <Caption>Missing</Caption>
      <div data-setup-specimen="harness-missing">{view(() => missing)}</div>
      <Caption>Off</Caption>
      <div data-setup-specimen="harness-off">{view(() => off)}</div>
      <Caption>Blocked</Caption>
      <div data-setup-specimen="harness-blocked">
        {view(() => copy(stores.normal, stores.stressed))}
      </div>
    </Specimen>
  );
}

function RemoteAccessSpecimens() {
  const ready = createAccessSpecimen(READY);
  const active = createAccessSpecimen(ACTIVE);
  const publicConflict = createAccessSpecimen(PUBLIC_CONFLICT);
  return (
    <Specimen
      title="Remote access"
      source="RemoteAccessSettings.tsx"
      note="Neutral while private, warn when Tailscale needs attention, and danger once Funnel makes ren public."
      wide
    >
      <Caption>Ready</Caption>
      <div data-setup-specimen="access-ready">
        <RemoteAccessView store={ready} />
      </div>
      <Caption>Active</Caption>
      <div data-setup-specimen="access-active">
        <RemoteAccessView store={active} />
      </div>
      <Caption>Public conflict</Caption>
      <div data-setup-specimen="access-public">
        <RemoteAccessView store={publicConflict} />
      </div>
    </Specimen>
  );
}

function renderPairing(failed: boolean) {
  const [address, setAddress] = createSignal(failed ? REMOTE_URL : "");
  const [error, setError] = createSignal<string | null>(
    failed ? "Couldn't reach studio.tail0a1b2c.ts.net." : null,
  );
  const [troubled, setTroubled] = createSignal(failed);
  const [busy, setBusy] = createSignal(false);
  let inputEl: HTMLInputElement | undefined;
  return (
    <PairServerView
      as="h3"
      inputRef={(el) => (inputEl = el)}
      address={address()}
      error={error()}
      busy={busy()}
      troubled={troubled()}
      cancellable={failed}
      onInput={(value) => {
        setAddress(value);
        setError(null);
      }}
      onConnect={() => {
        setBusy(true);
        void wait(900).then(() => {
          setBusy(false);
          setTroubled(true);
          setError("Couldn't reach studio.tail0a1b2c.ts.net.");
          inputEl?.focus({ preventScroll: true });
        });
      }}
      onCancel={() => setTroubled(false)}
    />
  );
}

function PairingSpecimens() {
  return (
    <Specimen
      title="Native pairing"
      source="ServerSetup.tsx"
      note="A failed connection swaps the side panel and never moves the form."
      wide
    >
      <Caption>First launch</Caption>
      <div data-setup-specimen="pairing-default">{renderPairing(false)}</div>
      <Caption>Failed</Caption>
      <div data-setup-specimen="pairing-failed">{renderPairing(true)}</div>
    </Specimen>
  );
}

function FirstRunSpecimens() {
  const copy = useCopy();
  const [shown, setShown] = createSignal(true);
  const card = (steps: readonly HostSetupStep[]) => (
    <HostSetupCardView
      as="h3"
      steps={steps}
      hostLabel={copy<string | null>("studio", LONG_HOST)}
      harnessLabel="Claude Code"
      onAddProject={() => {}}
      onOpen={() => {}}
      onDismiss={() => setShown(false)}
    />
  );
  return (
    <Specimen
      title="First run"
      source="HostSetupCard.tsx"
      note="Sits below the composer until every step is done, the host has a thread, or it is dismissed. It can't be dismissed before the first project."
      wide
    >
      <Caption>No project yet</Caption>
      <div data-setup-specimen="host-no-project">{card(NO_PROJECT)}</div>
      <Caption>Project added</Caption>
      <div data-setup-specimen="host-project">
        <Show
          when={shown()}
          fallback={<Button onClick={() => setShown(true)}>Restore card</Button>}
        >
          {card(WITH_PROJECT)}
        </Show>
      </div>
    </Specimen>
  );
}

export function SetupSpecimens() {
  return (
    <>
      <HarnessSpecimens />
      <RemoteAccessSpecimens />
      <PairingSpecimens />
      <FirstRunSpecimens />
    </>
  );
}
