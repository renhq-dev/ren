import type { RenAgent } from "@ren/client";
import { createMemo, createSignal, For, Show } from "solid-js";
import { describeUnreachable } from "../../lib/daemon/reachability";
import type { RightSidebarView } from "../../lib/git/locationGitStore";
import type { Harness, HarnessDetail } from "../../lib/harnesses/harnessesAdmin";
import type { HarnessesStore } from "../../lib/harnesses/harnessesStore";
import {
  describeWorktreeSetup,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStore,
} from "../../lib/locations/worktreeSetup";
import type { NativeShell } from "../../lib/platform/platform";
import type { RemoteAccessAction, RemoteAccessStatus } from "../../lib/platform/remoteAccess";
import type { RemoteAccessStore } from "../../lib/platform/remoteAccessStore";
import type { HostSetupStep } from "../../lib/threads/hostSetup";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { HarnessSetupView } from "../firstRun/HarnessSetup";
import { HostSetupCardView } from "../firstRun/HostSetupCard";
import { RightSidebar } from "../rightSidebar/RightSidebar";
import rightSidebarPanelStyles from "../rightSidebar/RightSidebarPanel.module.css";
import { HarnessesOffWarningCard } from "../settings/HarnessesSettings";
import { RemoteAccessView } from "../settings/RemoteAccessSettings";
import { PairServerView } from "../setup/ServerSetup";
import { SidebarUpdateCard } from "../sidebar/SidebarUpdateCard";
import { SignInTerminalFailureCard } from "../terminals/TerminalView";
import { WorktreeSetupDialog } from "../thread/WorktreeSetupDialog";
import { OutOfQuotaCard } from "../timeline/OutOfQuotaCard";
import { TimelineSignInCard } from "../timeline/TimelineMarkers";
import CircleExclamationPoint from "lucide-solid/icons/circle-exclamation-point";
import { Button } from "../ui/Button";
import { DiagnosticBlock } from "../ui/Callout";
import { EditorialCommand, EditorialCompactCard, EditorialStatus } from "../ui/EditorialCard";
import { resolveSplashError } from "../ui/SplashScreen";
import { STRESS_PATH } from "./fixtures";
import { Caption, Specimen, useCopy } from "./Specimen";
import s from "./Specimen.module.css";
import statesStyles from "./StatesSection.module.css";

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
    accounts: () => [],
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

const DONE = [
  { id: "harness", done: true },
  { id: "project", done: true },
] as const satisfies readonly HostSetupStep[];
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

const QUOTA_NOW_MS = Date.parse("2026-12-23T12:00:00.000Z");
const QUOTA_RESETS_AT = "2026-12-23T14:14:00.000Z";
const noopAsync = () => Promise.resolve();

function createWorktreeSetupSpecimen(
  getSnapshot: () => WorktreeSetupSnapshot,
  blockedCommands?: () => readonly string[],
): WorktreeSetupStore {
  const [folded, setFolded] = createSignal(false);
  const [starting, setStarting] = createSignal(false);
  const blockedConfig = createMemo(() => {
    const snap = getSnapshot();
    if (snap.status !== "blocked") return { kind: "idle" as const };
    const commands =
      snap.detail.commands.length > 0
        ? snap.detail.commands.map((command) => command.command)
        : (blockedCommands?.() ?? []);
    return { kind: "ready" as const, commands };
  });
  const state = createMemo(() => {
    const inspected = blockedConfig();
    return describeWorktreeSetup(getSnapshot(), {
      reran: false,
      ...(inspected.kind === "ready" ? { blockedCommands: inspected.commands } : {}),
    });
  });
  return {
    worktreeId: () => "specimen-wt",
    state,
    folded,
    blockedConfig,
    refreshBlockedConfig: () => {},
    starting,
    rerunError: () => null,
    dismiss: () => setFolded(true),
    rerun: async () => {
      setStarting(true);
      await wait(900);
      setStarting(false);
    },
  };
}

