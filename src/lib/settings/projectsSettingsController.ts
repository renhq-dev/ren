import type { ProjectLocationMode } from "@ren/protocol/ren/sidebar";
import type { ProjectDefaults } from "./settingsData";
import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { ProjectsHost, RenDaemonClient } from "../daemon/daemon";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { buildParentHarnessByAccountId } from "../harnesses/accountRegistry";
import type { AlternateAccount } from "../harnesses/harnessAccounts";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { formatProfileBundleSummary, type Profile } from "../harnesses/profiles";
import { createArmConfirm } from "../interaction/confirm";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { createLocationFlow, retainedAddProject } from "../locations/locationFlow";
import { createDelayedPending } from "../pending";
import { createAnimationFrames } from "../platform/clock";
import {
  DEFAULT_PROJECT_LOCATION,
  sameProjectDefault,
  type ProjectDefault,
} from "../sidebar/sidebar";
import { requestArchiveConfirm } from "../threads/archiveConfirm";
import { removeProjectSafely, worktreeDisplayName } from "../threads/archiveWarnings";
import {
  buildProjectDefaultOptions,
  describeConfigError,
  guardAddProject,
  nextCustomName,
  readSetupCommand,
  rebaseSetupCommand,
  sameSetupCommand,
  toProjectRows,
  writeSetupCommand,
  type ProjectConfigSnapshot,
  type ProjectRow,
  type SetupCommand,
} from "./projectSettings";
import {
  useCloseGuard,
  type RegisterCloseGuard,
  type SettingsCloseGuard,
} from "./settingsDirtyGuard";
import { createSettingsDirtyForm, createSettingsDrilldown } from "./settingsListPage";
import { bindHostResource, bindVanishedDetailFallback } from "./hostResource";
import { getSystemStore } from "./systemStore";

export type ProjectsPage = { kind: "list" } | { kind: "add" } | { kind: "edit"; projectId: string };

interface ProjectEditorControllerOptions {
  host: ProjectsHost;
  defaults: () => ProjectDefaults | null;
  harnessCatalog: () => readonly HarnessCatalogEntry[];
  profiles: () => readonly Profile[];
  alternateAccounts: () => readonly AlternateAccount[];
  row: () => ProjectRow;
  connected: () => boolean;
  onDone: () => void;
  onDiscardClose: () => void;
  registerCloseGuard: RegisterCloseGuard;
}

