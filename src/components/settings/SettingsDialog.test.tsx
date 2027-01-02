import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { createProjectsHost, type ProjectsHostConnection } from "../../lib/daemon/projects";
import {
  getHostConfigStore,
  type DaemonConfig,
  type HostConfigStore,
} from "../../lib/daemon/hostConfigStore";
import {
  createInstructionsStore,
  type InstructionsStore,
} from "../../lib/settings/instructionsStore";
import { createSystemStore } from "../../lib/settings/systemStore";
import { MutableDaemonConfigSchema } from "@ren/protocol/messages";
import { emptyInstructions, type InstructionsFile } from "@ren/protocol/ren/instructions";
import type { HostSummary, Project } from "../../lib/daemon/domain";
import type { StoredSchedule } from "../../lib/settings/schedules";
import {
  createStrictRenDaemonClient,
  createStubAdminClient,
  createStubProjectsDaemon,
  createStubSchedulesClient,
} from "../../test/fakeDaemonClient";
import { setLocale } from "../../lib/i18n/runtime";
import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { createRoot, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { PRIMARY_HOST_VALUE } from "../../lib/daemon/hostOptions";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { modalLayers } from "../../lib/interaction/overlay";
import type { ApiKeyStore } from "../../lib/usage/apiKeyStore";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { Profile } from "../../lib/harnesses/profiles";
import { createSettingsController } from "../../lib/settings/settingsController";
import type { ReleaseCheck } from "../../lib/platform/releaseCheck";
import { createAppUpdatesStore, type AppUpdatesStore } from "../../lib/platform/appUpdates";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { DEFAULT_DICTATION_CONFIG_VIEW } from "../../lib/dictation/dictationConfig";
import list from "../ui/SettingsList.module.css";
import {
  SettingsDialog,
  type SettingsEntryPage,
  type SettingsPage,
  type SettingsTab,
} from "./SettingsDialog";
import { fakeStore } from "./settingsTrail.fixtures";
import { fakeDaemon, fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
import { fakePluginClient } from "../../test/fakePluginClient";
import { stubMatchMedia } from "../../test/domStubs";

const openSystem = vi.fn((_options?: unknown) => () => {});
const systemStore = fakeStore({
  loaded: () => true,
  open: openSystem,
  dictation: () => ({ enabled: true }),
  models: () => [],
  pendingModels: () => new Map(),
  predictions: () => ({
    enabled: true,
    model: null,
    configLoaded: true,
  }),
  savingPredictions: () => false,
  autoPick: async () => null,
});
const closeHarnesses = vi.fn();
const openHarnesses = vi.fn((_options?: { preserveDetails?: boolean }) => closeHarnesses);
const harnessStore = fakeStore({
  harnesses: () => [
    {
      harnessId: "claude",
      label: "Claude",
      status: "ready",
      enabled: true,
      error: null,
      modelCount: 2,
    },
  ],
  accounts: () => [],
  accountsSynced: () => true,
  details: () => new Map(),
  phases: () => new Map(),
  switching: () => new Map(),
  removingAccounts: () => new Set(),
  accountStates: () => new Map(),
  defaultConfigDirs: () => new Map(),
  refresh: async () => {},
  open: openHarnesses,
});
const dictationStore = fakeStore({
  loaded: () => true,
  engineKnown: () => true,
  config: () => DEFAULT_DICTATION_CONFIG_VIEW,
});

let systemStoreFor: (client: RenDaemonClient) => object = () => systemStore;
vi.mock("../../lib/settings/systemStore", async (load) => ({
  ...(await load<object>()),
  getSystemStore: (client: RenDaemonClient) => systemStoreFor(client),
}));
vi.mock("../../lib/dictation/dictationConfigStore", async (load) => ({
  ...(await load<object>()),
  getDictationConfigStore: () => dictationStore,
}));
vi.mock("../../lib/harnesses/harnessesStore", async (load) => ({
  ...(await load<object>()),
  getHarnessesStore: () => harnessStore,
}));
vi.mock("../../lib/harnesses/harnesses", () => ({
  primaryHarnessCatalog: {
    getCached: () => [],
    getRawSnapshot: () => null,
    load: async () => null,
  },
  hostHarnessCatalog: () => ({
    getCached: () => [],
    getRawSnapshot: () => null,
    load: async () => null,
  }),
}));

const profile = (id: string) =>
  ({
    id,
    name: id,
    harnessId: "claude",
    model: "opus",
    notes: "",
    instructions: "",
    options: {},
  }) as unknown as Profile;
const client = {
  admin: {
    ...fakePluginClient(async () => {
      throw new Error("unsupported");
    }).client,
    getLastServerInfoMessage: () => null,
  },
  projects: {
    projects: () => [
      { projectId: "p1", projectDisplayName: "ren", projectRootPath: "/ren", projectKind: "git" },
    ],
    locations: () => [],
    threads: () => [],
    ensureLoaded: () => {},
    forceRefresh: () => {},
  },
  schedules: {
    scheduleList: async () => ({ schedules: [], error: null }),
  },
  harnesses: {},
} as unknown as RenDaemonClient;

const STORED_SCHEDULE = {
  id: "nightly",
  name: "Nightly",
  prompt: "Report",
  status: "active",
  cadence: { type: "cron", expression: "0 7 * * *" },
  target: { type: "new-agent", config: { provider: "claude", cwd: "/ren" } },
  createdAt: "",
  updatedAt: "v1",
  nextRunAt: null,
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
  runs: [],
};

let host: HTMLDivElement;
let dispose: (() => void) | null = null;
let errors: unknown[] = [];
const onError = (event: ErrorEvent) => {
  errors.push(event.error ?? event.message);
  event.preventDefault();
};
const [profiles, setProfiles] = createRoot(() => createSignal<Profile[]>([]));

beforeEach(() => {
  errors = [];
  systemStoreFor = () => systemStore;
  openSystem.mockClear();
  openHarnesses.mockClear();
  closeHarnesses.mockClear();
  setProfiles([profile("Reviewer"), profile("Builder")]);
  window.addEventListener("error", onError);
  stubMatchMedia();
  vi.stubGlobal("CSS", { escape: (value: string) => value, supports: () => false });
  Element.prototype.animate = () => {
    const anim: {
      playState: string;
      currentTime: number | null;
      onfinish: (() => void) | null;
      cancel: () => void;
      addEventListener: () => void;
    } = {
      playState: "running",
      currentTime: 0,
      onfinish: null,
      cancel() {
        anim.playState = "idle";
        anim.onfinish = null;
      },
      addEventListener() {},
    };
    queueMicrotask(() => {
      if (anim.playState === "running") {
        anim.playState = "finished";
        anim.onfinish?.();
      }
    });
    return anim as unknown as Animation;
  };
  Element.prototype.scrollIntoView = () => {};
  host = document.createElement("div");
  document.body.append(host);
  vi.useFakeTimers();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  window.removeEventListener("error", onError);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "animate");
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

const settle = () => vi.advanceTimersByTimeAsync(32);
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const all = (selector: string) => [...dialog().querySelectorAll<HTMLElement>(selector)];
const row = (tab: SettingsPage) =>
  dialog().querySelector<HTMLElement>(
    `[data-settings-tab="${tab}"], [data-settings-utility="${tab}"]`,
  )!;
const button = (name: string) =>
  all("button").find((el) => (el.getAttribute("aria-label") ?? el.textContent)?.trim() === name)!;
const title = () => all("h2").at(-1)?.textContent;
const crumbs = () => all('nav[aria-label="Breadcrumb"] button').map((el) => el.textContent);
const back = () => dialog().querySelector<HTMLElement>("[data-crumb-back]")!;
const key = (name: string) => {
  const result = (document.activeElement ?? dialog()).dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
  );
  flush();
  return result;
};
const step = async (run: () => void) => {
  run();
  await settle();
};
const editDictation = () =>
  step(() =>
    must(
      dialog().querySelectorAll<HTMLElement>('input[name="dictation-engine"]')[0],
      "dictation-engine radio",
    ).click(),
  );
const openDictation = () =>
  step(() => dialog().querySelector<HTMLElement>("[data-dictation]")!.click());

async function open(
  mobile: boolean,
  target?: SettingsPage | SettingsEntryPage,
  extra?: {
    daemon?: Parameters<typeof fakeDaemon>[0];
    primaryCatalog?: HarnessCatalogEntry[];
    selectedHostId?: string | null;
    appUpdates?: AppUpdatesStore;
    onShowUpdateInSidebar?: () => void;
    onWhatsNewViewed?: () => void;
    closed?: boolean;
    instructions?: InstructionsStore | null;
  },
) {
  const [isMobile, setMobile] = createSignal(mobile);
  let settings!: ReturnType<typeof createSettingsController>;
  const primaryCatalog = extra?.primaryCatalog ?? [];
  const appUpdates =
    extra?.appUpdates ??
    createAppUpdatesStore({
      current: {
        bundleId: "test",
        builtAt: "2026-01-01T00:00:00.000Z",
        minNativeApi: 1,
        appVersion: "0.0.1",
      },
      shell: null,
      autoCheck: false,
      fetchManifest: async () => ({
        bundleId: "test",
        builtAt: "2026-01-01T00:00:00.000Z",
        minNativeApi: 1,
        appVersion: "0.0.1",
      }),
      fetchRelease: async () => ({ latestVersion: "0.0.1", checkedAt: 1 }),
    });
  const onShowUpdateInSidebar = extra?.onShowUpdateInSidebar ?? (() => {});
  dispose = render(() => {
    const daemon = fakeDaemon({
      getClient: () => client,
      profiles: fakeProfiles({
        list: profiles,
        move: async (id, delta) => {
          const next = [...profiles()];
          const from = next.findIndex((entry) => entry.id === id);
          next.splice(from + delta, 0, ...next.splice(from, 1));
          return setProfiles(next);
        },
      }),
      ...extra?.daemon,
    });
    const hostRegistry = fakeHostRegistry(daemon, () => primaryCatalog);
    settings = createSettingsController({
      daemon,
      hostRegistry,
      sidebar: {
        peer: hostRegistry.sidebar.peer,
        state: () => DEFAULT_SIDEBAR_STATE,
        setDefaultProject: () => {},
        setProjectLocation: () => {},
        clearProjectDefaults: () => {},
        setProjectDefault: () => {},
      },
      currentLocation: () => null,
      canOpenThread: () => true,
      openThread: () => {},
      beforeOpen: () => {},
      isMobile,
    });
    const renderDialog = () => (
      <SettingsDialog
        open={settings.open()}
        isMobile={isMobile()}
        tab={settings.tab()}
        onTabChange={settings.setTab}
        onClose={settings.close}
        onBeforeClose={settings.guard}
        onRequestDialogClose={settings.completeDiscard}
        harnessCatalog={settings.harnessCatalog()}
        primaryHarnessCatalog={primaryCatalog}
        alternateAccounts={[]}
        usageReports={[]}
        hosts={settings.hosts}
        hostScope={settings.hostScope()}
        primaryClient={settings.primaryClient()}
        primaryConnected
        onSignInAccount={() => {}}
        onAccountsChanged={() => {}}
        entryPage={settings.entryPage()}
        onEntryPageShown={settings.clearEntryPage}
        projectDefaults={settings.projectDefaults}
        client={settings.client()}
        connected={settings.connected()}
        onRegisterCloseGuard={settings.registerCloseGuard}
        appUpdates={appUpdates}
        onShowUpdateInSidebar={onShowUpdateInSidebar}
        onWhatsNewViewed={extra?.onWhatsNewViewed}
        schedulesForHost={settings.schedulesForHost}
        apiKeys={{
          antigravity: fakeStore({}) as unknown as ApiKeyStore,
          claude: fakeStore({}) as unknown as ApiKeyStore,
        }}
        profiles={settings.profiles}
      />
    );
    return extra?.instructions !== undefined ? (
      <PluginFeaturesContext value={{ ...defaultPluginFeatures, instructions: extra.instructions }}>
        {renderDialog()}
      </PluginFeaturesContext>
    ) : (
      renderDialog()
    );
  }, host);
  if (extra?.selectedHostId !== undefined) settings.setSelectedHostId(extra.selectedHostId);
  if (!extra?.closed) {
    settings.openSettings(target);
    await settle();
  }
  return { settings, setMobile };
}

const GPU_HOST = {
  registrationId: "reg_gpu",
  serverId: "srv_gpu",
  label: "GPU Box",
  source: { id: "manual", key: "k1" },
  metadata: {},
  enabled: true,
  status: "online" as const,
  targetDescription: "ssh ml@gpu-box",
  lastOnlineAt: null,
  nextRetryAt: null,
  error: null,
};

function makePool(peerClient: RenDaemonClient, peerOnline: () => boolean) {
  return fakeHostPool({
    primaryHost: () => ({ serverId: "srv_mac", label: "Mac Studio" }),
    hosts: () => [{ ...GPU_HOST, status: peerOnline() ? "online" : "offline" }],
    connectedChannels: () => (peerOnline() ? [fakePeer("srv_gpu", peerClient)] : []),
  });
}

function makeTogglePool(peerClient: RenDaemonClient, initialOnline = true) {
  const [peerOnline, setPeerOnline] = createSignal(initialOnline);
  const hostPool = fakeHostPool({
    primaryHost: () => ({ serverId: "srv_mac", label: "Mac Studio" }),
    hosts: () => [{ ...GPU_HOST, status: peerOnline() ? "online" : "offline" }],
    connectedChannels: () => (peerOnline() ? [fakePeer("srv_gpu", peerClient)] : []),
  });
  return { hostPool, setPeerOnline };
}

describe("SettingsDialog", () => {
  it("dismisses immediately on a cold open and restores focus after reopening Settings", async ({
    onTestFinished,
  }) => {
    const { settings } = await open(false, undefined, { closed: true });
    const opener = document.createElement("button");
    opener.style.position = "fixed";
    host.before(opener);
    onTestFinished(() => opener.remove());
    opener.focus();
    opener.onclick = () => settings.openSettings(null, opener);
    settings.openSettings(null, opener, undefined, true);
    flush();
    expect(dialog()).not.toBeNull();
    key("Escape");
    await vi.advanceTimersByTimeAsync(1000);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);

    for (const keyboard of [false, true]) {
      if (keyboard) settings.openSettings(null, opener, undefined, true);
      else opener.click();
      await settle();
      expect(row("general")).toBeTruthy();
      expect(dialog().contains(document.activeElement)).toBe(true);
      if (keyboard) key("Escape");
      else button("Close settings").click();
      await vi.advanceTimersByTimeAsync(1000);
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(opener);
    }
  });

  it("snaps the previous and current rail buttons through the first frame", async () => {
    await open(false, "general");
    const snapped = () => all("[data-selection-snap]");
    expect(snapped()).toEqual([]);
    row("general").focus();
    key("ArrowDown");
    expect(snapped()).toEqual([row("general"), row("instructions")]);
    vi.advanceTimersToNextFrame();
    expect(snapped()).toEqual([row("general"), row("instructions")]);
    vi.advanceTimersToNextFrame();
    expect(snapped()).toEqual([]);
    row("shortcuts").click();
    flush();
    expect(snapped()).toEqual([row("instructions"), row("shortcuts")]);
    await settle();
    row("about").click();
    flush();
    expect(snapped()).toEqual([row("shortcuts"), row("about")]);
  });

  it("navigates sidebar sections with arrow keys, Home, and End on one Tab stop", async () => {
    const { settings } = await open(false);
    row("general").focus();
    const visited: string[] = [];
    for (const name of [
      "ArrowDown",
      "ArrowDown",
      "ArrowUp",
      "End",
      "ArrowDown",
      "ArrowUp",
      "Home",
    ]) {
      key(name);
      await Promise.resolve();
      visited.push(settings.tab());
      expect(document.activeElement).toBe(row(settings.tab() as SettingsTab));
    }
    expect(visited).toEqual([
      "instructions",
      "hosts",
      "instructions",
      "schedules",
      "general",
      "schedules",
      "general",
    ]);
    expect(all("[data-settings-tab]").filter((el) => el.tabIndex === 0)).toEqual([row("general")]);
    expect(errors).toEqual([]);
  });

  it("guards dirty edits before leaving by sidebar click, arrow key, Escape, or Close", async () => {
    const { settings } = await open(false, "general");
    await openDictation();
    await editDictation();
    for (const run of [
      () => row("projects").click(),
      () => {
        row("general").focus();
        key("ArrowDown");
      },
      () => key("Escape"),
      () => button("Close settings").click(),
    ]) {
      await step(run);
      expect([settings.open(), settings.tab(), title()]).toEqual([
        true,
        "general",
        "Voice dictation",
      ]);
      expect(dialog().textContent).toContain("Discard unsaved changes?");
      await step(() => button("Keep editing").click());
    }
    await step(() => row("profiles").click());
    await step(() => button("Discard").click());
    expect([settings.open(), title()]).toEqual([true, "Profiles"]);
    await step(() => row("general").click());
    await openDictation();
    await editDictation();
    await step(() => button("Close settings").click());
    await step(() => button("Discard").click());
    expect(settings.open()).toBe(false);
    expect(errors).toEqual([]);
  });

  it("visibly locks Close, the sidebar, and Escape while a save is in flight", async () => {
    let finish!: () => void;
    const dictationConfig = dictationStore as {
      save?: () => Promise<void>;
      setDictationEnabled?: () => Promise<void>;
    };
    const system = systemStore as { setDictationEnabled?: () => Promise<void> };
    const hold = () => new Promise<void>((resolve) => (finish = resolve));
    dictationConfig.save = hold;
    system.setDictationEnabled = hold;
    const { settings } = await open(false, "general");
    await openDictation();
    await editDictation();
    await step(() => button("Save").click());
    expect([
      isDisabled(button("Close settings")),
      (row("projects") as HTMLButtonElement).disabled,
    ]).toEqual([true, true]);
    await step(() => key("Escape"));
    expect([settings.open(), title()]).toEqual([true, "Voice dictation"]);
    await step(() => finish());
    await step(() => finish());
    expect([
      isDisabled(button("Close settings")),
      (row("projects") as HTMLButtonElement).disabled,
    ]).toEqual([false, false]);
    delete dictationConfig.save;
    delete system.setDictationEnabled;
    expect(errors).toEqual([]);
  });

  it("drills in and back inside the stage while keeping the sidebar mounted, and opens footer utility views", async () => {
    const { settings } = await open(false);
    const anchored = row("general");
    await step(() => dialog().querySelector<HTMLElement>("[data-dictation]")!.click());
    expect([crumbs(), title()]).toEqual([["General"], "Voice dictation"]);
    await step(() => back().click());
    expect([crumbs(), title()]).toEqual([[], "General"]);
    expect(row("general")).toBe(anchored);
    await step(() => dialog().querySelector<HTMLElement>("[data-dictation]")!.click());
    await step(() => key("Escape"));
    expect([settings.open(), title()]).toEqual([true, "General"]);

    await step(() => row("shortcuts").click());
    expect([crumbs(), title(), settings.tab()]).toEqual([[], "Keyboard shortcuts", "shortcuts"]);
    expect(all("[data-settings-tab]").filter((el) => el.tabIndex === 0)).toEqual([row("general")]);

    await step(() => row("about").click());
    expect([crumbs(), title(), settings.tab()]).toEqual([[], "About ren", "about"]);
    expect(dialog().textContent).toContain(
      "ren server is based on Paseo, © Paseo contributors, Apache License 2.0",
    );

    await step(() => key("Escape"));
    expect(settings.open()).toBe(false);
  });

  it("opens each entry page once, then shows that section's list", async () => {
    const { settings } = await open(false, { tab: "hosts", page: "remote-access" });
    expect([crumbs(), title(), settings.entryPage()]).toEqual([["Hosts"], "Remote access", null]);
    await step(() => row("profiles").click());
    await step(() => row("hosts").click());
    expect([crumbs(), title()]).toEqual([[], "Hosts"]);

    await step(() => settings.openSettings("shortcuts"));
    expect([title(), settings.entryPage()]).toEqual(["Keyboard shortcuts", null]);

    await step(() => settings.openSettings({ tab: "harnesses", page: { harnessId: "claude" } }));
    expect([title(), settings.entryPage()]).toEqual(["Claude", null]);
    await step(() => back().click());
    expect(title()).toBe("Harnesses");
    await step(() => settings.openSettings({ tab: "harnesses", page: { harnessId: "claude" } }));
    expect(title()).toBe("Claude");

    await step(() => settings.openSettings({ tab: "profiles", page: "new-profile" }));
    expect([crumbs(), title(), settings.entryPage()]).toEqual([["Profiles"], "New profile", null]);
    await step(() => back().click());
    expect(title()).toBe("Profiles");
    await step(() => settings.openSettings({ tab: "profiles", page: "new-profile" }));
    expect([title(), settings.entryPage()]).toEqual(["New profile", null]);
    await step(() => settings.openSettings({ tab: "general", page: "dictation" }));
    await step(() => back().click());
    expect(title()).toBe("General");
    await step(() => settings.openSettings({ tab: "general", page: "dictation" }));
    expect([title(), settings.entryPage()]).toEqual(["Voice dictation", null]);
    expect(errors).toEqual([]);
  });

  it("leaves a host's page after that host kept changing status while it was open", async () => {
    const peer = (status: string) =>
      ({
        registrationId: "reg_gpu",
        serverId: "srv_gpu",
        label: "GPU Box",
        source: { id: "manual", key: "k1" },
        metadata: {},
        enabled: status !== "disabled",
        status,
        targetDescription: "ssh ml@gpu-box",
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
      }) as unknown as HostSummary;
    const [hosts, setHosts] = createSignal([peer("online")]);
    const { settings } = await open(false, "hosts", {
      daemon: {
        hostPool: fakeHostPool({
          primaryHost: () => ({ serverId: "srv_mac", label: "Mac Studio" }),
          hosts,
        }),
      },
    });
    const openHost = () =>
      step(() =>
        dialog()
          .querySelector<HTMLElement>('[data-host-row="reg_gpu"] button:not([role=switch])')!
          .click(),
      );
    await openHost();
    await step(() => setHosts([peer("disabled")]));
    await step(() => back().click());
    await openHost();
    for (const status of ["disabled", "connecting", "offline", "online"])
      await step(() => setHosts([peer(status)]));
    await step(() => key("Escape"));
    expect([settings.open(), title(), errors]).toEqual([true, "Hosts", []]);
  });

  it("finishes a breadcrumb jump out of a dirty schedule only once its edits are discarded", async () => {
    const schedules = client.schedules as unknown as { scheduleList: () => Promise<object> };
    const listNone = schedules.scheduleList;
    schedules.scheduleList = async () => ({
      requestId: "",
      schedules: [STORED_SCHEDULE],
      error: null,
    });
    const { settings } = await open(false, "schedules");
    const openDirty = async () => {
      await step(() => dialog().querySelector<HTMLElement>("[data-schedule-id]")!.click());
      await step(() => button("Edit schedule").click());
      const field = dialog().querySelector<HTMLInputElement>("#schedule-name")!;
      field.value = "Weekly";
      await step(() => field.dispatchEvent(new InputEvent("input", { bubbles: true })));
    };
    const rootCrumb = () =>
      all('nav[aria-label="Breadcrumb"] button').find((el) => el.textContent === "Schedules");
    const asks = () => dialog().textContent.includes("Discard unsaved changes?");

    await openDirty();
    await step(() => rootCrumb()!.click());
    expect([title(), asks()]).toEqual(["Edit", true]);
    await step(() => button("Keep editing").click());
    expect([title(), asks()]).toEqual(["Edit", false]);
    await step(() => back().click());
    await step(() => button("Discard").click());
    expect(title()).toBe("Nightly");

    await step(() => back().click());
    await openDirty();
    await step(() => rootCrumb()!.click());
    await step(() => button("Discard").click());
    expect([crumbs(), title()]).toEqual([[], "Schedules"]);

    await openDirty();
    await step(() => key("Escape"));
    expect(asks()).toBe(true);
    await step(() => key("Escape"));
    expect([title(), asks()]).toEqual(["Edit", false]);
    await step(() => row("general").click());
    expect([settings.tab(), asks()]).toEqual(["schedules", true]);
    await step(() => button("Discard").click());
    expect([settings.open(), settings.tab()]).toEqual([true, "general"]);
    schedules.scheduleList = listNone;
    expect(errors).toEqual([]);
  });

  it("puts every Settings row in a group card", async () => {
    const schedules = client.schedules as unknown as { scheduleList: () => Promise<object> };
    const listNone = schedules.scheduleList;
    schedules.scheduleList = async () => ({
      requestId: "",
      schedules: [STORED_SCHEDULE],
      error: null,
    });
    const { settings } = await open(false, "general", {
      daemon: {
        hostPool: fakeHostPool({
          primaryHost: () => ({ serverId: "srv_mac", label: "Mac Studio" }),
          hosts: () => [],
        }),
      },
    });
    const bare = () =>
      all(`.${list.row}`).filter(
        (el) => !el.parentElement!.classList.contains(list.groupCard ?? ""),
      );
    const pages: [SettingsPage, string?][] = [
      ["general"],
      ["shortcuts"],
      ["about"],
      ["hosts"],
      ["harnesses"],
      ["harnesses", '[data-harness="claude"]'],
      ["profiles"],
      ["schedules"],
      ["projects"],
    ];
    for (const [tab, target] of pages) {
      await step(() => settings.openSettings(tab));
      if (target) await step(() => dialog().querySelector<HTMLElement>(target)!.click());
      expect([tab, target, all(`.${list.row}`).length > 0, bare()]).toEqual([
        tab,
        target,
        true,
        [],
      ]);
      if (target) await step(() => back().click());
    }
    schedules.scheduleList = listNone;
    expect(errors).toEqual([]);
  });

  it("keeps focus on profile reorder and restores focus after leaving Edit mode", async () => {
    await open(false, "profiles");
    const toggle = button("Edit");
    toggle.focus();
    await step(() => toggle.click());
    await step(() => button("Move Reviewer down").click());
    expect(all("[data-profile-row]").map((el) => el.dataset.profileRow)).toEqual([
      "Builder",
      "Reviewer",
    ]);
    expect(document.activeElement).toBe(button("Move Reviewer up"));

    await step(() => button("New profile").click());
    await step(() => key("Escape"));
    expect(document.activeElement).toBe(button("New profile"));

    await step(() => button("Edit").click());
    await step(() => dialog().querySelector<HTMLElement>('[data-profile-row="Builder"]')!.click());
    await step(() => back().click());
    expect(document.activeElement).toBe(dialog().querySelector('[data-profile-row="Builder"]'));
  });

  it("jumps from Harnesses to Profiles to Instructions through their cross-links on desktop and phone and shows no update badge in Settings", async () => {
    for (const mobile of [false, true]) {
      const { settings } = await open(mobile, "harnesses");
      expect(dialog().querySelector('[aria-label="Update available"]')).toBeNull();
      await step(() => button("Create a profile").click());
      expect([settings.tab(), title()]).toEqual(["profiles", "Profiles"]);
      expect(all("[data-profile-row]")).toHaveLength(2);
      await step(() => button("Use instructions").click());
      expect([settings.tab(), title()]).toEqual(["instructions", "Instructions"]);
      dispose?.();
      dispose = null;
    }
    expect(errors).toEqual([]);
  });

  it("keeps focus on the parent breadcrumb across localized breakpoint changes", async () => {
    await setLocale("ja");
    try {
      const { setMobile } = await open(false, { tab: "profiles", page: "new-profile" });
      expect(back().closest("nav")?.getAttribute("aria-label")).not.toBe("Breadcrumb");
      back().focus();
      await step(() => setMobile(true));
      expect(document.activeElement).toBe(back());
    } finally {
      await setLocale("en");
    }
  });

  it("steps back one level on a phone, preserves drafts across breakpoints, and returns to index on Discard", async () => {
    const reveal = vi.fn();
    Element.prototype.scrollIntoView = reveal;
    const { settings, setMobile } = await open(true, { tab: "profiles", page: "new-profile" });
    const name = () => dialog().querySelector<HTMLInputElement>("form input")!;
    const field = name();
    field.value = "Night shift";
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    back().focus();

    await step(() => setMobile(false));
    expect(name()).toBe(field);
    expect(name().value).toBe("Night shift");
    expect(document.activeElement).toBe(back());

    await step(() => setMobile(true));
    expect(name()).toBe(field);
    expect(document.activeElement).toBe(back());

    await step(() => back().click());
    await step(() => button("Discard").click());
    expect([settings.open(), settings.tab()]).toEqual([true, "profiles"]);
    await step(() => back().click());
    expect([settings.open(), settings.tab()]).toEqual([true, "index"]);
    expect(document.activeElement).toBe(row("profiles"));
    expect(reveal).toHaveBeenCalledWith({ block: "nearest" });

    settings.setTab("general");
    await settle();
    await openDictation();
    await editDictation();
    await step(() => key("Escape"));
    expect([settings.tab(), title()]).toEqual(["general", "Voice dictation"]);
    await step(() => button("Discard").click());
    expect([settings.open(), settings.tab(), title()]).toEqual([true, "general", "General"]);
    await step(() => back().click());
    expect([settings.open(), settings.tab()]).toEqual([true, "index"]);
    expect(errors).toEqual([]);
  });

  it.each([false, true])("guards a new profile from project edits (mobile %s)", async (mobile) => {
    setProfiles([]);
    const { settings } = await open(mobile, "projects");
    await step(() => dialog().querySelector<HTMLElement>('[data-project-row="p1"]')!.click());
    const field = dialog().querySelector<HTMLInputElement>("#project-name-p1")!;
    field.value = "Edited";
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    await step(() => button("New profile").click());
    await step(() => button("Keep editing").click());
    expect(settings.tab()).toBe("projects");
    expect(field.value).toBe("Edited");
    await step(() => button("New profile").click());
    await step(() => button("Discard").click());
    expect([settings.tab(), title(), settings.entryPage()]).toEqual([
      "profiles",
      "New profile",
      null,
    ]);
  });

  it("keeps the remote project editor and guards unsaved edits when the peer drops", async () => {
    const plugin = fakePluginClient();
    const peerClient = {
      admin: plugin.client,
      projects: {
        projects: () => [
          {
            projectId: "rp1",
            projectDisplayName: "remote-app",
            projectRootPath: "/srv/remote-app",
            projectKind: "git",
          },
        ],
        locations: () => [],
        threads: () => [],
        ensureLoaded: () => {},
        forceRefresh: () => {},
      },
      schedules: client.schedules,
      harnesses: { subscribe: () => () => {} },
    } as unknown as RenDaemonClient;

    const { hostPool, setPeerOnline } = makeTogglePool(peerClient);
    const { settings } = await open(false, "projects", {
      daemon: {
        hostPool,
      },
    });
    expect(dialog().querySelector("[data-host-scope]")).not.toBeNull();
    expect(all("[data-settings-tab]").map((el) => el.dataset.settingsTab)).toEqual([
      "general",
      "instructions",
      "hosts",
      "harnesses",
      "profiles",
      "projects",
      "skills",
      "schedules",
    ]);

    await step(() => settings.hostScope()!.onChange("srv_gpu"));
    expect(settings.selectedHostId()).toBe("srv_gpu");
    expect(all("[data-settings-tab]").length).toBe(8);
    expect(dialog().querySelector('[data-project-row="rp1"]')).not.toBeNull();

    expect(dialog().querySelector("#default-project")).toBeNull();
    await step(() =>
      plugin.push({ rev: 3, defaultProjectId: "rp1", projectLocationDefaults: { rp1: "main" } }),
    );
    expect(dialog().querySelector("#default-project")).not.toBeNull();
    const project = dialog().querySelector('[data-project-row="rp1"]')!;
    expect(project.querySelector('[role="img"]')).toBeNull();
    expect(dialog().querySelector("#default-project")?.textContent).toContain("None");
    expect(project.textContent).toContain("Main checkout");

    await step(() => row("instructions").click());
    expect(dialog().querySelector("[data-switch-primary]")).toBeNull();

    const pickerBtn = dialog().querySelector<HTMLElement>("[data-host-scope] button")!;
    expect(pickerBtn.querySelector('[data-tooltip="Online"]')).toBeNull();
    pickerBtn.focus();
    await step(() => key("ArrowDown"));
    expect(settings.tab()).toBe("instructions");

    await step(() => settings.hostScope()!.onChange("srv_gpu"));
    await step(() => row("projects").click());
    await step(() => dialog().querySelector<HTMLElement>('[data-project-row="rp1"]')!.click());
    const field = dialog().querySelector<HTMLInputElement>("#project-name-rp1")!;
    field.value = "Remote edit";
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    expect(isDisabled(button("Save"))).toBe(false);
    await step(() => setPeerOnline(false));
    expect(settings.selectedHostId()).toBe("srv_gpu");
    expect(dialog().querySelector("#project-name-rp1")).toBe(field);
    expect(field.value).toBe("Remote edit");
    expect(isDisabled(button("Save"))).toBe(true);
    expect(settings.hostScope()!.offlineNotice).toBeTruthy();
    expect(dialog().querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain(
      "Main checkout",
    );
    await step(() => setPeerOnline(true));
    await step(() => plugin.push({ rev: 3, projectLocationDefaults: { rp1: "main" } }));
    expect(field.value).toBe("Remote edit");
    expect(isDisabled(button("Save"))).toBe(false);
    await step(() => setPeerOnline(false));
    await step(() => settings.openSettings("hosts"));
    expect(settings.tab()).toBe("projects");
    await step(() => button("Keep editing").click());
    expect(settings.tab()).toBe("projects");
    await step(() => settings.hostScope()!.onChange(PRIMARY_HOST_VALUE));
    expect(settings.selectedHostId()).toBe("srv_gpu");
    await step(() => button("Discard").click());
    expect(settings.selectedHostId()).toBeNull();
    expect(dialog().querySelector('[data-project-row="p1"]')).not.toBeNull();
  });

  it("shows live host status in the picker and opens Hosts via settings controller", async () => {
    const [peer, setPeer] = createSignal<HostSummary>({ ...GPU_HOST, status: "offline" });
    const hostPool = fakeHostPool({ hosts: () => [peer()] });
    const { settings } = await open(false, "projects", { daemon: { hostPool } });
    expect(dialog().querySelector("[data-host-tag]")).toBeNull();
    await step(() => settings.hostScope()!.onChange("srv_gpu"));
    const trigger = dialog().querySelector("[data-host-scope] [role=combobox]")!;
    expect(trigger.querySelectorAll("svg").length).toBeGreaterThan(1);
    expect(trigger.querySelector('[translate="no"]')?.textContent).toBe("GPU Box");
    expect(dialog().querySelector("[data-host-tag]")).toBeNull();
    expect(trigger.textContent).toContain("Offline");
    await step(() =>
      setPeer({
        ...GPU_HOST,
        status: "offline",
        nextRetryAt: new Date(Date.now() + 60000).toISOString(),
      }),
    );
    expect(trigger.textContent).toContain("Retrying");
    for (const [status, label] of [
      ["connecting", "Connecting"],
      ["error", "Error"],
      ["disabled", "Disabled"],
    ] as const) {
      await step(() => setPeer({ ...GPU_HOST, status, enabled: status !== "disabled" }));
      expect(trigger.textContent).toContain(label);
    }
    await step(() => settings.openSettings("hosts"));
    expect(settings.tab()).toBe("hosts");
    expect(dialog().querySelector("[data-host-tag]")).toBeNull();
  });

  it("keeps App-scoped subpages uninterrupted when switching Configuring host", async () => {
    const peerClient = {
      projects: client.projects,
      schedules: client.schedules,
      harnesses: { subscribe: () => () => {} },
    } as unknown as RenDaemonClient;
    const { settings } = await open(
      false,
      { tab: "general", page: "dictation" },
      {
        daemon: {
          hostPool: makePool(peerClient, () => true),
        },
      },
    );
    expect(title()).toBe("Voice dictation");
    await step(() => settings.hostScope()!.onChange("srv_gpu"));
    expect([settings.selectedHostId(), settings.tab(), title()]).toEqual([
      "srv_gpu",
      "general",
      "Voice dictation",
    ]);
    expect(errors).toEqual([]);
  });

  it("keeps phone Settings breadcrumb clean and shows HostTag in header meta only for remote host tabs", async () => {
    const peerClient = {
      projects: client.projects,
      schedules: client.schedules,
      harnesses: { subscribe: () => () => {} },
    } as unknown as RenDaemonClient;
    const { settings } = await open(true, "projects", {
      daemon: {
        hostPool: makePool(peerClient, () => true),
      },
    });
    expect(crumbs()).toEqual(["Settings"]);
    expect(dialog().querySelector("[data-host-tag]")).toBeNull();

    await step(() => settings.hostScope()!.onChange("srv_gpu"));
    expect(crumbs()).toEqual(["Settings"]);
    expect(dialog().querySelector("[data-host-tag]")?.textContent).toBe("GPU Box");

    await step(() => back().click());
    expect(settings.tab()).toBe("index");

    await step(() => row("general").click());
    expect(crumbs()).toEqual(["Settings"]);
    expect(dialog().querySelector("[data-host-tag]")).toBeNull();
  });

  it("keeps desktop right-pane HostTag hidden even when the remote host is degraded", async () => {
    const peerClient = {
      projects: client.projects,
      schedules: client.schedules,
      harnesses: { subscribe: () => () => {} },
    } as unknown as RenDaemonClient;
    const { hostPool, setPeerOnline } = makeTogglePool(peerClient, true);
    const { settings } = await open(false, "projects", {
      daemon: { hostPool },
    });
    await step(() => settings.hostScope()!.onChange("srv_gpu"));
    expect(dialog().querySelector("[data-host-tag]")).toBeNull();

    await step(() => setPeerOnline(false));
    expect(dialog().querySelector("[data-host-tag]")).toBeNull();
  });

  it("keeps primary host content mounted when the first peer host joins", async () => {
    const [multiHost, setMultiHost] = createSignal(false);
    const peerClient = {
      projects: client.projects,
      schedules: client.schedules,
      harnesses: { subscribe: () => () => {} },
    } as unknown as RenDaemonClient;
    const basePool = makePool(peerClient, () => true);
    await open(false, "projects", {
      daemon: {
        hostPool: { ...basePool, hosts: () => (multiHost() ? basePool.hosts() : []) },
      },
    });
    const initialRow = dialog().querySelector('[data-project-row="p1"]');
    expect(initialRow).not.toBeNull();
    expect(dialog().querySelector("[data-host-scope]")).toBeNull();
    await step(() => setMultiHost(true));
    expect(dialog().querySelector("[data-host-scope]")).not.toBeNull();
    expect(dialog().querySelector('[data-project-row="p1"]')).toBe(initialRow);
  });

  it("loads local host General preferences and models even while another host is scoped", async () => {
    const primary = { ...client };
    const routed = { ...client };
    const peer = {
      ...client,
      harnesses: { subscribe: () => () => {} },
    } as unknown as RenDaemonClient;
    const stores = new Map<RenDaemonClient, object>();
    systemStoreFor = (owner) => {
      if (stores.has(owner)) return stores.get(owner)!;
      const [loaded, setLoaded] = createSignal(false);
      const store = fakeStore({
        loaded,
        open: () => {
          setLoaded(true);
          return () => {};
        },
        autoPick: async () => null,
        titles: () => ({
          enabled: true,
          primary: { provider: "claude", model: "opus" },
          fallback: null,
          rest: [],
          instructions: "",
        }),
      });
      stores.set(owner, store);
      return store;
    };
    const primaryCatalog = [
      { harnessId: "claude", label: "Claude", models: [{ id: "opus", label: "Opus 5.5" }] },
    ] as unknown as HarnessCatalogEntry[];
    await open(false, "general", {
      selectedHostId: "srv_gpu",
      primaryCatalog,
      daemon: {
        getClient: () => routed,
        getClientForHost: (id: string | null) => (id === "srv_gpu" ? peer : primary),
        hostPool: makePool(peer, () => true),
      },
    });
    expect(title()).toBe("General");
    expect(dialog().querySelector('[aria-busy="true"]')).toBeNull();
    expect(dialog().querySelector("[data-titles]")?.textContent).toContain("Opus 5.5");
    expect(errors).toEqual([]);
  });

  it("keeps Host rail rows mounted and preserves focus when a peer host status changes", async () => {
    const peerClient = {
      projects: client.projects,
      schedules: client.schedules,
      harnesses: { subscribe: () => () => {} },
    } as unknown as RenDaemonClient;
    const { hostPool, setPeerOnline } = makeTogglePool(peerClient);
    await open(false, "projects", {
      daemon: {
        hostPool,
      },
    });
    const projectsRow = row("projects");
    projectsRow.focus();
    expect(document.activeElement).toBe(projectsRow);
    await step(() => setPeerOnline(false));
    expect(row("projects")).toBe(projectsRow);
    expect(document.activeElement).toBe(projectsRow);
    expect(errors).toEqual([]);
  });

  it("shows only actionable npm versions on the primary host even after sidebar dismissal", async () => {
    const current = { bundleId: "test", builtAt: "", minNativeApi: 1, appVersion: "0.2.0" };
    let release: ReleaseCheck = { latestVersion: current.appVersion, checkedAt: 1 };
    const appUpdates = createAppUpdatesStore({
      current,
      shell: null,
      autoCheck: false,
      fetchManifest: async () => current,
      fetchRelease: async () => release,
      hostFetcher: async () => Response.json({ canSelfUpdate: false, work: null, pending: null }),
    });
    await open(false, "hosts", { appUpdates });
    const command = () => dialog().querySelector("[data-self-host] code");
    await appUpdates.checkNow();
    expect(command()).toBeNull();
    release = { ...release, latestVersion: "0.3.0" };
    await appUpdates.checkNow();
    appUpdates.dismiss();
    expect(command()?.textContent).toBe("ren update");
    release = { ...release, disabled: true };
    await appUpdates.checkNow();
    expect(command()).toBeNull();
  });

  it("opens Hosts from About without leaving Settings for a remote host update", async () => {
    const current = { bundleId: "test", builtAt: "", minNativeApi: 1, appVersion: "0.2.0" };
    const appUpdates = createAppUpdatesStore({
      current,
      shell: null,
      hostname: "studio.example",
      autoCheck: false,
      fetchManifest: async () => current,
      fetchRelease: async () => ({ latestVersion: "0.3.0", checkedAt: 1 }),
    });
    const onShowUpdateInSidebar = vi.fn();
    const { settings } = await open(false, "about", { appUpdates, onShowUpdateInSidebar });
    await step(() => button("Check for updates").click());
    expect(appUpdates.notice()).toBeNull();
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();
    const hosts = row("hosts");
    hosts.focus();
    expect(document.activeElement).toBe(hosts);
    const badge = hosts.querySelector('[role="img"]')!;
    expect(hosts.dataset.tooltip).toBe(badge.getAttribute("aria-label"));
    expect(badge.hasAttribute("data-tooltip")).toBe(false);
    await step(() => button("Open Hosts").click());
    expect(settings.tab()).toBe("hosts");
    expect(dialog().querySelector("[data-self-host] code")?.textContent).toBe("ren update");
  });

  it("hands off About update checks to the sidebar and skips handoff if Settings closes mid-check", async () => {
    const manifest = {
      bundleId: "test",
      builtAt: "2026-01-01T00:00:00.000Z",
      minNativeApi: 1,
      appVersion: "0.0.1",
    };
    const pendingRelease = Promise.withResolvers<{
      latestVersion: string | null;
      checkedAt: number;
    }>();
    let releaseAnswer: () => Promise<{
      latestVersion: string | null;
      checkedAt: number;
    }> = async () => ({
      latestVersion: "0.2.0",
      checkedAt: 1,
    });
    const appUpdates = createAppUpdatesStore({
      current: manifest,
      shell: null,
      autoCheck: false,
      fetchManifest: async () => manifest,
      fetchRelease: () => releaseAnswer(),
    });
    const onShowUpdateInSidebar = vi.fn();

    const { settings } = await open(false, "about", {
      appUpdates,
      onShowUpdateInSidebar,
    });
    await step(() => button("Check for updates").click());
    expect(onShowUpdateInSidebar).toHaveBeenCalledOnce();
    expect(appUpdates.notice()).toBe("release-available");

    onShowUpdateInSidebar.mockClear();
    releaseAnswer = () => pendingRelease.promise;
    button("Check for updates").click();
    flush();
    expect(appUpdates.manualChecking()).toBe(true);
    settings.close();
    flush();
    expect(settings.open()).toBe(false);

    pendingRelease.resolve({ latestVersion: "0.3.0", checkedAt: 2 });
    await vi.waitFor(() => expect(appUpdates.manualChecking()).toBe(false));
    expect(appUpdates.latestVersion()).toBe("0.3.0");
    expect(appUpdates.notice()).toBe("release-available");
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();

    onShowUpdateInSidebar.mockClear();
    const pendingSwipe = Promise.withResolvers<{
      latestVersion: string | null;
      checkedAt: number;
    }>();
    releaseAnswer = () => pendingSwipe.promise;
    await step(() => settings.openSettings("about"));
    button("Check for updates").click();
    flush();
    expect(appUpdates.manualChecking()).toBe(true);
    dialog().dataset.catchable = "true";
    pendingSwipe.resolve({ latestVersion: "0.4.0", checkedAt: 3 });
    await vi.waitFor(() => expect(appUpdates.manualChecking()).toBe(false));
    expect(appUpdates.latestVersion()).toBe("0.4.0");
    expect(appUpdates.notice()).toBe("release-available");
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();

    delete dialog().dataset.catchable;
    releaseAnswer = async () => ({ latestVersion: "0.4.0", checkedAt: 4 });
    await step(() => button("Check for updates").click());
    expect(onShowUpdateInSidebar).toHaveBeenCalledOnce();
    expect(errors).toEqual([]);
  });

  it("navigates from the first SettingsRail tab even when the shortcuts utility view is active and ignores IME keyCode 229", async () => {
    const { settings } = await open(false, "shortcuts");
    expect(settings.tab()).toBe("shortcuts");
    const generalRow = row("general");
    expect(generalRow.tabIndex).toBe(0);
    generalRow.focus();
    const imeDown = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeDown, "keyCode", { value: 229 });
    generalRow.dispatchEvent(imeDown);
    expect(imeDown.defaultPrevented).toBe(false);
    expect(settings.tab()).toBe("shortcuts");
    key("ArrowDown");
    await Promise.resolve();
    expect(settings.tab()).toBe("instructions");
    expect(document.activeElement).toBe(row("instructions"));
  });

  it("renders About ren with inline What's new on desktop and mobile, tooltip on rail version, and direct Escape handling", async () => {
    const onWhatsNewViewed = vi.fn();
    const { settings } = await open(false, "about", { onWhatsNewViewed });
    const railRow = row("about");
    expect(railRow.dataset.tooltip).toBe("About ren");
    expect([crumbs(), title(), settings.open()]).toEqual([[], "About ren", true]);
    expect(dialog().querySelector("[data-whats-new]")).toBeNull();
    await vi.waitFor(() =>
      expect(dialog().querySelector(`[role="region"][aria-label="What's new"]`)).not.toBeNull(),
    );
    expect(onWhatsNewViewed).toHaveBeenCalledOnce();
    expect(button("Done")).toBeUndefined();

    await step(() => key("Escape"));
    expect(settings.open()).toBe(false);

    dispose?.();
    dispose = null;

    const mobile = await open(true, "about", { onWhatsNewViewed });
    expect([crumbs(), title(), mobile.settings.open()]).toEqual([["Settings"], "About ren", true]);
    expect(dialog().querySelector("[data-whats-new]")).toBeNull();
    await vi.waitFor(() =>
      expect(dialog().querySelector(`[role="region"][aria-label="What's new"]`)).not.toBeNull(),
    );
    expect(onWhatsNewViewed).toHaveBeenCalledTimes(2);

    await step(() => key("Escape"));
    expect([mobile.settings.open(), mobile.settings.tab()]).toEqual([true, "index"]);

    await step(() => key("Escape"));
    expect(mobile.settings.open()).toBe(false);
    expect(errors).toEqual([]);
  });

  it("reports hasOwnOfflinePane when a host-scoped Settings tab renders OfflinePane and uses Settings offline copy", async () => {
    const { hostPool, setPeerOnline } = makeTogglePool(client, false);
    const { settings } = await open(false, "harnesses", {
      daemon: { hostPool },
      selectedHostId: "srv_gpu",
    });
    expect(dialog().textContent).toContain("Not connected");
    expect(dialog().textContent).toContain("These settings load once the host reconnects.");
    expect(dialog().textContent).not.toContain("Messages will resume automatically");
    expect(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.()).toBe(true);

    await step(() => settings.setTab("general"));
    expect(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.()).toBe(false);

    await step(() => settings.setTab("harnesses"));
    expect(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.()).toBe(true);

    await step(() => setPeerOnline(true));
    expect(modalLayers().at(-1)?.offline?.hasOwnOfflinePane?.()).toBe(false);
    expect(errors).toEqual([]);
  });

  it("defers harnesses store opening until Harnesses is visited, reuses it across tab switches, and warms system store with config scope", async () => {
    const { settings } = await open(false, "general");
    expect(openSystem).toHaveBeenCalledWith({ scope: "config" });
    expect(openHarnesses).not.toHaveBeenCalled();

    await step(() => row("profiles").click());
    expect(openHarnesses).not.toHaveBeenCalled();

    await step(() => row("harnesses").click());
    expect(openHarnesses).toHaveBeenCalledTimes(1);
    expect(closeHarnesses).not.toHaveBeenCalled();

    await step(() => row("projects").click());
    await step(() => row("harnesses").click());
    expect(openHarnesses).toHaveBeenCalledTimes(1);
    expect(closeHarnesses).not.toHaveBeenCalled();

    await step(() => settings.close());
    expect(closeHarnesses).toHaveBeenCalledTimes(1);

    await step(() => settings.openSettings("general"));
    expect(openHarnesses).toHaveBeenCalledTimes(1);
    expect(errors).toEqual([]);
  });

  it("does not reopen a released host's harnesses store on General after switching hosts and preserves details on Harnesses return", async () => {
    const peerClient = {
      ...client,
      harnesses: { subscribe: () => () => {} },
    } as unknown as RenDaemonClient;
    const { settings } = await open(false, "harnesses", {
      daemon: {
        hostPool: makePool(peerClient, () => true),
      },
    });
    expect(openHarnesses).toHaveBeenCalledTimes(1);
    expect(openHarnesses).toHaveBeenLastCalledWith(undefined);

    await step(() => row("general").click());
    expect(closeHarnesses).not.toHaveBeenCalled();

    await step(() => settings.hostScope()!.onChange("srv_gpu"));
    expect(closeHarnesses).toHaveBeenCalledTimes(1);
    expect(openHarnesses).toHaveBeenCalledTimes(1);

    await step(() => settings.hostScope()!.onChange(PRIMARY_HOST_VALUE));
    expect(openHarnesses).toHaveBeenCalledTimes(1);

    await step(() => row("harnesses").click());
    expect(openHarnesses).toHaveBeenCalledTimes(2);
    expect(openHarnesses).toHaveBeenLastCalledWith({ preserveDetails: true });

    await step(() => settings.close());
    await step(() => settings.openSettings("harnesses"));
    expect(openHarnesses).toHaveBeenCalledTimes(3);
    expect(openHarnesses).toHaveBeenLastCalledWith(undefined);
    expect(errors).toEqual([]);
  });

  it("fires zero unexpected RPCs across general, shortcuts, about, instructions, and projects when boot stores are already live", async () => {
    const configPayload: DaemonConfig = MutableDaemonConfigSchema.parse({
      mcp: { enabled: true },
      appendSystemPrompt: "Be brief.",
      features: { dictation: { enabled: true, stt: { provider: "local", model: "a" } } },
      ren: {
        threadTitles: { enabled: true },
        visuals: { enabled: true },
        mainCheckoutAutoUpdate: { enabled: true },
        promptPredictions: { enabled: true, model: "claude/haiku" },
      },
      metadataGeneration: { providers: [{ provider: "claude", model: "haiku" }] },
    });

    const configGet = vi.fn(async () => ({ requestId: "req-config", config: configPayload }));
    const configPatch = vi.fn(async () => ({ requestId: "req-patch", config: configPayload }));
    const seededProjects: Project[] = [
      {
        projectId: "p1",
        projectDisplayName: "ren",
        projectRootPath: "/ren",
        projectKind: "git",
      },
    ];
    const projectsList = vi.fn(async () => ({
      requestId: "req-projects",
      projects: seededProjects,
    }));
    const instructionsLoad = vi.fn(async () => emptyInstructions());
    const scheduleList = vi.fn(async () => ({
      requestId: "req-sched",
      schedules: [],
      error: null,
    }));
    const invokePluginRpc = vi.fn(async () => ({
      kind: "model",
      provider: "claude",
      model: "haiku",
    }));
    const listLocalSpeechModels = vi.fn(async () => []);
    const getDaemonStatus = vi.fn(async () => ({
      requestId: "req-status",
      serverId: "srv_1",
      version: "0.7.0",
      pid: 1,
      nodePath: "/usr/bin/node",
      listen: "127.0.0.1:6768",
      uptimeMs: 1000,
      providers: [],
    }));
    const listConnectedClients = vi.fn(async () => ({
      requestId: "req-clients",
      sessions: [],
    }));
    const snapshot = vi.fn(async () => ({
      requestId: "req-snap",
      generatedAt: "2026-12-24T10:00:00.000Z",
      entries: [],
    }));

    type EventSource = Parameters<HostConfigStore["observe"]>[1];
    const eventApi: EventSource = {
      observeEvents: vi.fn<EventSource["observeEvents"]>(() => ({
        subscriptionId: "sub-boot",
        closed: Promise.resolve(),
        ready: Promise.resolve({ requestId: "req-1", subscriptionId: "sub-boot" }),
        subscribe: (obs) => {
          obs.snapshot?.({ requestId: "req-1", subscriptionId: "sub-boot" });
          return () => {};
        },
        release: async () => {},
      })),
    };
    const hostConnection: ProjectsHostConnection = {
      daemon: createStubProjectsDaemon(),
      api: { projects: { list: projectsList } },
    };
    const instructionsPlugin = fakePluginClient();
    const admin = createStubAdminClient({
      invokePluginRpc,
      listLocalSpeechModels,
      getDaemonStatus,
      listConnectedClients,
    });
    const configApi: RenDaemonClient["config"] = {
      get: configGet,
      patch: configPatch,
    };

    let releaseStores = () => {};
    const { budgetClient, projectSnapshot, instructions, realSystemStore } = createRoot(
      (disposeStores) => {
        const projectSnapshot = createProjectsHost({
          hostId: null,
          connection: () => hostConnection,
          locations: () => [],
          threads: () => [],
          upsertLocation: () => {},
          refreshLocations: async () => {},
          refreshThreads: async () => {},
        });
        projectSnapshot.observe(eventApi, () => true);

        const baseClient = createStrictRenDaemonClient({
          admin,
          config: configApi,
          projects: projectSnapshot.projectsHost,
          schedules: createStubSchedulesClient({ scheduleList }),
        });
        const budgetClient = createStrictRenDaemonClient({
          ...baseClient,
          harnesses: {
            ...baseClient.harnesses,
            snapshot,
          },
        });

        const hostConfig = getHostConfigStore(budgetClient);
        const stopConfig = hostConfig.observe(admin, eventApi);
        const instructions = createInstructionsStore({
          api: {
            load: instructionsLoad,
            save: vi.fn(async () => emptyInstructions()),
            applied: vi.fn(async () => null),
          },
          client: () => instructionsPlugin.client,
          hostConfig: () => hostConfig,
        });
        const realSystemStore = createSystemStore(budgetClient);
        releaseStores = () => {
          stopConfig();
          projectSnapshot.release();
          disposeStores();
        };
        return { budgetClient, hostConfig, projectSnapshot, instructions, realSystemStore };
      },
    );

    const primaryCatalog: HarnessCatalogEntry[] = [
      {
        harnessId: "claude",
        label: "Claude Code",
        defaultPermissionId: null,
        permissions: [],
        models: [
          {
            id: "haiku",
            label: "Haiku",
            description: null,
            isDefault: false,
            legacy: false,
            reasoningOptions: [],
            defaultReasoningId: null,
          },
        ],
      },
    ];

    try {
      const hostConfig = getHostConfigStore(budgetClient);
      await vi.advanceTimersByTimeAsync(0);
      instructionsPlugin.push(emptyInstructions());
      await Promise.all([hostConfig.forceRefresh(), projectSnapshot.forceRefresh()]);
      await vi.advanceTimersByTimeAsync(0);

      const remoteEdit: InstructionsFile = {
        harnesses: {
          claude: { text: "Updated on another device.", updatedAt: "2026-12-24T11:00:00.000Z" },
        },
        families: {},
        models: {},
      };
      instructionsPlugin.push(remoteEdit);
      flush();

      expect(hostConfig.isLive()).toBe(true);
      expect(projectSnapshot.isLive()).toBe(true);
      expect(budgetClient.projects.projects().map((p) => p.projectId)).toEqual(["p1"]);
      expect(instructions.isLive()).toBe(true);
      expect(instructions.status()).toBe("ready");

      configGet.mockClear();
      projectsList.mockClear();
      instructionsLoad.mockClear();
      scheduleList.mockClear();
      invokePluginRpc.mockClear();
      listLocalSpeechModels.mockClear();
      getDaemonStatus.mockClear();
      listConnectedClients.mockClear();
      snapshot.mockClear();
      openHarnesses.mockClear();

      systemStoreFor = (owner) => (owner === budgetClient ? realSystemStore : systemStore);

      const { settings } = await open(false, "general", {
        primaryCatalog,
        instructions,
        daemon: {
          getClient: () => budgetClient,
          getClientForHost: () => budgetClient,
          projects: budgetClient.projects.projects,
        },
      });

      await step(() => settings.setTab("shortcuts"));
      await step(() => settings.setTab("about"));
      await step(() => settings.setTab("instructions"));
      expect(dialog().textContent).toContain("Updated on another device.");
      await step(() => settings.setTab("projects"));
      expect(dialog().querySelector('[data-project-row="p1"]')).not.toBeNull();
      await step(() => settings.setTab("general"));

      expect({
        configGet: configGet.mock.calls.length,
        projectsList: projectsList.mock.calls.length,
        instructionsLoad: instructionsLoad.mock.calls.length,
        scheduleList: scheduleList.mock.calls.length,
        invokePluginRpc: invokePluginRpc.mock.calls.length,
        listLocalSpeechModels: listLocalSpeechModels.mock.calls.length,
        getDaemonStatus: getDaemonStatus.mock.calls.length,
        listConnectedClients: listConnectedClients.mock.calls.length,
        snapshot: snapshot.mock.calls.length,
        openHarnesses: openHarnesses.mock.calls.length,
      }).toEqual({
        configGet: 0,
        projectsList: 0,
        instructionsLoad: 0,
        scheduleList: 0,
        invokePluginRpc: 0,
        listLocalSpeechModels: 0,
        getDaemonStatus: 0,
        listConnectedClients: 0,
        snapshot: 0,
        openHarnesses: 0,
      });
      expect(errors).toEqual([]);
    } finally {
      releaseStores();
    }
  });

  it("hides the Schedules Running badge when leaving the tab and revalidates external schedule creates on return", async () => {
    const baseSchedule: StoredSchedule = {
      id: "nightly",
      name: "Nightly",
      prompt: "Report",
      status: "active",
      cadence: { type: "cron", expression: "0 7 * * *" },
      target: { type: "new-agent", config: { provider: "claude", cwd: "/ren" } },
      createdAt: "",
      updatedAt: "v1",
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [],
    };
    const runningSchedule: StoredSchedule = {
      ...baseSchedule,
      id: "active-run",
      name: "Active run",
      runs: [
        {
          id: "r1",
          scheduledFor: "2026-12-15T10:00:00.000Z",
          startedAt: "2026-12-15T10:00:00.000Z",
          endedAt: null,
          status: "running",
          agentId: null,
          output: null,
          error: null,
        },
      ],
    };
    const hostSchedules: StoredSchedule[] = [runningSchedule];
    const scheduleList = vi.fn(async () => ({
      requestId: "req-sched",
      schedules: [...hostSchedules],
      error: null,
    }));
    const schedulesClient = createStrictRenDaemonClient({
      schedules: createStubSchedulesClient({ scheduleList }),
    });

    const { settings } = await open(false, "general", {
      daemon: {
        getClient: () => schedulesClient,
        getClientForHost: () => schedulesClient,
      },
    });
    expect(scheduleList).not.toHaveBeenCalled();

    await step(() => settings.setTab("schedules"));
    expect(scheduleList).toHaveBeenCalledTimes(1);
    expect(row("schedules").querySelector('[role="img"][aria-label="Running"]')).not.toBeNull();

    await step(() => settings.setTab("general"));
    expect(row("schedules").querySelector('[role="img"][aria-label="Running"]')).toBeNull();

    hostSchedules.push({ ...baseSchedule, id: "external", name: "External job" });
    await step(() => settings.setTab("schedules"));
    expect(scheduleList).toHaveBeenCalledTimes(2);
    expect(dialog().textContent).toContain("External job");
    expect(errors).toEqual([]);
  });
});