function OutOfQuotaSpecimens() {
  const copy = useCopy();
  const [continuing, setContinuing] = createSignal(false);
  const runContinue = async () => {
    setContinuing(true);
    await wait(900);
    setContinuing(false);
  };
  return (
    <Specimen
      title="Out of quota"
      source="OutOfQuotaCard.tsx"
      note="Shows the reset countdown badge in the header across every state, with API key continuation or inline key entry."
      wide
    >
      <div class={s.specimenBody} data-recovery-specimen="out-of-quota">
        <Caption>With saved API key</Caption>
        <OutOfQuotaCard
          as="h3"
          card={{ harness: "claude", turnKey: "q1", claude: false, resetsAt: QUOTA_RESETS_AT }}
          accountTag={copy("Default", "Enterprise Research Sandbox")}
          hasKey
          nowMs={QUOTA_NOW_MS}
          connected
          continuing={continuing()}
          error={null}
          onSaveKey={noopAsync}
          onContinue={runContinue}
          onWait={() => {}}
        />
        <Caption>Without API key</Caption>
        <OutOfQuotaCard
          as="h3"
          card={{ harness: "antigravity", turnKey: "q2", claude: false, resetsAt: QUOTA_RESETS_AT }}
          hasKey={false}
          nowMs={QUOTA_NOW_MS}
          connected
          continuing={false}
          error={null}
          onSaveKey={noopAsync}
          onContinue={noopAsync}
          onWait={() => {}}
        />
        <Caption>Unsupported model</Caption>
        <OutOfQuotaCard
          as="h3"
          card={{ harness: "antigravity", turnKey: "q3", claude: true, resetsAt: QUOTA_RESETS_AT }}
          hasKey
          nowMs={QUOTA_NOW_MS}
          connected
          continuing={false}
          error={null}
          onSaveKey={noopAsync}
          onContinue={noopAsync}
          onWait={() => {}}
        />
      </div>
    </Specimen>
  );
}

const SETUP_SPECIMEN_THREAD = {
  id: "specimen-setup-thread",
  title: "Fix worktree race",
  status: "idle",
  provider: "claude",
  model: "claude-opus-4-1",
} as unknown as RenAgent;

const SETUP_SPECIMEN_ACTIVITY = {
  subagents: () => [],
  harnessSubagents: () => [],
  runningHarnessSubagents: () => [],
  subagentTree: () => ({ hasTree: false, activeEntries: [], completedEntries: [] }),
  subscriptions: () => ({ peers: [], quietSubagentIds: new Set<string>() }),
  bgItems: () => [],
  bgKnown: () => true,
  stoppingIds: () => ({}),
  stopWork: async () => {},
  stopError: () => null,
  clearStopError: () => {},
} as unknown as ThreadActivityStore;

function createSetupSidebarView(pathLabel: string, branch: string): RightSidebarView {
  return {
    location: () => ({
      kind: "worktree",
      isGit: true,
      repoHost: "github",
      repoLabel: "ren",
      repoSlug: "hectahertz/ren",
      repoUrl: "https://github.com/hectahertz/ren",
      pathLabel,
      rawCwd: `/Users/dev/.ren/worktrees/${pathLabel}`,
      rootPath: "/Users/dev/Developer/ren",
      branch,
      aheadCount: 2,
      behindCount: 0,
      isDirty: true,
      diffStat: null,
    }),
    isGit: () => true,
    changes: () => ({ kind: "files", files: 2, additions: 12, deletions: 4 }),
    baseRef: () => "origin/main",
    error: () => null,
    retry: () => {},
  };
}