export function createProjectEditorController(options: ProjectEditorControllerOptions) {
  const frames = createAnimationFrames();
  const { host } = options;
  const rootPath = untrack(() => options.row().rootPath);
  const [nameEdit, setNameEdit] = createSignal<string | null>(null);
  const name = () => nameEdit() ?? options.row().customName ?? options.row().name;
  const savedBase = () => options.row().defaultBaseBranch;
  const [baseEdit, setBaseEdit] = createSignal<string | null>(null);
  const baseBranch = () => baseEdit() ?? savedBase();
  const savedLocation = () =>
    options.defaults()?.locations[options.row().projectId] ?? DEFAULT_PROJECT_LOCATION;
  const [locationEdit, setLocationEdit] = createSignal<ProjectLocationMode>();
  const defaultLocation = () => locationEdit() ?? savedLocation();
  const locationChanged = () => options.row().isGit && defaultLocation() !== savedLocation();
  const savedDefault = () => options.defaults()?.profiles[options.row().projectId] ?? null;
  const [defaultEdit, setDefaultEdit] = createSignal<ProjectDefault | null | undefined>(undefined);
  const defaultProfile = () => {
    const edited = defaultEdit();
    return edited === undefined ? savedDefault() : edited;
  };
  const parentHarnessByAccountId = createMemo(() =>
    buildParentHarnessByAccountId(options.alternateAccounts()),
  );
  const defaultMenu = createMemo(() =>
    buildProjectDefaultOptions({
      harnesses: options.harnessCatalog(),
      profiles: options.profiles(),
      accounts: options.alternateAccounts(),
      current: defaultProfile() ?? savedDefault(),
    }),
  );
  const defaultSummary = createMemo(() => {
    const id = defaultProfile()?.profileId;
    const option = id && defaultMenu().find((item) => item.value === id);
    return option && option.profile
      ? formatProfileBundleSummary(option.profile, options.harnessCatalog(), {
          omitAccount: Boolean(option.accountLabel),
          parentHarnessByAccountId: parentHarnessByAccountId(),
        })
      : null;
  });
  const [setup, setSetup] = createSignal("");
  const [savedSetup, setSavedSetup] = createSignal<SetupCommand | null>(null);
  const [snapshot, setSnapshot] = createSignal<ProjectConfigSnapshot | null>(null);
  const [configError, setConfigError] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [nameError, setNameError] = createSignal<string | null>(null);
  const [baseError, setBaseError] = createSignal<string | null>(null);
  const [setupError, setSetupError] = createSignal<string | null>(null);
  const [pending, setPending] = createSignal<"save" | "remove" | null>(null);
  const loadingConfig = createMemo(
    () => options.row().isGit && snapshot() === null && configError() === null,
  );
  const slow = createDelayedPending(() => pending() !== null);

  let nameInputEl: HTMLInputElement | undefined;
  let baseInputEl: HTMLInputElement | undefined;
  let setupInputEl: HTMLTextAreaElement | undefined;
  let removeEl: HTMLButtonElement | undefined;
  let updateSetupFade: (() => void) | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const threadCount = createMemo(() => {
    const ids = new Set(
      host
        .locations()
        .filter((w) => w.projectId === options.row().projectId)
        .map((w) => w.id),
    );
    return host.threads().filter((t) => t.workspaceId && ids.has(t.workspaceId)).length;
  });

  let configSeq = 0;
  const loadConfig = async () => {
    const seq = ++configSeq;
    const isCurrent = () => !disposed && seq === configSeq;
    setConfigError(null);
    try {
      const res = await host.readProjectConfig(rootPath);
      if (!isCurrent()) return;
      if (!res.ok) {
        setConfigError(describeConfigError(res.error));
        return;
      }
      const next = rebaseSetupCommand(setup(), savedSetup(), readSetupCommand(res.config));
      batch(() => {
        setSetup(next.draft);
        setSavedSetup(next.saved);
        setSnapshot({ config: res.config, revision: res.revision });
      });
      frames.schedule(() => updateSetupFade?.());
    } catch (err) {
      if (isCurrent()) setConfigError(errorText(err));
    }
  };

  bindHostResource(
    () => options.connected() && options.row().isGit && snapshot() === null,
    () => {
      void loadConfig();
    },
  );

  const renamed = () => {
    const edited = nameEdit();
    return edited === null ? undefined : nextCustomName(options.row(), edited);
  };
  const setupChanged = () => {
    const saved = savedSetup();
    return saved !== null && !sameSetupCommand(setup(), saved);
  };
  const baseChanged = () => {
    const edited = baseEdit();
    return options.row().isGit && edited !== null && edited.trim() !== savedBase();
  };
  const defaultChanged = () =>
    defaultEdit() !== undefined && !sameProjectDefault(defaultEdit(), savedDefault());
  const dirty = () =>
    renamed() !== undefined ||
    setupChanged() ||
    baseChanged() ||
    defaultChanged() ||
    locationChanged();

  const writeSetup = async (): Promise<string | null> => {
    const snap = snapshot();
    const saved = savedSetup();
    if (!snap || !saved) return null;
    const res = await host.writeProjectConfig(
      rootPath,
      writeSetupCommand(snap.config, setup(), saved.kind),
      snap.revision,
    );
    if (res.ok) {
      const command = readSetupCommand(res.config);
      batch(() => {
        setSnapshot({ config: res.config, revision: res.revision });
        setSavedSetup(command);
      });
      return null;
    }
    if (res.error.code === "stale_project_config") await loadConfig();
    return describeConfigError(res.error);
  };

  const save = async () => {
    if (pending() || !dirty() || !options.connected()) return;
    const row = options.row();
    const customName = renamed();
    const editedBase = baseChanged() ? baseEdit() : null;
    if (locationChanged()) options.defaults()?.setProjectLocation(row.projectId, defaultLocation());
    if (defaultChanged()) options.defaults()?.setProfile(row.projectId, defaultEdit() ?? null);
    batch(() => {
      setPending("save");
      setError(null);
      setNameError(null);
      setBaseError(null);
      setSetupError(null);
    });
    const [renameProblem, baseProblem, setupProblem] = await Promise.all([
      customName === undefined
        ? null
        : host.renameProject(row.projectId, customName).then(
            () => null,
            (err: unknown) => t("settings.projects.renameFailed", { error: errorText(err) }),
          ),
      editedBase === null
        ? null
        : host.setDefaultBaseBranch(row.projectId, editedBase).then(
            () => null,
            (err: unknown) =>
              t("settings.projects.saveBaseBranchFailed", { error: errorText(err) }),
          ),
      setupChanged()
        ? writeSetup().catch((err: unknown) =>
            t("settings.projects.saveSetupFailed", { error: errorText(err) }),
          )
        : null,
    ]);
    if (disposed) return;
    batch(() => {
      setPending(null);
      setNameError(renameProblem);
      setBaseError(baseProblem);
      setSetupError(setupProblem);
    });
    if (!renameProblem && !baseProblem && !setupProblem) {
      options.onDone();
      return;
    }
    if (renameProblem) nameInputEl?.focus();
    else if (baseProblem) baseInputEl?.focus();
    else if (setupProblem) setupInputEl?.focus();
  };

  const remove = async () => {
    const defaults = options.defaults();
    const row = options.row();
    batch(() => {
      setPending("remove");
      setError(null);
    });
    try {
      const outcome = await removeProjectSafely({
        remove: (opts) => host.removeProject(row.projectId, opts),
        name: row.name,
        worktreeName: (worktreeId) => {
          const worktree = host.locations().find((w) => w.id === worktreeId);
          return worktree ? worktreeDisplayName(worktree) : null;
        },
        confirm: (request) => {
          if (!disposed) setPending(null);
          return requestArchiveConfirm(request);
        },
        returnFocus: () => removeEl,
      });
      if (outcome === "kept") {
        if (!disposed) setPending(null);
        return;
      }
      defaults?.clearProjectDefaults(row.projectId);
      if (!disposed) options.onDone();
    } catch (err) {
      if (disposed) return;
      batch(() => {
        setPending(null);
        setError(t("settings.projects.removeFailed", { error: errorText(err) }));
      });
    }
  };

  const removal = createArmConfirm({
    targetKey: () => (options.connected() && !pending() ? options.row().projectId : null),
    onConfirm: () => void remove(),
  });

  const { leaving } = createSettingsDirtyForm({
    saving: () => pending() !== null,
    dirty,
    back: options.onDone,
    close: options.onDiscardClose,
    registerCloseGuard: options.registerCloseGuard,
  });

  return {
    name,
    baseBranch,
    defaultLocation,
    setLocationEdit,
    defaultProfile,
    setDefaultEdit,
    parentHarnessByAccountId,
    defaultMenu,
    defaultSummary,
    setup,
    savedSetup,
    configError,
    error,
    clearError: () => setError(null),
    nameError,
    baseError,
    setupError,
    pending,
    loadingConfig,
    slow,
    threadCount,
    dirty,
    removal,
    leaving,
    loadConfig,
    save,
    onNameInput: (value: string) => {
      setNameEdit(value);
      setNameError(null);
    },
    onBaseInput: (value: string) => {
      setBaseEdit(value);
      setBaseError(null);
    },
    onSetupInput: (value: string) => {
      setSetup(value);
      setSetupError(null);
      updateSetupFade?.();
    },
    setNameInputEl: (el: HTMLInputElement | undefined) => {
      nameInputEl = el;
    },
    setBaseInputEl: (el: HTMLInputElement | undefined) => {
      baseInputEl = el;
    },
    setSetupInputEl: (el: HTMLTextAreaElement | undefined, onUpdate?: () => void) => {
      setupInputEl = el;
      updateSetupFade = onUpdate;
    },
    setRemoveEl: (el: HTMLButtonElement | undefined) => {
      removeEl = el;
    },
  };
}

