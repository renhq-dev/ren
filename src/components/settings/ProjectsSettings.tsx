import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import FolderGit2 from "lucide-solid/icons/folder-git-2";
import Plus from "lucide-solid/icons/plus";
import { requestArchiveConfirm } from "../../lib/threads/archiveConfirm";
import { removeProjectSafely, worktreeDisplayName } from "../../lib/threads/archiveWarnings";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { focusFirstAvailable, pickNeighbor } from "../../lib/interaction/focusHandoff";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { resolveHarnessIdentity, type AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import { Keyed } from "../../lib/keyed";
import { createLocationFlow, retainedAddProject } from "../../lib/locations/locationFlow";
import {
  resolveHarnessBrand,
  resolveModelBrand,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { buildNewThreadCatalog } from "../../lib/locations/locationCatalog";
import type { ProjectsHost } from "../../lib/daemon/daemon";
import { createDelayedPending } from "../../lib/pending";
import type { Profile } from "../../lib/harnesses/profiles";
import {
  buildProjectDefaultOptions,
  decodeProjectDefault,
  describeConfigError,
  describeRemoval,
  encodeProjectDefault,
  guardAddProject,
  nextCustomName,
  readSetupCommand,
  rebaseSetupCommand,
  sameSetupCommand,
  toProjectRows,
  writeSetupCommand,
  type ProjectConfigSnapshot,
  type ProjectDefaultOption,
  type ProjectRow,
  type SetupCommand,
} from "../../lib/settings/projectSettings";
import {
  attachScrollFade,
  SCROLL_FADE_SM,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import { sameProjectDefault, type ProjectDefault } from "../../lib/sidebar/sidebar";
import LocationFormView from "../ui/LocationFormView";
import { AccountTag } from "../ui/AccountTag";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import formControls from "../ui/FormControls.module.css";
import { HarnessIcon } from "../ui/HarnessIcon";
import { ModelIcon } from "../ui/ModelIcon";
import { Select } from "../ui/Select";
import { SectionHeader } from "../ui/SectionHeader";
import { ArmedButton } from "../ui/ArmedButton";
import { glideSettingsRows } from "./settingsGlide";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner, MessagePane, PaneAction } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import { LocationKindIcon } from "../ui/LocationKindIcon";
import type { AdminSettingsProps, ProjectDefaults } from "./SettingsDialog";
import { HeaderAddButton, HostBanner, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import styles from "./ProjectsSettings.module.css";
import { errorText } from "../../lib/errorText";
import { projectLocationKind } from "../../lib/locations/location";
import { getSystemStore } from "../../lib/settings/systemStore";
import {
  createDirtyGuard,
  useCloseGuard,
  type RegisterCloseGuard,
  type SettingsCloseGuard,
} from "../../lib/settings/settingsDirtyGuard";

type ProjectsPage = { kind: "list" } | { kind: "add" } | { kind: "edit"; projectId: string };

interface ProjectsSettingsProps extends AdminSettingsProps {
  defaults: ProjectDefaults;
  harnessCatalog: readonly HarnessCatalogEntry[];
  profiles: readonly Profile[];
  alternateAccounts: readonly AlternateAccount[];
  allowBrowse?: boolean;
  isRemote?: boolean;
  isMobile: boolean;
  onRequestDialogClose: () => void;
}

interface ProjectEditorProps {
  host: ProjectsHost;
  defaults: ProjectDefaults;
  harnessCatalog: readonly HarnessCatalogEntry[];
  profiles: readonly Profile[];
  alternateAccounts: readonly AlternateAccount[];
  row: ProjectRow;
  connected: boolean;
  onDone: () => void;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

function ProjectEditor(props: ProjectEditorProps) {
  const host = untrack(() => props.host);
  const rootPath = untrack(() => props.row.rootPath);
  const [nameEdit, setNameEdit] = createSignal<string | null>(null);
  const name = () => nameEdit() ?? props.row.customName ?? props.row.name;
  const savedBase = () => props.row.defaultBaseBranch;
  const [baseEdit, setBaseEdit] = createSignal<string | null>(null);
  const baseBranch = () => baseEdit() ?? savedBase();
  const savedDefault = () => props.defaults.harnesses[props.row.projectId] ?? null;
  const [defaultEdit, setDefaultEdit] = createSignal<ProjectDefault | null | undefined>(undefined);
  const defaultHarness = () => (defaultEdit() === undefined ? savedDefault() : defaultEdit()!);
  const parentHarnessByAccountId = createMemo(() =>
    buildParentHarnessByAccountId(props.alternateAccounts),
  );
  const defaultMenu = createMemo(() =>
    buildProjectDefaultOptions({
      harnesses: props.harnessCatalog,
      profiles: props.profiles,
      accounts: props.alternateAccounts,
      current: defaultHarness(),
    }),
  );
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
    () => props.row.isGit && snapshot() === null && configError() === null,
  );
  const slow = createDelayedPending(() => pending() !== null);
  let nameInputEl: HTMLInputElement | undefined;
  let baseInputEl: HTMLInputElement | undefined;
  let setupInputEl: HTMLTextAreaElement | undefined;
  let setupFade: ScrollFadeHandle | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const threadCount = createMemo(() => {
    const ids = new Set(
      host
        .locations()
        .filter((w) => w.projectId === props.row.projectId)
        .map((w) => w.id),
    );
    return host.threads().filter((t) => t.workspaceId && ids.has(t.workspaceId)).length;
  });
  let removeEl: HTMLButtonElement | undefined;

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
      requestAnimationFrame(() => setupFade?.update());
    } catch (err) {
      if (isCurrent()) setConfigError(errorText(err));
    }
  };

  const connected = createMemo(() => props.connected);
  createEffect(
    on(connected, (isConnected) => {
      if (isConnected && props.row.isGit && snapshot() === null) void loadConfig();
    }),
  );

  const renamed = () => {
    const edited = nameEdit();
    return edited === null ? undefined : nextCustomName(props.row, edited);
  };
  const setupChanged = () => {
    const saved = savedSetup();
    return saved !== null && !sameSetupCommand(setup(), saved);
  };
  const baseChanged = () => {
    const edited = baseEdit();
    return props.row.isGit && edited !== null && edited.trim() !== savedBase();
  };
  const defaultChanged = () =>
    defaultEdit() !== undefined && !sameProjectDefault(defaultEdit(), savedDefault());
  const dirty = () =>
    renamed() !== undefined || setupChanged() || baseChanged() || defaultChanged();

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
    if (pending() || !dirty() || !props.connected) return;
    const customName = renamed();
    const editedBase = baseChanged() ? baseEdit() : null;
    if (defaultChanged()) props.defaults.setHarness(props.row.projectId, defaultEdit() ?? null);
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
        : host.renameProject(props.row.projectId, customName).then(
            () => null,
            (err: unknown) => `Couldn't rename the project. ${errorText(err)}`,
          ),
      editedBase === null
        ? null
        : host.setDefaultBaseBranch(props.row.projectId, editedBase).then(
            () => null,
            (err: unknown) => `Couldn't save the base branch. ${errorText(err)}`,
          ),
      setupChanged()
        ? writeSetup().catch((err: unknown) => `Couldn't save the setup command. ${errorText(err)}`)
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
      props.onDone();
      return;
    }
    if (renameProblem) nameInputEl?.focus();
    else if (baseProblem) baseInputEl?.focus();
    else if (setupProblem) setupInputEl?.focus();
  };

  const remove = async () => {
    batch(() => {
      setPending("remove");
      setError(null);
    });
    try {
      const outcome = await removeProjectSafely({
        remove: (options) => host.removeProject(props.row.projectId, options),
        name: props.row.name,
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
      props.defaults.setHarness(props.row.projectId, null);
      if (!disposed) props.onDone();
    } catch (err) {
      if (disposed) return;
      batch(() => {
        setPending(null);
        setError(`Couldn't remove the project. ${errorText(err)}`);
      });
    }
  };

  const removal = createArmConfirm({
    targetKey: () => (props.connected && !pending() ? props.row.projectId : null),
    onConfirm: () => void remove(),
  });

  const leaving = createDirtyGuard({
    saving: () => pending() !== null,
    dirty,
    back: () => props.onDone(),
    close: () => props.onDiscardClose(),
  });
  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), leaving.guard);

  useTrailStep({
    label: () => props.row.name,
    back: leaving.back,
    busy: () => pending() !== null,
    confirming: leaving.confirming,
  });

  return (
    <form
      class={parts.view}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <ErrorBanner class={parts.banner} message={error()} onDismiss={() => setError(null)} />
      <SettingsScroll class={parts.form}>
        <p class={`${styles.editorPath} ${parts.mono}`} data-project-path data-selectable="true">
          {props.row.path}
        </p>
        <div class={props.row.isGit ? formControls.gridTwo : undefined}>
          <div class={formControls.field}>
            <label class={formControls.label} for={`project-name-${props.row.projectId}`}>
              Display name
            </label>
            <input
              ref={(el) => {
                nameInputEl = el;
              }}
              id={`project-name-${props.row.projectId}`}
              class={formControls.input}
              value={name()}
              placeholder={props.row.name}
              disabled={pending() !== null}
              aria-invalid={nameError() ? "true" : undefined}
              aria-describedby={
                nameError() ? `project-name-${props.row.projectId}-error` : undefined
              }
              autocomplete="off"
              spellcheck="false"
              onInput={(e) => {
                setNameEdit(e.currentTarget.value);
                setNameError(null);
              }}
            />
            <Show when={nameError()}>
              {(message) => (
                <p
                  id={`project-name-${props.row.projectId}-error`}
                  class={formControls.fieldError}
                  role="alert"
                >
                  {message()}
                </p>
              )}
            </Show>
          </div>
          <Show when={props.row.isGit}>
            <div class={formControls.field}>
              <label class={formControls.label} for={`project-base-${props.row.projectId}`}>
                Default base branch
              </label>
              <input
                ref={(el) => {
                  baseInputEl = el;
                }}
                id={`project-base-${props.row.projectId}`}
                class={`${formControls.input} ${parts.mono}`}
                value={baseBranch()}
                placeholder="Repository default"
                disabled={pending() !== null}
                aria-invalid={baseError() ? "true" : undefined}
                aria-describedby={
                  baseError() ? `project-base-${props.row.projectId}-error` : undefined
                }
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                onInput={(e) => {
                  setBaseEdit(e.currentTarget.value);
                  setBaseError(null);
                }}
              />
              <Show when={baseError()}>
                {(message) => (
                  <p
                    id={`project-base-${props.row.projectId}-error`}
                    class={formControls.fieldError}
                    role="alert"
                  >
                    {message()}
                  </p>
                )}
              </Show>
            </div>
          </Show>
        </div>
        <div class={formControls.field}>
          <label class={formControls.label} for={`default-harness-${props.row.projectId}`}>
            Default harness
          </label>
          <Select<ProjectDefaultOption>
            id={`default-harness-${props.row.projectId}`}
            value={encodeProjectDefault(defaultHarness())}
            options={defaultMenu().options}
            groups={defaultMenu().groups}
            disabled={pending() !== null}
            menuLabel="Select default harness"
            icon={(option) =>
              option.kind === "profile" ? (
                <ModelIcon
                  brand={resolveModelBrand(
                    option.model,
                    option.harnessId,
                    parentHarnessByAccountId(),
                  )}
                  label={option.label}
                  size={14}
                />
              ) : option.kind === "harness" ? (
                <HarnessIcon
                  brand={resolveHarnessBrand(option.harnessId, parentHarnessByAccountId())}
                  label={option.label}
                  size={14}
                />
              ) : null
            }
            tag={(option) =>
              option.kind === "harness" ? (
                option.accountLabel ? (
                  <AccountTag label={option.accountLabel} />
                ) : null
              ) : option.harnessId ? (
                <AccountTag
                  label={
                    resolveHarnessIdentity(
                      option.harnessId,
                      props.harnessCatalog,
                      props.alternateAccounts,
                    ).accountTag
                  }
                />
              ) : null
            }
            onChange={(value) => setDefaultEdit(decodeProjectDefault(value))}
          />
        </div>
        <Show when={props.row.isGit}>
          <div class={formControls.field}>
            <label class={formControls.label} for={`setup-${props.row.projectId}`}>
              Worktree setup command
            </label>
            <Switch>
              <Match when={configError()}>
                {(problem) => (
                  <ErrorBanner
                    message={problem()}
                    action="Retry"
                    disabled={!props.connected}
                    onAction={() => void loadConfig()}
                  />
                )}
              </Match>
              <Match when={true}>
                <div class={formControls.textareaFrame}>
                  <textarea
                    ref={(el) => {
                      setupInputEl = el;
                      setupFade = attachScrollFade(el, {
                        size: SCROLL_FADE_SM,
                        observeMutations: false,
                      });
                    }}
                    id={`setup-${props.row.projectId}`}
                    class={`${formControls.textarea} ${parts.mono}`}
                    rows={2}
                    value={setup()}
                    placeholder="pnpm install"
                    readOnly={savedSetup()?.editable === false}
                    disabled={pending() !== null || loadingConfig()}
                    aria-busy={loadingConfig() || undefined}
                    aria-invalid={setupError() ? "true" : undefined}
                    aria-describedby={
                      setupError()
                        ? `setup-${props.row.projectId}-error setup-${props.row.projectId}-hint`
                        : `setup-${props.row.projectId}-hint`
                    }
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    onInput={(e) => {
                      setSetup(e.currentTarget.value);
                      setSetupError(null);
                      setupFade?.update();
                    }}
                  />
                </div>
                <Show when={setupError()}>
                  {(message) => (
                    <p
                      id={`setup-${props.row.projectId}-error`}
                      class={formControls.fieldError}
                      role="alert"
                    >
                      {message()}
                    </p>
                  )}
                </Show>
                <p id={`setup-${props.row.projectId}-hint`} class={formControls.hint}>
                  {savedSetup()?.editable === false
                    ? "Some steps span several lines, so edit them in ren.json."
                    : savedSetup()?.kind === "string"
                      ? "Saved to ren.json as one script."
                      : "One command per line, saved to ren.json."}
                </p>
              </Match>
            </Switch>
          </div>
        </Show>
      </SettingsScroll>
      <DialogFooter
        notice={
          removal.isArmed()
            ? describeRemoval({ threads: threadCount(), isGit: props.row.isGit })
            : null
        }
        confirm={leaving.confirm()}
        start={
          <ArmedButton
            ref={(el) => {
              removeEl = el;
            }}
            disabled={!props.connected || pending() !== null}
            pending={pending() === "remove" && slow()}
            confirm={removal}
            armKey={props.row.projectId}
            label="Remove"
            confirmLabel="Confirm remove"
            acting={pending() === "remove"}
          />
        }
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={pending() !== null}
          onClick={leaving.back}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!dirty() || !props.connected || pending() !== null}
          pending={pending() === "save" && slow()}
          aria-busy={pending() === "save" || undefined}
        >
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