function WorktreeSetupSpecimens() {
  const copy = useCopy();
  const [dialogTarget, setDialogTarget] = createSignal<{
    setup: WorktreeSetupStore;
    name: string;
    opener: HTMLElement | null;
    byKeyboard: boolean;
  } | null>(null);
  const running = createWorktreeSetupSpecimen(() => ({
    status: "running",
    detail: {
      type: "worktree_setup",
      worktreePath: "/repo/wt",
      branchName: "feat/editorial",
      log: "",
      commands: [
        {
          index: 0,
          command: "git submodule update --init",
          cwd: "/repo/wt",
          status: "completed",
          exitCode: 0,
          log: "Submodule path 'vendor/sdk': checked out 4f2c9e1",
        },
        {
          index: 1,
          command: "pnpm install --frozen-lockfile",
          cwd: "/repo/wt",
          status: "running",
          exitCode: null,
          log: "Progress: resolved 812, reused 812, downloaded 0, added 812",
        },
      ],
    },
    error: null,
  }));
  const completed = createWorktreeSetupSpecimen(() => ({
    status: "completed",
    detail: {
      type: "worktree_setup",
      worktreePath: "/repo/wt",
      branchName: "feat/editorial",
      log: "",
      commands: [
        {
          index: 0,
          command: "pnpm install --frozen-lockfile",
          cwd: "/repo/wt",
          status: "completed",
          exitCode: 0,
          log: "Packages: +42\nDone in 2.4s",
        },
      ],
    },
    error: null,
  }));
  const failed = createWorktreeSetupSpecimen(() => ({
    status: "failed",
    detail: {
      type: "worktree_setup",
      worktreePath: "/repo/wt",
      branchName: "feat/editorial",
      log: "",
      commands: [
        {
          index: 0,
          command: "pnpm install --frozen-lockfile",
          cwd: "/repo/wt",
          status: "completed",
          exitCode: 0,
          log: "Packages: +42\nDone in 2.4s",
        },
        {
          index: 1,
          command: "pnpm run build:daemon",
          cwd: "/repo/wt",
          status: "failed",
          exitCode: 1,
          log: "packages/server/src/index.ts:14:5 - error TS2304: Cannot find name 'DaemonConfig'.",
        },
      ],
    },
    error: null,
  }));
  const blocked = createWorktreeSetupSpecimen(
    () => ({
      status: "blocked",
      blockedSource: {
        kind: "change_request",
        forge: "github",
        number: 42,
        headRepository: copy(
          "contributor/ren",
          "aleksandra-wisniewska-kowalczyk-org/ren-editorial-worktree-fork",
        ),
      },
      detail: {
        type: "worktree_setup",
        worktreePath: "/repo/wt",
        branchName: "pr-42",
        log: "",
        commands: [],
      },
      error: null,
    }),
    () =>
      [{ command: "pnpm install --frozen-lockfile" }, { command: "pnpm run build:daemon" }].map(
        (entry) => entry.command,
      ),
  );

  const cards = [
    {
      id: "running",
      caption: "Running",
      name: "goofy-ostrich",
      branch: "feat/editorial",
      setup: running,
    },
    {
      id: "completed",
      caption: "Completed",
      name: "goofy-ostrich",
      branch: "feat/editorial",
      setup: completed,
    },
    {
      id: "failed",
      caption: "Failed (× folds to row)",
      name: "goofy-ostrich",
      branch: "feat/editorial",
      setup: failed,
    },
    {
      id: "blocked",
      caption: "Blocked (fork PR)",
      name: "pr-42-fork",
      branch: "pr-42",
      setup: blocked,
    },
  ] as const;

  return (
    <Specimen
      title="Worktree setup"
      source="RightSidebar.tsx WorktreeSetupDialog.tsx"
      note="Worktree setup lives at the bottom of Right sidebar › Location with zero stage overlay. Click any setup row or card action to open WorktreeSetupDialog."
      wide
    >
      <div class={statesStyles.sidebarUpdateGrid} data-recovery-specimen="worktree-setup">
        <For each={cards}>
          {(entry) => (
            <div class={statesStyles.sidebarUpdateCell}>
              <Caption>{entry.caption}</Caption>
              <div class={statesStyles.sidebarFrame}>
                <RightSidebar
                  class={rightSidebarPanelStyles.scroll}
                  thread={SETUP_SPECIMEN_THREAD}
                  view={createSetupSidebarView(entry.name, entry.branch)}
                  activity={SETUP_SPECIMEN_ACTIVITY}
                  worktreeSetup={entry.setup}
                  sameWorktreeThreads={[]}
                  docked
                  onOpenSubagent={() => {}}
                  onOpenGit={() => {}}
                  onOpenFiles={() => {}}
                  onOpenSetup={(opener, byKeyboard) =>
                    setDialogTarget({
                      setup: entry.setup,
                      name: entry.name,
                      opener: opener ?? null,
                      byKeyboard: Boolean(byKeyboard),
                    })
                  }
                />
              </div>
            </div>
          )}
        </For>
      </div>
      <Show when={dialogTarget()}>
        {(target) => (
          <WorktreeSetupDialog
            open
            setup={target().setup}
            worktreeName={target().name}
            hostId=""
            isMobile={false}
            byKeyboard={target().byKeyboard}
            getReturnFocusEl={() => target().opener}
            onClose={() => setDialogTarget(null)}
          />
        )}
      </Show>
    </Specimen>
  );
}