interface ProjectsViewControllerOptions {
  host: ProjectsHost;
  client: () => RenDaemonClient | null;
  connected: () => boolean;
  registerCloseGuard: RegisterCloseGuard;
}

export function createProjectsViewController(options: ProjectsViewControllerOptions) {
  let listEl: HTMLDivElement | undefined;
  let listScrollEl: HTMLDivElement | undefined;
  const drilldown = createSettingsDrilldown({
    getRoot: () => listEl,
    getScrollEl: () => listScrollEl,
  });
  const { host } = options;
  const [view, setView] = createSignal<ProjectsPage>({ kind: "list" });
  const system = createMemo(() => {
    const client = options.client();
    return client ? getSystemStore(client) : null;
  });

  bindHostResource(options.connected, () => {
    host.refreshProjects();
  });
  bindHostResource(
    () => (options.connected() ? system() : null),
    (store) => {
      void store.loadConfig();
    },
  );

  const rows = createMemo(() => toProjectRows(host.projects()));
  const catalog = createMemo(() =>
    buildNewThreadCatalog(host.projects(), host.locations(), host.threads()),
  );

  const showList = (focusId: string | null = null, fallbackId: string | null = null) => {
    setView({ kind: "list" });
    drilldown.restoreFocus(() => {
      const row = (id: string | null) =>
        id ? listEl?.querySelector<HTMLElement>(`[data-project-row="${CSS.escape(id)}"]`) : null;
      const addBtn =
        (listEl?.closest<HTMLElement>('[role="dialog"]') ?? listEl)?.querySelector<HTMLElement>(
          "[data-add-project]",
        ) ?? null;
      return [row(focusId), row(fallbackId), addBtn];
    });
  };

  const flow = createLocationFlow({
    host,
    retainAdd: retainedAddProject,
    catalog,
    location: () => null,
    chosenLocation: () => null,
    worktreeOptions: () => null,
    connected: options.connected,
    isOpen: () => view().kind === "add",
    onSelect: () => {},
    onDone: () => {},
  });

  createEffect(
    on(
      () => flow.view().kind,
      (kind) => {
        if (kind === "list" && view().kind === "add") showList();
      },
      { defer: true },
    ),
  );

  const openAdd = () => {
    drilldown.saveScroll();
    drilldown.clearNeighbor();
    flow.openAdd();
    setView({ kind: "add" });
  };

  const openEdit = (projectId: string) => {
    drilldown.saveScroll();
    drilldown.rememberNeighbor(
      rows().map((entry) => entry.projectId),
      projectId,
    );
    setView({ kind: "edit", projectId });
  };

  const finishEdit = (projectId: string) => {
    const neighbor = drilldown.takeNeighbor();
    showList(projectId, neighbor);
  };

  const rowById = (projectId: string) => rows().find((row) => row.projectId === projectId);
  const editingId = createMemo(() => {
    const current = view();
    return current.kind === "edit" && rowById(current.projectId) ? current.projectId : null;
  });

  bindVanishedDetailFallback({
    inDetail: () => view().kind === "edit",
    found: () => editingId() !== null,
    onVanished: () => showList(drilldown.takeNeighbor()),
  });

  let childGuard: SettingsCloseGuard | null = null;
  useCloseGuard(options.registerCloseGuard, (reason, departing) => {
    if (childGuard?.(reason, departing)) return true;
    return view().kind === "add" && guardAddProject(reason, flow);
  });

  return {
    view,
    system,
    rows,
    flow,
    editingId,
    rowById,
    openAdd,
    openEdit,
    finishEdit,
    registerChildGuard: (guard: SettingsCloseGuard | null) => {
      childGuard = guard;
    },
    setListEl: (el: HTMLDivElement | undefined) => {
      listEl = el;
    },
    setListScrollEl: (el: HTMLDivElement | undefined) => {
      listScrollEl = el;
    },
  };
}