function ProjectsView(props: ProjectsSettingsProps & { host: ProjectsHost }) {
  const host = untrack(() => props.host);
  const [view, setView] = createSignal<ProjectsPage>({ kind: "list" });
  const connected = createMemo(() => props.connected);
  const system = createMemo(() =>
    props.client ? getSystemStore(props.client, { syncGlobalPredictions: !props.isRemote }) : null,
  );
  createEffect(
    on(connected, (isConnected) => {
      if (isConnected) host.refreshProjects();
    }),
  );
  createEffect(
    on([connected, system], ([isConnected, store]) => {
      if (isConnected && store) void store.loadConfig();
    }),
  );
  const rows = createMemo(() => toProjectRows(host.projects()));
  const catalog = createMemo(() =>
    buildNewThreadCatalog(host.projects(), host.locations(), host.threads()),
  );
  let listEl: HTMLDivElement | undefined;
  let listScrollEl: HTMLDivElement | undefined;
  let listScrollTop = 0;
  let editNeighborId: string | null = null;

  const saveListScroll = () => {
    listScrollTop = listScrollEl?.scrollTop ?? 0;
  };

  const focusRow = (projectId: string | null, fallbackId: string | null = null) =>
    requestAnimationFrame(() => {
      if (listScrollEl) listScrollEl.scrollTop = listScrollTop;
      const row = (id: string | null) =>
        id ? listEl?.querySelector<HTMLElement>(`[data-project-row="${CSS.escape(id)}"]`) : null;
      const addBtn =
        (listEl?.closest<HTMLElement>('[role="dialog"]') ?? listEl)?.querySelector<HTMLElement>(
          "[data-add-project]",
        ) ?? null;
      focusFirstAvailable([row(projectId), row(fallbackId), addBtn], { reveal: true });
    });

  const showList = (focusId: string | null = null, fallbackId: string | null = null) => {
    setView({ kind: "list" });
    focusRow(focusId, fallbackId);
  };

  const flow = createLocationFlow({
    host,
    retainAdd: retainedAddProject,
    catalog,
    location: () => null,
    chosenLocation: () => null,
    worktreeOptions: () => null,
    connected: () => props.connected,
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
    saveListScroll();
    editNeighborId = null;
    flow.openAdd();
    setView({ kind: "add" });
  };

  const rowById = (projectId: string) => rows().find((row) => row.projectId === projectId);
  const editingId = createMemo(() => {
    const current = view();
    return current.kind === "edit" && rowById(current.projectId) ? current.projectId : null;
  });

  createEffect(() => {
    if (view().kind === "edit" && !editingId()) {
      const neighbor = editNeighborId;
      editNeighborId = null;
      showList(neighbor);
    }
  });

  let childGuard: SettingsCloseGuard | null = null;
  useCloseGuard(
    (guard) => props.onRegisterCloseGuard(guard),
    (reason, departing) => {
      if (childGuard?.(reason, departing)) return true;
      return view().kind === "add" && guardAddProject(reason, flow);
    },
  );

  useTrailRoot({
    action: () => (
      <Show when={rows().length > 0}>
        <HeaderAddButton
          label="Add project"
          isMobile={props.isMobile}
          data-add-project
          disabled={!props.connected}
          onClick={openAdd}
        />
      </Show>
    ),
  });

  return (
    <Switch>
      <Match when={view().kind === "add"}>
        <LocationFormView flow={flow} surface="settings" allowBrowse={props.allowBrowse} />
      </Match>
      <Match when={editingId()} keyed>
        {(projectId) => {
          const initial = rowById(projectId)!;
          return (
            <ProjectEditor
              host={host}
              defaults={props.defaults}
              harnessCatalog={props.harnessCatalog}
              profiles={props.profiles}
              alternateAccounts={props.alternateAccounts}
              row={rowById(projectId) ?? initial}
              connected={props.connected}
              onDone={() => {
                const neighbor = editNeighborId;
                editNeighborId = null;
                showList(projectId, neighbor);
              }}
              onDiscardClose={props.onRequestDialogClose}
              onRegisterCloseGuard={(guard) => {
                childGuard = guard;
              }}
            />
          );
        }}
      </Match>
      <Match when={true}>
        <div
          ref={(el) => {
            listEl = el;
          }}
          class={parts.view}
        >
          <HostBanner
            store={system()}
            connected={props.connected}
            sources={["config"]}
            onRetry={() => void system()?.loadConfig()}
          />
          <SettingsScroll
            ref={(el) => {
              listScrollEl = el;
            }}
          >
            <Show
              when={rows().length > 0}
              fallback={
                <MessagePane
                  icon={<FolderGit2 size={18} strokeWidth={1.85} aria-hidden="true" />}
                  title="No projects yet"
                  detail="Add a local path, clone from GitHub, or start a new directory."
                >
                  <PaneAction
                    variant="primary"
                    data-add-project
                    disabled={!props.connected}
                    onClick={openAdd}
                  >
                    <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                    Add project
                  </PaneAction>
                </MessagePane>
              }
            >
              <div class={list.list}>
                <p class={parts.lead}>
                  Repositories and directories on this host. Set a default harness, base branch, or
                  worktree setup command per project.
                </p>
                <div ref={glideSettingsRows} class={list.groupCard}>
                  <Keyed each={rows()} by={(row) => row.projectId}>
                    {(row) => {
                      const tailStart = () =>
                        Math.max(row().path.lastIndexOf("/", row().path.lastIndexOf("/") - 1), 0);
                      return (
                        <button
                          type="button"
                          class={list.row}
                          data-project-row={row().projectId}
                          data-tooltip={row().rootPath}
                          data-tooltip-overflow={row().rootPath === row().path ? "true" : undefined}
                          onClick={() => {
                            saveListScroll();
                            const ids = rows().map((entry) => entry.projectId);
                            editNeighborId = pickNeighbor(ids, ids.indexOf(row().projectId));
                            setView({ kind: "edit", projectId: row().projectId });
                          }}
                        >
                          <LocationKindIcon
                            kind={projectLocationKind(row().isGit)}
                            size={18}
                            class={list.icon}
                          />
                          <span class={list.body}>
                            <span class={list.title}>{row().name}</span>
                            <span class={`${list.subtitle} ${styles.rowPath}`}>
                              <span class={styles.rowPathHead}>
                                {row().path.slice(0, tailStart())}
                              </span>
                              <span class={styles.rowPathTail}>
                                {row().path.slice(tailStart())}
                              </span>
                            </span>
                          </span>
                          <ChevronRight
                            size={15}
                            strokeWidth={1.85}
                            class={list.chevron}
                            aria-hidden="true"
                          />
                        </button>
                      );
                    }}
                  </Keyed>
                </div>
                <Show when={system()?.mainCheckoutAutoUpdate()}>
                  {(autoUpdate) => (
                    <>
                      <SectionHeader as="h3">Git</SectionHeader>
                      <div class={list.groupCard}>
                        <div class={list.row}>
                          <div class={list.body}>
                            <span class={list.title}>Keep main checkout up to date</span>
                            <span class={list.subtitle}>
                              Fast-forwards clean, idle main checkouts after fetch
                            </span>
                          </div>
                          <Toggle
                            checked={
                              system()!.pendingMainCheckoutAutoUpdate() ?? autoUpdate().enabled
                            }
                            aria-label="Keep main checkout up to date"
                            disabled={
                              system()!.pendingMainCheckoutAutoUpdate() !== null || !props.connected
                            }
                            onChange={() => void system()!.toggleMainCheckoutAutoUpdate()}
                          />
                        </div>
                      </div>
                    </>
                  )}
                </Show>
              </div>
            </Show>
          </SettingsScroll>
        </div>
      </Match>
    </Switch>
  );
}

export default function ProjectsSettings(props: ProjectsSettingsProps) {
  return (
    <Show when={props.client} keyed fallback={<MessagePane title="Not connected" />}>
      {(client) => <ProjectsView {...props} host={client.projects} />}
    </Show>
  );
}