function RecoveryCardsSpecimens() {
  const copy = useCopy();
  const [refreshing, setRefreshing] = createSignal(false);
  const [retrying, setRetrying] = createSignal(false);
  return (
    <Specimen
      title="Sign-in and harness recovery"
      source="TimelineMarkers.tsx TerminalView.tsx HarnessesSettings.tsx"
      note="Inline sign-in recovery, failed sign-in terminal retry, and Settings › Harnesses off warning."
      wide
    >
      <div class={s.specimenBody} data-recovery-specimen="recovery-cards">
        <Caption>Timeline sign-in recovery</Caption>
        <TimelineSignInCard
          as="h3"
          itemKey="specimen-signin"
          harnessLabel="Claude Code"
          accountTag={copy("Alternate", "Enterprise Research Sandbox")}
          diagnostic={
            "authentication_failed: Authentication failed\nPlease authenticate to continue. Run `/login` to log in."
          }
          onOpenHarnesses={() => {}}
          onSignIn={() => {}}
        />
        <Caption>Failed sign-in terminal</Caption>
        <SignInTerminalFailureCard
          as="h3"
          label={copy("Alternate", "Enterprise Research Sandbox")}
          error={copy(
            "Couldn't find a directory to start sign-in.",
            `ENOENT: no such file or directory, chdir ${STRESS_PATH}`,
          )}
          retrying={retrying()}
          onClose={() => {}}
          onRetry={() => {
            setRetrying(true);
            void wait(900).then(() => setRetrying(false));
          }}
        />
        <Caption>Settings › Harnesses warning</Caption>
        <HarnessesOffWarningCard
          as="h3"
          count={2}
          hostLabel={copy<string | null>(null, LONG_HOST)}
          connected
          refreshing={refreshing()}
          onRefresh={() => {
            setRefreshing(true);
            void wait(900).then(() => setRefreshing(false));
          }}
        />
      </div>
    </Specimen>
  );
}

const IOS_SHELL: NativeShell = {
  platform: "ios",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.28.3",
};

const MAC_SHELL: NativeShell = {
  platform: "macos",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.28.3",
  commands: ["native_update_status", "check_native_update", "relaunch_app"],
};

const MAC_LEGACY_SHELL: NativeShell = {
  platform: "macos",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.28.3",
};

