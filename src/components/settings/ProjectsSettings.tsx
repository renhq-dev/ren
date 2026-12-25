import { Match, Show, Switch, untrack } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import FolderGit2 from "lucide-solid/icons/folder-git-2";
import Plus from "lucide-solid/icons/plus";
import type { ProjectsHost } from "../../lib/daemon/daemon";
import { resolveHarnessIdentity, type AlternateAccount } from "../../lib/harnesses/harnessAccounts";
import {
  resolveHarnessBrand,
  resolveModelBrand,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import type { Profile } from "../../lib/harnesses/profiles";
import { Keyed } from "../../lib/keyed";
import { projectLocationKind } from "../../lib/locations/location";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import {
  decodeProjectDefault,
  describeRemoval,
  encodeProjectDefault,
  type ProjectDefaultOption,
  type ProjectRow,
} from "../../lib/settings/projectSettings";
import {
  createProjectEditorController,
  createProjectsViewController,
} from "../../lib/settings/projectsSettingsController";
import type { RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { AccountTag } from "../ui/AccountTag";
import { ArmedButton } from "../ui/ArmedButton";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import formControls from "../ui/FormControls.module.css";
import { HarnessIcon } from "../ui/HarnessIcon";
import LocationFormView from "../ui/LocationFormView";
import { LocationKindIcon } from "../ui/LocationKindIcon";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { ModelIcon } from "../ui/ModelIcon";
import { SectionHeader } from "../ui/SectionHeader";
import { Select } from "../ui/Select";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner, MessagePane, PaneAction } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import type { AdminSettingsProps, ProjectDefaults } from "./SettingsDialog";
import { HeaderAddButton, HostBanner, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { glideSettingsRows } from "./settingsGlide";
import styles from "./ProjectsSettings.module.css";

interface ProjectsSettingsProps extends AdminSettingsProps {
  defaults: ProjectDefaults;
  harnessCatalog: readonly HarnessCatalogEntry[];
  profiles: readonly Profile[];
  alternateAccounts: readonly AlternateAccount[];
  allowBrowse?: boolean;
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
  const ctrl = createProjectEditorController({
    host: untrack(() => props.host),
    defaults: () => props.defaults,
    harnessCatalog: () => props.harnessCatalog,
    profiles: () => props.profiles,
    alternateAccounts: () => props.alternateAccounts,
    row: () => props.row,
    connected: () => props.connected,
    onDone: () => props.onDone(),
    onDiscardClose: () => props.onDiscardClose(),
    registerCloseGuard: (guard) => props.onRegisterCloseGuard(guard),
  });

  useTrailStep({
    label: () => props.row.name,
    back: ctrl.leaving.back,
    busy: () => ctrl.pending() !== null,
    confirming: ctrl.leaving.confirming,
  });

  return (
    <form
      class={parts.view}
      onSubmit={(e) => {
        e.preventDefault();
        void ctrl.save();
      }}
    >
      <ErrorBanner class={parts.banner} message={ctrl.error()} onDismiss={ctrl.clearError} />
      <SettingsScroll class={parts.form}>
        <p
          class={`${styles.editorPath} ${parts.mono}`}
          data-project-path
          data-selectable="true"
          translate="no"
        >
          {props.row.path}
        </p>
        <div class={props.row.isGit ? formControls.gridTwo : undefined}>
          <div class={formControls.field}>
            <label class={formControls.label} for={`project-name-${props.row.projectId}`}>
              Display name
            </label>
            <input
              ref={ctrl.setNameInputEl}
              id={`project-name-${props.row.projectId}`}
              class={formControls.input}
              value={ctrl.name()}
              placeholder={props.row.name}
              disabled={ctrl.pending() !== null}
              aria-invalid={ctrl.nameError() ? "true" : undefined}
              aria-describedby={
                ctrl.nameError() ? `project-name-${props.row.projectId}-error` : undefined
              }
              autocomplete="off"
              spellcheck="false"
              enterkeyhint="done"
              onInput={(e) => ctrl.onNameInput(e.currentTarget.value)}
            />
            <Show when={ctrl.nameError()}>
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
                ref={ctrl.setBaseInputEl}
                id={`project-base-${props.row.projectId}`}
                class={`${formControls.input} ${parts.mono}`}
                value={ctrl.baseBranch()}
                placeholder="Repository default"
                disabled={ctrl.pending() !== null}
                aria-invalid={ctrl.baseError() ? "true" : undefined}
                aria-describedby={
                  ctrl.baseError() ? `project-base-${props.row.projectId}-error` : undefined
                }
                autocomplete="off"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                enterkeyhint="done"
                onInput={(e) => ctrl.onBaseInput(e.currentTarget.value)}
              />
              <Show when={ctrl.baseError()}>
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
            value={encodeProjectDefault(ctrl.defaultHarness())}
            options={ctrl.defaultMenu().options}
            groups={ctrl.defaultMenu().groups}
            disabled={ctrl.pending() !== null}
            menuLabel="Select default harness"
            icon={(option) =>
              option.kind === "profile" ? (
                <ModelIcon
                  brand={resolveModelBrand(
                    option.model,
                    option.harnessId,
                    ctrl.parentHarnessByAccountId(),
                  )}
                  label={option.label}
                  size={14}
                />
              ) : option.kind === "harness" ? (
                <HarnessIcon
                  brand={resolveHarnessBrand(option.harnessId, ctrl.parentHarnessByAccountId())}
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
            onChange={(value) => ctrl.setDefaultEdit(decodeProjectDefault(value))}
          />
        </div>
        <Show when={props.row.isGit}>
          <div class={formControls.field}>
            <label class={formControls.label} for={`setup-${props.row.projectId}`}>
              Worktree setup command
            </label>
            <Switch>
              <Match when={ctrl.configError()}>
                {(problem) => (
                  <ErrorBanner
                    message={problem()}
                    action="Retry"
                    disabled={!props.connected}
                    onAction={() => void ctrl.loadConfig()}
                  />
                )}
              </Match>
              <Match when={true}>
                <div class={formControls.textareaFrame}>
                  <textarea
                    ref={(el) => {
                      const fade = attachScrollFade(el, {
                        size: SCROLL_FADE_SM,
                        observeMutations: false,
                        framedFocus: true,
                      });
                      ctrl.setSetupInputEl(el, () => fade.update());
                    }}
                    id={`setup-${props.row.projectId}`}
                    class={`${formControls.textarea} ${parts.mono}`}
                    rows={2}
                    value={ctrl.setup()}
                    placeholder="pnpm install"
                    readOnly={ctrl.savedSetup()?.editable === false}
                    disabled={ctrl.pending() !== null || ctrl.loadingConfig()}
                    aria-busy={ctrl.loadingConfig() || undefined}
                    aria-invalid={ctrl.setupError() ? "true" : undefined}
                    aria-describedby={
                      ctrl.setupError()
                        ? `setup-${props.row.projectId}-error setup-${props.row.projectId}-hint`
                        : `setup-${props.row.projectId}-hint`
                    }
                    autocomplete="off"
                    autocapitalize="off"
                    autocorrect="off"
                    spellcheck="false"
                    onInput={(e) => ctrl.onSetupInput(e.currentTarget.value)}
                  />
                </div>
                <Show when={ctrl.setupError()}>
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
                  {ctrl.savedSetup()?.editable === false
                    ? "Some steps span several lines, so edit them in ren.json."
                    : ctrl.savedSetup()?.kind === "string"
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
          ctrl.removal.isArmed()
            ? describeRemoval({ threads: ctrl.threadCount(), isGit: props.row.isGit })
            : null
        }
        confirm={ctrl.leaving.confirm()}
        start={
          <ArmedButton
            ref={ctrl.setRemoveEl}
            disabled={!props.connected || ctrl.pending() !== null}
            pending={ctrl.pending() === "remove" && ctrl.slow()}
            confirm={ctrl.removal}
            armKey={props.row.projectId}
            label="Remove"
            confirmLabel="Confirm remove"
            acting={ctrl.pending() === "remove"}
          />
        }
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={ctrl.pending() !== null}
          onClick={ctrl.leaving.back}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!ctrl.dirty() || !props.connected || ctrl.pending() !== null}
          pending={ctrl.pending() === "save" && ctrl.slow()}
          aria-busy={ctrl.pending() === "save" || undefined}
        >
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

function ProjectsView(props: ProjectsSettingsProps & { host: ProjectsHost }) {
  const host = untrack(() => props.host);
  const ctrl = createProjectsViewController({
    host,
    client: () => props.client,
    connected: () => props.connected,
    registerCloseGuard: (guard) => props.onRegisterCloseGuard(guard),
  });

  useTrailRoot({
    action: () => (
      <Show when={ctrl.rows().length > 0}>
        <HeaderAddButton
          label="Add project"
          isMobile={props.isMobile}
          data-add-project
          disabled={!props.connected}
          onClick={ctrl.openAdd}
        />
      </Show>
    ),
  });

  return (
    <Switch>
      <Match when={ctrl.view().kind === "add"}>
        <LocationFormView flow={ctrl.flow} surface="settings" allowBrowse={props.allowBrowse} />
      </Match>
      <Match when={ctrl.editingId()} keyed>
        {(projectId) => {
          const initial = ctrl.rowById(projectId);
          if (!initial) return null;
          return (
            <ProjectEditor
              host={host}
              defaults={props.defaults}
              harnessCatalog={props.harnessCatalog}
              profiles={props.profiles}
              alternateAccounts={props.alternateAccounts}
              row={ctrl.rowById(projectId) ?? initial}
              connected={props.connected}
              onDone={() => ctrl.finishEdit(projectId)}
              onDiscardClose={props.onRequestDialogClose}
              onRegisterCloseGuard={ctrl.registerChildGuard}
            />
          );
        }}
      </Match>
      <Match when={true}>
        <div ref={ctrl.setListEl} class={parts.view}>
          <HostBanner
            store={ctrl.system()}
            connected={props.connected}
            sources={["config"]}
            onRetry={() => void ctrl.system()?.loadConfig()}
          />
          <SettingsScroll ref={ctrl.setListScrollEl}>
            <Show
              when={ctrl.rows().length > 0}
              fallback={
                <MessagePane
                  icon={<FolderGit2 size={18} strokeWidth={1.85} aria-hidden="true" />}
                  title="No projects yet"
                  detail="Add a local path, clone from GitHub, or start a new directory."
                >
                  <PaneAction
                    primary
                    data-add-project
                    disabled={!props.connected}
                    onClick={ctrl.openAdd}
                  >
                    <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                    Add project
                  </PaneAction>
                </MessagePane>
              }
            >
              <div class={list.list}>
                <p class={parts.lead}>
                  Registered repositories and directories. Set a default harness, base branch, or
                  worktree setup command per project.
                </p>
                <div ref={glideSettingsRows} class={list.groupCard}>
                  <Keyed each={ctrl.rows()} by={(row) => row.projectId}>
                    {(row) => (
                      <BaseButton
                        class={list.row}
                        data-project-row={row().projectId}
                        onClick={() => ctrl.openEdit(row().projectId)}
                      >
                        <LocationKindIcon
                          kind={projectLocationKind(row().isGit)}
                          size={18}
                          class={list.icon}
                        />
                        <span class={list.body}>
                          <span
                            class={list.title}
                            data-tooltip={row().name}
                            data-tooltip-overflow="true"
                          >
                            {row().name}
                          </span>
                          <MiddleTruncate
                            text={row().path}
                            tooltip
                            class={`${list.subtitle} ${styles.rowPath}`}
                          />
                        </span>
                        <ChevronRight
                          size={15}
                          strokeWidth={1.85}
                          class={list.chevron ?? ""}
                          aria-hidden="true"
                        />
                      </BaseButton>
                    )}
                  </Keyed>
                </div>
                <Show when={ctrl.system()?.mainCheckoutAutoUpdate()}>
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
                              ctrl.system()?.pendingMainCheckoutAutoUpdate() ?? autoUpdate().enabled
                            }
                            aria-label="Keep main checkout up to date"
                            disabled={
                              ctrl.system()?.pendingMainCheckoutAutoUpdate() !== null ||
                              !props.connected
                            }
                            onChange={() => void ctrl.system()?.toggleMainCheckoutAutoUpdate()}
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
