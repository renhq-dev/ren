import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import { createRoot, createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../lib/daemon/domain";
import type { DaemonConnState, RenDaemonClient } from "../../lib/daemon/daemon";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import {
  setProjectDefault,
  setProjectLocation,
  setDefaultProject,
  clearProjectDefaults,
} from "../../lib/sidebar/sidebar";
import { observeProjects } from "../../lib/daemon/projects";
import { createHostConfigStore, setPrimaryHostConfigStore } from "../../lib/daemon/hostConfigStore";
import { arePromptPredictionsEnabled } from "../../lib/settings/promptPredictionsStore";
import { createSettingsController } from "../../lib/settings/settingsController";
import ProjectsSettings from "./ProjectsSettings";
import { fakePluginClient } from "../../test/fakePluginClient";
import { fakeDaemon, fakeHostPool, fakePeer } from "../../test/fakeDaemon";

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

const ren = (): Project => ({
  projectId: "p1",
  projectDisplayName: "ren",
  projectRootPath: "/ren",
  projectKind: "git",
});

let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(remote = false) {
  const [projects, setProjects] = createSignal<Project[]>([ren()]);
  const [connState, setConnState] = createSignal<DaemonConnState>("connected");
  const listed = vi.fn();
  const configReads = vi.fn();
  const setDefaultBaseBranch = vi.fn(async (_projectId: string, _branch: string) => {});
  const removeProject = vi.fn(async () => ({ deleted: true, warnings: [] }));
  const projectsHost = {
    removeProject,
    projects,
    locations: () => [],
    threads: () => [],
    ensureLoaded: () => {
      listed();
      setTimeout(() => setProjects([ren()]), 1);
    },
    forceRefresh: () => {
      listed();
      setTimeout(() => setProjects([ren()]), 1);
    },
    setDefaultBaseBranch,
    readProjectConfig: () => {
      configReads();
      return new Promise((resolve) => setTimeout(resolve, 25)).then(() => ({
        ok: true,
        config: { worktree: { setup: "pnpm install" } },
        revision: { mtimeMs: 1, size: 1 },
      }));
    },
  };
  const client = { projects: projectsHost, harnesses: {} } as unknown as RenDaemonClient;
  const plugin = fakePluginClient(async (_, _method, state) => ({ saved: true, state }));
  const channel = fakePeer("gpu", { ...client, admin: plugin.client } as RenDaemonClient);
  const hostPool = fakeHostPool({
    hosts: () => [{ serverId: "gpu", enabled: true, status: "online" }] as never,
    connectedChannels: () => (remote ? [channel] : []),
  });
  const root = document.createElement("div");
  document.body.append(root);
  const [state, setState] = createSignal(DEFAULT_SIDEBAR_STATE);
  const { settings, disposeRoot } = createRoot((disposeRoot) => {
    const daemon = fakeDaemon({ getClient: () => client, connState, projects, hostPool });
    const hostRegistry = fakeHostRegistry(daemon);
    const settings = createSettingsController({
      daemon,
      hostRegistry,
      sidebar: {
        peer: hostRegistry.sidebar.peer,
        state,
        setProjectLocation: (id, mode) => setState(setProjectLocation(state(), id, mode)),
        setDefaultProject: (id) => setState(setDefaultProject(state(), id)),
        clearProjectDefaults: (id) => setState(clearProjectDefaults(state(), id)),
        setProjectDefault: (projectId, value) =>
          setState(setProjectDefault(state(), projectId, value)),
      },
      currentLocation: () => null,
      canOpenThread: () => false,
      openThread: () => {},
      beforeOpen: () => {},
      isMobile: () => false,
    });
    return { settings, disposeRoot };
  });
  if (remote) {
    settings.setSelectedHostId("gpu");
    flush();
  }
  const disposeView = render(
    () => (
      <ProjectsSettings
        client={settings.client()}
        connected={settings.connected()}
        defaults={settings.projectDefaults}
        harnessCatalog={[]}
        profiles={[]}
        onNewProfile={() => {}}
        alternateAccounts={[]}
        isMobile={false}
        onRegisterCloseGuard={() => {}}
        onRequestDialogClose={() => {}}
      />
    ),
    root,
  );
  dispose = () => {
    disposeView();
    disposeRoot();
  };
  return {
    root,
    state,
    plugin,
    removeProject,
    listed,
    configReads,
    setDefaultBaseBranch,
    setConnState,
    setProjects,
  };
}

describe("ProjectsSettings", () => {
  it("commits a checkout change only when saving and reflects it in the list", async () => {
    const { root, setProjects } = mount();
    setProjects([{ ...ren(), projectRootPath: "/Users/sam/src/ren" }]);
    flush();
    const row = () => root.querySelector<HTMLButtonElement>("[data-project-row]")!;
    expect(row().dataset.tooltip).toBe("~/src/ren");
    expect(row().dataset.tooltipNoWarm).toBe("true");
    row().click();
    flush();
    const save = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const choices = root.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    expect(save.disabled).toBe(true);
    choices[1]!.click();
    flush();
    expect(save.disabled).toBe(false);
    choices[0]!.click();
    flush();
    expect(save.disabled).toBe(true);
    choices[1]!.click();
    flush();
    save.click();
    await vi.waitFor(() => expect(row().textContent).toContain("Main checkout"));
    row().click();
    flush();
    expect(root.querySelectorAll('[role="radio"]')[1]?.getAttribute("aria-checked")).toBe("true");
  });

  it("saves a peer checkout and clears the pin and both defaults on peer removal", async () => {
    const { root, state, plugin, removeProject } = mount(true);
    plugin.push({
      rev: 4,
      projectDefaults: { p1: { kind: "profile", profileId: "removed" } },
    });
    flush();
    const row = () => root.querySelector<HTMLButtonElement>("[data-project-row]");
    const select = root.querySelector<HTMLButtonElement>("#default-project")!;
    expect(select.textContent).toContain("None");
    select.click();
    flush();
    const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
      el.textContent?.includes("ren"),
    )!;
    option.click();
    flush();
    expect(state().defaultProjectId).toBe("gpu:p1");
    expect(select.textContent).toContain("ren");
    expect(row()!.querySelector('[role="img"][aria-label="Default project"]')).toBeTruthy();
    row()!.click();
    flush();
    const profile = root.querySelector<HTMLButtonElement>("#default-profile-p1")!;
    expect(profile.textContent).toContain("Removed profile");
    profile.click();
    flush();
    document.querySelector<HTMLButtonElement>('[role="option"]')!.click();
    flush();
    expect(profile.textContent).toContain("Last used");
    profile.click();
    flush();
    document.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]!.click();
    flush();
    root.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1]!.click();
    flush();
    root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await vi.waitFor(() => expect(row()?.textContent).toContain("Main checkout"));
    expect(plugin.invoke).toHaveBeenCalledWith(
      "ren-sidebar",
      "save",
      expect.objectContaining({ rev: 4, projectLocationDefaults: { p1: "main" } }),
    );
    row()!.click();
    flush();
    const remove = root.querySelector<HTMLButtonElement>('[data-arm="p1"]')!;
    remove.click();
    flush();
    remove.click();
    await vi.waitFor(() => expect(plugin.invoke).toHaveBeenCalledTimes(2));
    expect(removeProject).toHaveBeenCalledOnce();
    expect(state().defaultProjectId).toBeUndefined();
    expect(plugin.invoke.mock.calls[1]?.[2]).toEqual({ ...DEFAULT_SIDEBAR_STATE, rev: 4 });
  });

  it("lists projects once per connection, however often the list replies", async () => {
    const { listed, setConnState } = mount();
    await vi.advanceTimersByTimeAsync(40);
    expect(listed).toHaveBeenCalledTimes(1);
    setConnState("reconnecting");
    flush();
    setConnState("connected");
    await vi.advanceTimersByTimeAsync(40);
    expect(listed).toHaveBeenCalledTimes(2);
  });

  it("shows pushed project updates live without another list request", async () => {
    const { root, listed, configReads, setProjects } = mount();
    let push: ((msg: unknown) => void) | null = null;
    const sub = observeProjects(
      {
        observeEvents: () => ({
          ready: Promise.resolve(),
          subscribe: (observer: { update: (msg: unknown) => void }) => {
            push = observer.update;
            return () => {};
          },
          release: async () => {},
        }),
      } as unknown as Parameters<typeof observeProjects>[0],
      () => true,
      setProjects,
    );
    await vi.advanceTimersByTimeAsync(40);
    expect(listed).toHaveBeenCalledTimes(1);
    const peer = {
      projectId: "p2",
      projectDisplayName: "gpu-lab",
      projectRootPath: "/lab",
      projectKind: "git",
    } as Project;
    for (let i = 0; i < 5; i++) {
      push!({
        type: "project.update",
        payload: { kind: "upsert", project: { ...peer, projectDisplayName: `gpu-lab ${i}` } },
      });
      await vi.advanceTimersByTimeAsync(5);
    }
    await vi.advanceTimersByTimeAsync(40);
    expect(root.textContent).toContain("gpu-lab 4");
    push!({ type: "project.update", payload: { kind: "remove", projectId: "p2" } });
    await vi.advanceTimersByTimeAsync(40);
    expect(root.textContent).not.toContain("gpu-lab");
    expect(listed).toHaveBeenCalledTimes(1);
    expect(configReads).not.toHaveBeenCalled();
    sub.release();
  });

  it("loads the Worktree setup command even when config reads are slower than list replies", async () => {
    const { root, configReads } = mount();
    const row = [...root.querySelectorAll("button")].find((b) => b.textContent?.includes("ren"));
    row!.click();
    flush();
    await vi.advanceTimersByTimeAsync(60);
    const field = root.querySelector<HTMLTextAreaElement>("#setup-p1")!;
    expect(field.disabled).toBe(false);
    expect(field.value).toBe("pnpm install");
    expect(configReads).toHaveBeenCalledTimes(1);
  });

  it("saves the base branch on the host and keeps the edit when the host refuses it", async () => {
    const { root, setDefaultBaseBranch, setProjects } = mount();
    await vi.advanceTimersByTimeAsync(40);
    setProjects([{ ...ren(), projectDefaultBaseBranch: "develop" }]);
    flush();
    const row = () =>
      [...root.querySelectorAll("button")].find((b) => b.textContent?.includes("ren"));
    row()!.click();
    flush();
    await vi.advanceTimersByTimeAsync(60);
    const field = () =>
      root.querySelector<HTMLInputElement>('input[placeholder="Repository default"]');
    expect(field()!.value).toBe("develop");
    field()!.value = "release";
    field()!.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    setDefaultBaseBranch.mockRejectedValueOnce(new Error("Project not found"));
    const save = () =>
      [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save")!;
    save().click();
    await vi.advanceTimersByTimeAsync(10);
    expect(setDefaultBaseBranch).toHaveBeenLastCalledWith("p1", "release");
    expect([field()!.value, root.querySelector('[role="alert"]')?.textContent]).toEqual([
      "release",
      expect.stringContaining("Project not found"),
    ]);
    expect(field()!.getAttribute("aria-invalid")).toBe("true");
    const errId = field()!.getAttribute("aria-describedby")!;
    expect(root.querySelector(`#${CSS.escape(errId)}`)?.textContent).toContain("Project not found");
    save().click();
    await vi.advanceTimersByTimeAsync(10);
    expect(setDefaultBaseBranch).toHaveBeenCalledTimes(2);
    expect(field()).toBeNull();
  });

  it("shows the project path in the editor body for phones, where the header note hides", async () => {
    const { root } = mount();
    const row = [...root.querySelectorAll("button")].find((b) => b.textContent?.includes("ren"));
    row!.click();
    flush();
    await vi.advanceTimersByTimeAsync(60);
    expect(root.querySelector("[data-project-path]")?.textContent).toBe("/ren");
  });

  it("switches Keep main checkout up to date under the Git section", async () => {
    const toggle = vi.fn(async () => ({
      config: {
        ren: {
          mainCheckoutAutoUpdate: { enabled: false },
          promptPredictions: { enabled: false },
          threadTitles: { enabled: false },
          visuals: { enabled: true },
        },
      },
    }));
    const projectsHost = {
      projects: () => [ren()],
      locations: () => [],
      threads: () => [],
      ensureLoaded: () => {},
      forceRefresh: () => {},
    };
    const client = {
      projects: projectsHost,
      harnesses: {},
      config: {
        get: async () => ({
          config: {
            ren: {
              mainCheckoutAutoUpdate: { enabled: true },
              promptPredictions: { enabled: false },
              threadTitles: { enabled: false },
              visuals: { enabled: true },
            },
          },
        }),
        patch: toggle,
      },
      admin: {
        getLastServerInfoMessage: () => null,
        listLocalSpeechModels: async () => [],
        getDaemonStatus: async () => ({}),
        listConnectedClients: async () => ({ sessions: [] }),
      },
    } as unknown as RenDaemonClient;
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <ProjectsSettings
          client={client}
          connected
          defaults={null}
          harnessCatalog={[]}
          profiles={[]}
          onNewProfile={() => {}}
          alternateAccounts={[]}
          isMobile={false}
          onRegisterCloseGuard={() => {}}
          onRequestDialogClose={() => {}}
        />
      ),
      root,
    );
    await vi.advanceTimersByTimeAsync(30);
    expect([...root.querySelectorAll("h3")].map((h) => h.textContent?.trim())).toContain("Git");
    const sw = root.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Keep main checkout up to date"]',
    )!;
    expect(sw.getAttribute("aria-checked")).toBe("true");
    sw.click();
    flush();
    await vi.advanceTimersByTimeAsync(30);
    expect(toggle).toHaveBeenCalledWith({ ren: { mainCheckoutAutoUpdate: { enabled: false } } });
  });

  it("isolates remote Git preference reads/writes from primary predictions and refreshes on reopen", async () => {
    const primaryHost = createHostConfigStore({
      config: {
        get: async () => ({ config: { ren: { promptPredictions: { enabled: true } } } }),
        patch: async () => ({ config: { ren: { promptPredictions: { enabled: true } } } }),
      },
    } as unknown as RenDaemonClient);
    setPrimaryHostConfigStore(primaryHost);
    await primaryHost.forceRefresh();
    let remoteAutoUpdate = true;
    let configGets = 0;
    const projectsHost = {
      projects: () => [ren()],
      locations: () => [],
      threads: () => [],
      ensureLoaded: () => {},
      forceRefresh: () => {},
    };
    const peerClient = {
      projects: projectsHost,
      harnesses: {},
      config: {
        get: async () => {
          configGets++;
          return {
            config: {
              ren: {
                mainCheckoutAutoUpdate: { enabled: remoteAutoUpdate },
                promptPredictions: { enabled: false },
                threadTitles: { enabled: false },
                visuals: { enabled: true },
              },
            },
          };
        },
        patch: async (patch: { ren?: { mainCheckoutAutoUpdate?: { enabled: boolean } } }) => {
          remoteAutoUpdate = patch.ren?.mainCheckoutAutoUpdate?.enabled ?? remoteAutoUpdate;
          return {
            config: {
              ren: {
                mainCheckoutAutoUpdate: { enabled: remoteAutoUpdate },
                promptPredictions: { enabled: false },
                threadTitles: { enabled: false },
                visuals: { enabled: true },
              },
            },
          };
        },
      },
      admin: {
        getLastServerInfoMessage: () => null,
        listLocalSpeechModels: async () => [],
        getDaemonStatus: async () => ({}),
        listConnectedClients: async () => ({ sessions: [] }),
      },
    } as unknown as RenDaemonClient;
    const mountRemote = () => {
      const root = document.createElement("div");
      document.body.append(root);
      const stop = render(
        () => (
          <ProjectsSettings
            client={peerClient}
            connected
            defaults={null}
            harnessCatalog={[]}
            profiles={[]}
            onNewProfile={() => {}}
            alternateAccounts={[]}
            isMobile={false}
            onRegisterCloseGuard={() => {}}
            onRequestDialogClose={() => {}}
          />
        ),
        root,
      );
      return { root, stop };
    };
    const first = mountRemote();
    await vi.advanceTimersByTimeAsync(30);
    expect(arePromptPredictionsEnabled()).toBe(true);
    const sw1 = first.root.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Keep main checkout up to date"]',
    )!;
    expect(sw1.getAttribute("aria-checked")).toBe("true");
    sw1.click();
    flush();
    await vi.advanceTimersByTimeAsync(30);
    expect(arePromptPredictionsEnabled()).toBe(true);
    expect(remoteAutoUpdate).toBe(false);
    first.stop();
    first.root.remove();

    remoteAutoUpdate = true;
    const second = mountRemote();
    dispose = () => second.stop();
    await vi.advanceTimersByTimeAsync(30);
    expect(configGets).toBe(2);
    const sw2 = second.root.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Keep main checkout up to date"]',
    )!;
    expect(sw2.getAttribute("aria-checked")).toBe("true");
    expect(arePromptPredictionsEnabled()).toBe(true);
    setPrimaryHostConfigStore(null);
  });

  it("restores scroll and reveals focused row on drill-back, prefers neighbor on delete, and focuses invalid field on failed save", async () => {
    const scrollIntoView = vi.fn();
    const prevScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const [list, setList] = createSignal<Project[]>([
        ren(),
        {
          ...ren(),
          projectId: "p2",
          projectDisplayName: "api",
          projectRootPath: "/Users/me/api",
        },
      ]);
      const client = {
        projects: {
          projects: list,
          locations: () => [],
          threads: () => [],
          ensureLoaded: () => {},
          forceRefresh: () => {},
          renameProject: async () => {
            throw new Error("Name rejected");
          },
          setDefaultBaseBranch: async () => {},
          removeProject: async (id: string) => {
            setList((prev) => prev.filter((p) => p.projectId !== id));
            return { deleted: true, warnings: [] };
          },
          readProjectConfig: async () => ({
            ok: true,
            config: {},
            revision: { mtimeMs: 1, size: 1 },
          }),
          writeProjectConfig: async () => ({
            ok: true,
            config: {},
            revision: { mtimeMs: 2, size: 1 },
          }),
        },
        harnesses: {},
        config: {
          get: async () => ({
            config: {
              ren: {
                mainCheckoutAutoUpdate: { enabled: true },
                promptPredictions: { enabled: false },
                threadTitles: { enabled: false },
                visuals: { enabled: true },
              },
            },
          }),
          patch: async () => ({ config: { ren: {} } }),
        },
        admin: {
          getLastServerInfoMessage: () => null,
          listLocalSpeechModels: async () => [],
          getDaemonStatus: async () => ({}),
          listConnectedClients: async () => ({ sessions: [] }),
        },
      } as unknown as RenDaemonClient;
      const root = document.createElement("div");
      document.body.append(root);
      dispose = render(
        () => (
          <ProjectsSettings
            client={client}
            connected
            defaults={null}
            harnessCatalog={[]}
            profiles={[]}
            onNewProfile={() => {}}
            alternateAccounts={[]}
            isMobile={false}
            onRegisterCloseGuard={() => {}}
            onRequestDialogClose={() => {}}
          />
        ),
        root,
      );
      await vi.advanceTimersByTimeAsync(30);

      const scroller = root.querySelector<HTMLDivElement>("[class*='scroll']")!;
      scroller.scrollTop = 90;
      root.querySelector<HTMLButtonElement>('[data-project-row="p1"]')!.click();
      await vi.advanceTimersByTimeAsync(30);

      const nameInput = root.querySelector<HTMLInputElement>("#project-name-p1")!;
      nameInput.value = "BadName";
      nameInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
      flush();
      root
        .querySelector<HTMLFormElement>("form")!
        .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(30);
      expect(document.activeElement).toBe(nameInput);

      const cancelBtn = [...root.querySelectorAll("button")].find(
        (b) => b.textContent === "Cancel",
      )!;
      cancelBtn.click();
      flush();
      const discardBtn = [...root.querySelectorAll("button")].find(
        (b) => b.textContent === "Discard",
      )!;
      discardBtn.click();
      flush();
      vi.advanceTimersToNextFrame();
      expect(root.querySelector<HTMLDivElement>("[class*='scroll']")!.scrollTop).toBe(90);
      expect(document.activeElement).toBe(root.querySelector('[data-project-row="p1"]'));
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

      root.querySelector<HTMLButtonElement>('[data-project-row="p1"]')!.click();
      await vi.advanceTimersByTimeAsync(30);
      const removeBtn = root.querySelector<HTMLButtonElement>('[data-arm="p1"]')!;
      removeBtn.click();
      flush();
      removeBtn.click();
      await vi.advanceTimersByTimeAsync(30);
      vi.advanceTimersToNextFrame();
      expect(root.querySelector('[data-project-row="p1"]')).toBeNull();
      expect(document.activeElement).toBe(root.querySelector('[data-project-row="p2"]'));
    } finally {
      Element.prototype.scrollIntoView = prevScrollIntoView;
    }
  });
});