function UpdatesSpecimens() {
  const copy = useCopy();
  const [reloading, setReloading] = createSignal(false);
  const [checking, setChecking] = createSignal(false);
  const [relaunching, setRelaunching] = createSignal(false);
  const [installing, setInstalling] = createSignal(false);
  const hostLabel = () => copy("studio", LONG_HOST);
  return (
    <Specimen
      title="Updates"
      source="SidebarUpdateCard.tsx appUpdates.ts"
      note="Single update surface anchored above Usage in the left sidebar across all actionable and transient manual-check states."
      wide
    >
      <div class={statesStyles.sidebarUpdateGrid} data-recovery-specimen="updates">
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>ren client ready</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="native-update-ready"
              shell={MAC_SHELL}
              nativeStatus={{ status: "ready", version: "0.29.0" }}
              nativeVersion="0.29.0"
              nativeBusy={relaunching()}
              nativePending={relaunching()}
              onRelaunch={() => {
                setRelaunching(true);
                void wait(900).then(() => setRelaunching(false));
              }}
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>Host reload</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="update-ready"
              shell={null}
              hostVersion="0.28.4"
              checking={reloading()}
              checkPending={reloading()}
              onReload={() => {
                setReloading(true);
                void wait(900).then(() => setReloading(false));
              }}
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>CLI release</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="release-available"
              shell={null}
              latestVersion="0.28.4"
              hostLabel={hostLabel()}
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>iOS host update</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="release-available"
              shell={IOS_SHELL}
              latestVersion="0.28.4"
              hostLabel={hostLabel()}
              checking={checking()}
              checkPending={checking()}
              onCheckAgain={() => {
                setChecking(true);
                void wait(900).then(() => setChecking(false));
              }}
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>Mac native required</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="native-update-required"
              shell={MAC_SHELL}
              hostVersion="0.29.0"
              nativeStatus={{ status: "idle" }}
              nativeBusy={installing()}
              nativePending={installing()}
              onInstallNative={() => {
                setInstalling(true);
                void wait(900).then(() => setInstalling(false));
              }}
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>Mac native required (legacy)</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="native-update-required"
              shell={MAC_LEGACY_SHELL}
              hostVersion="0.29.0"
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>iOS TestFlight required</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="native-update-required"
              shell={IOS_SHELL}
              hostVersion="0.29.0"
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>iOS client update</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="native-update-available"
              shell={IOS_SHELL}
              nativeAvailableVersion="0.29.0"
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>Mac legacy client update</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice="native-update-available"
              shell={MAC_LEGACY_SHELL}
              nativeAvailableVersion="0.29.0"
              onDismiss={() => {}}
            />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>Manual check: Checking</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard notice={null} shell={null} feedback={{ kind: "checking" }} />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>Manual check: Up to date</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard notice={null} shell={null} feedback={{ kind: "up-to-date" }} />
          </div>
        </div>
        <div class={statesStyles.sidebarUpdateCell}>
          <Caption>Manual check: Error</Caption>
          <div class={statesStyles.sidebarFrame}>
            <SidebarUpdateCard
              notice={null}
              shell={null}
              feedback={{
                kind: "error",
                title: "Couldn't check for updates",
                detail: copy("HTTP 502", "connect ETIMEDOUT registry.npmjs.org:443"),
              }}
              onRetryCheck={() => {}}
              onDismissError={() => {}}
            />
          </div>
        </div>
      </div>
    </Specimen>
  );
}

function SplashErrorPreview(props: {
  error: string | null;
  diagnostic?: string | null;
  command?: string | null;
  hint?: string | null;
  retrying?: boolean;
}) {
  const resolved = createMemo(() => resolveSplashError(props));
  return (
    <EditorialCompactCard
      as="h3"
      tone="danger"
      icon={<CircleExclamationPoint size={15} strokeWidth={1.85} aria-hidden="true" />}
      title={resolved().title}
      detail={resolved().detail ?? undefined}
      meta={props.retrying ? <EditorialStatus live>Retrying…</EditorialStatus> : undefined}
      actions={
        <Button variant="secondary" size="sm" onClick={() => {}}>
          Retry
        </Button>
      }
    >
      <Show when={props.command}>
        {(command) => <EditorialCommand label="Start it with" command={command()} />}
      </Show>
      <Show when={resolved().diagnostic}>
        {(text) => <DiagnosticBlock>{text()}</DiagnosticBlock>}
      </Show>
    </EditorialCompactCard>
  );
}

function SplashErrorSpecimens() {
  const copy = useCopy();
  const prodDaemon = describeUnreachable({ kind: "daemon", address: "127.0.0.1:6768" }, false);
  return (
    <Specimen
      title="Splash & startup errors"
      source="SplashScreen.tsx reachability.ts"
      note="Boot errors pair a calm human title with a production start command chip and separate monospace diagnostics."
      wide
    >
      <div class={s.specimenBody} data-recovery-specimen="splash-error">
        <Caption>ren unreachable (production)</Caption>
        <SplashErrorPreview
          error={prodDaemon.title}
          hint={prodDaemon.hint}
          command={prodDaemon.command}
          diagnostic={copy(
            "connect ECONNREFUSED 127.0.0.1:6768",
            `ENOENT: no such file or directory, open ${STRESS_PATH}`,
          )}
          retrying
        />
        <Caption>Mac startup failure</Caption>
        <SplashErrorPreview
          error="Couldn't reach ren"
          hint="Make sure ren is running on this Mac, then retry."
          diagnostic={copy(
            "probe failed: connection refused on 127.0.0.1:5173",
            `probe failed: connect ECONNREFUSED ${STRESS_PATH}`,
          )}
        />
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
      <OutOfQuotaSpecimens />
      <WorktreeSetupSpecimens />
      <RecoveryCardsSpecimens />
      <UpdatesSpecimens />
      <SplashErrorSpecimens />
    </>
  );
}
