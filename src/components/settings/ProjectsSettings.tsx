import Star from "@lucide/solid/icons/star";
import type { ProjectLocationMode } from "@ren/protocol/ren/sidebar";
import { AccountTag, LocationKindIcon } from "../shared/EntityTags";
import { ModelIcon } from "../shared/BrandIcons";
import { Tabs } from "../ui/Tabs";
import { createMemo, lazy, Match, merge, Show, Switch, untrack } from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import FolderGit2 from "@lucide/solid/icons/folder-git-2";
import Plus from "@lucide/solid/icons/plus";
import type { ProjectsHost } from "../../lib/daemon/daemon";
import type { AccessorValues } from "../../lib/interaction/reactive";
import { resolveModelBrand } from "../../lib/harnesses/models";
import { i18n, t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { projectLocationKind } from "../../lib/locations/location";
import { attachTextareaFade } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import {
  buildProjectDefaultOptions,
  describeRemoval,
  type ProjectDefaultOption,
  type ProjectRow,
} from "../../lib/settings/projectSettings";
import {
  createProjectEditorController,
  createProjectsViewController,
} from "../../lib/settings/projectsSettingsController";
import { ArmedButton } from "../ui/ArmedButton";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import formControls from "../ui/FormControls.module.css";
import { LazyBoundary } from "../shared/LazyBoundary";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { SectionHeader } from "../ui/SectionHeader";
import { Select } from "../ui/Select";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner } from "../ui/Notice";
import { MessagePane, PaneAction } from "../ui/EmptyPane";
import { Switch as Toggle } from "../ui/Switch";
import type { AdminSettingsProps, ProjectDefaults } from "./SettingsDialog";
import { HeaderAddButton, HostBanner, OfflinePane, SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import { glideSettingsRowsRef } from "./settingsGlide";
import styles from "./ProjectsSettings.module.css";

const LocationFormView = lazy(() => import("../shared/LocationFormView"));

type EditorOptions = Parameters<typeof createProjectEditorController>[0];

interface ProjectInputs extends AccessorValues<
  EditorOptions,
  "defaults" | "harnessCatalog" | "profiles" | "alternateAccounts"
> {
  onNewProfile: () => void;
}

interface ProjectsSettingsProps extends AdminSettingsProps, ProjectInputs {
  allowBrowse?: boolean;
  isMobile: boolean;
  onRequestDialogClose: () => void;
}

interface ProjectEditorProps
  extends
    ProjectInputs,
    Pick<AdminSettingsProps, "connected" | "onRegisterCloseGuard">,
    Pick<EditorOptions, "host" | "onDone" | "onDiscardClose"> {
  row: ProjectRow;
}

function ProjectEditor(props: ProjectEditorProps) {
  const defaults = createMemo<ProjectDefaults | null>(
    (previous = null) => props.defaults ?? previous,
  );
  const connected = createMemo(() => props.connected && (!defaults() || !!props.defaults));
  const ctrl = createProjectEditorController({
    host: untrack(() => props.host),
    defaults,
    harnessCatalog: () => props.harnessCatalog,
    profiles: () => props.profiles,
    alternateAccounts: () => props.alternateAccounts,
    row: () => props.row,
    connected,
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
              {t("settings.projects.editor.displayName")}
            </label>
            <input
              ref={ctrl.setNameInputEl}
              id={`project-name-${props.row.projectId}`}
              name="project-name"
              type="text"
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
                {t("settings.projects.editor.defaultBaseBranch")}
              </label>
              <input
                ref={ctrl.setBaseInputEl}
                id={`project-base-${props.row.projectId}`}
                name="project-base-branch"
                type="text"
                class={`${formControls.input} ${parts.mono}`}
                value={ctrl.baseBranch()}
                placeholder={t("settings.projects.editor.repoDefault")}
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
        <Show when={defaults()}>
          <Show when={props.row.isGit}>
            <div class={formControls.field}>
              <span class={formControls.label} id={`default-location-${props.row.projectId}`}>
                {t("settings.projects.editor.defaultLocation")}
              </span>
              <Tabs<ProjectLocationMode>
                variant="rail"
                stretch
                aria-labelledby={`default-location-${props.row.projectId}`}
                items={[
                  { id: "worktree", label: t("locations.worktree.new") },
                  { id: "main", label: t("locations.kind.main") },
                ]}
                value={ctrl.defaultLocation()}
                disabled={!connected() || ctrl.pending() !== null}
                onChange={ctrl.setLocationEdit}
              />
            </div>
          </Show>
          <div class={formControls.field}>
            <Show
              when={ctrl.defaultMenu().length > 1}
              fallback={
                <>
                  <span class={formControls.label}>
                    {t("settings.projects.editor.defaultProfile")}
                  </span>
                  <div class={`${list.groupCard} ${styles.emptyProfiles}`}>
                    <div class={list.row}>
                      <span class={`${list.body} ${list.subtitle}`}>
                        {t("settings.profiles.emptyTitle")}
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!connected() || ctrl.pending() !== null}
                        onClick={props.onNewProfile}
                      >
                        {t("settings.profiles.newProfile")}
                      </Button>
                    </div>
                  </div>
                </>
              }
            >
              <label class={formControls.label} for={`default-profile-${props.row.projectId}`}>
                {t("settings.projects.editor.defaultProfile")}
              </label>
              <Select<ProjectDefaultOption>
                id={`default-profile-${props.row.projectId}`}
                value={ctrl.defaultProfile()?.profileId ?? ""}
                options={ctrl.defaultMenu()}
                disabled={!connected() || ctrl.pending() !== null}
                menuLabel={t("settings.projects.editor.selectDefaultProfile")}
                aria-describedby={
                  ctrl.defaultSummary() ? `default-profile-hint-${props.row.projectId}` : undefined
                }
                icon={(option) =>
                  option.profile ? (
                    <ModelIcon
                      brand={resolveModelBrand(
                        option.profile.model,
                        option.profile.harnessId,
                        ctrl.parentHarnessByAccountId(),
                      )}
                      label={option.label}
                      size={14}
                    />
                  ) : null
                }
                tag={(option) => <AccountTag label={option.accountLabel} />}
                onChange={(profileId) =>
                  ctrl.setDefaultEdit(profileId ? { kind: "profile", profileId } : null)
                }
              />
              <Show when={ctrl.defaultSummary()}>
                {(summary) => (
                  <p id={`default-profile-hint-${props.row.projectId}`} class={formControls.hint}>
                    {summary()}
                  </p>
                )}
              </Show>
            </Show>
          </div>
        </Show>
        <Show when={props.row.isGit}>
          <div class={formControls.field}>
            <label class={formControls.label} for={`setup-${props.row.projectId}`}>
              {t("settings.projects.editor.worktreeSetup")}
            </label>
            <Switch>
              <Match when={ctrl.configError()}>
                {(problem) => (
                  <ErrorBanner
                    message={problem()}
                    action={t("settings.actions.retry")}
                    disabled={!connected()}
                    onAction={() => void ctrl.loadConfig()}
                  />
                )}
              </Match>
              <Match when={true}>
                <div class={formControls.textareaFrame}>
                  <textarea
                    ref={ownedRef((el) => {
                      const fade = attachTextareaFade(el);
                      ctrl.setSetupInputEl(el, fade.update);
                      return fade.stop;
                    })}
                    id={`setup-${props.row.projectId}`}
                    name="project-worktree-setup"
                    class={`${formControls.textarea} ${parts.mono}`}
                    rows={2}
                    value={ctrl.setup()}
                    placeholder="pnpm install"
                    readonly={ctrl.savedSetup()?.editable === false}
                    disabled={ctrl.pending() !== null || ctrl.loadingConfig()}
                    aria-busy={ctrl.loadingConfig() ? "true" : undefined}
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
                    ? t("settings.projects.editor.setupHintMultiline")
                    : ctrl.savedSetup()?.kind === "string"
                      ? t("settings.projects.editor.setupHintString")
                      : t("settings.projects.editor.setupHintLines")}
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
            disabled={!connected() || ctrl.pending() !== null}
            pending={ctrl.pending() === "remove" && ctrl.slow()}
            confirm={ctrl.removal}
            armKey={props.row.projectId}
            label={t("settings.actions.remove")}
            confirmLabel={t("settings.actions.confirmRemove")}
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
          {t("common.actions.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!ctrl.dirty() || !connected() || ctrl.pending() !== null}
          pending={ctrl.pending() === "save" && ctrl.slow()}
          aria-busy={ctrl.pending() === "save" ? "true" : undefined}
        >
          {t("common.actions.save")}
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

  const projectOptions = createMemo(() => [
    { value: "", label: t("settings.fields.none") },
    ...ctrl.rows().map((row) => ({ value: row.projectId, label: row.name })),
  ]);
  const pinnedProject = createMemo(() => {
    const id = props.defaults?.defaultProjectId;
    return id && ctrl.rowById(id) ? id : "";
  });
  const choices = createMemo(() => {
    if (!props.defaults) return null;
    const options = buildProjectDefaultOptions({
      harnesses: props.harnessCatalog,
      profiles: props.profiles,
      accounts: props.alternateAccounts,
      current: null,
    });
    return new Map(options.map((option) => [option.value, option]));
  });
  const subtitle = (row: ProjectRow) => {
    const defaults = props.defaults;
    if (!defaults) return null;
    const current = defaults.profiles[row.projectId];
    if (!row.isGit && !current) return null;
    const option = choices()?.get(current?.profileId ?? "");
    const parts = [option?.label ?? t("settings.projects.default.removedProfile")];
    if (option?.accountLabel) parts.push(option.accountLabel);
    if (row.isGit)
      parts.push(
        defaults.locations[row.projectId] === "main"
          ? t("locations.kind.main")
          : t("locations.worktree.new"),
      );
    return i18n().format.list(parts, { type: "unit", style: "short" });
  };

  useTrailRoot({
    action: () => (
      <Show when={ctrl.rows().length > 0}>
        <HeaderAddButton
          label={t("settings.projects.addProject")}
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
        <LazyBoundary
          title={t("composer.location.formLoadError")}
          label={t("composer.location.loadingForm")}
        >
          <LocationFormView
            flow={ctrl.flow}
            surface="settings"
            allowBrowse={props.allowBrowse}
            remote={props.allowBrowse === false}
          />
        </LazyBoundary>
      </Match>
      <Match when={ctrl.editingId()} keyed>
        {(projectId) => {
          const initial = untrack(() => ctrl.rowById(projectId));
          if (!initial) return null;
          return (
            <ProjectEditor
              host={host}
              defaults={props.defaults}
              harnessCatalog={props.harnessCatalog}
              profiles={props.profiles}
              onNewProfile={props.onNewProfile}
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
                  title={t("settings.projects.emptyTitle")}
                  detail={t("settings.projects.emptyDetail")}
                >
                  <PaneAction
                    primary
                    data-add-project
                    disabled={!props.connected}
                    onClick={ctrl.openAdd}
                  >
                    <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                    {t("settings.projects.addProject")}
                  </PaneAction>
                </MessagePane>
              }
            >
              <div class={list.list}>
                <Show when={props.defaults}>
                  {(defaults) => (
                    <>
                      <SectionHeader as="h3">
                        {t("settings.projects.section.newThreads")}
                      </SectionHeader>
                      <div class={list.groupCard}>
                        <div class={`${list.row} ${parts.selectRow}`}>
                          <div class={list.body}>
                            <label for="default-project" class={list.title}>
                              {t("settings.projects.defaultProject")}
                            </label>
                          </div>
                          <Select
                            id="default-project"
                            class={parts.rowSelect}
                            options={projectOptions()}
                            value={pinnedProject()}
                            disabled={!props.connected}
                            menuLabel={t("settings.projects.defaultProject")}
                            onChange={(value) => defaults().setDefaultProject(value || null)}
                          />
                        </div>
                      </div>
                      <SectionHeader as="h3">{t("settings.nav.projects")}</SectionHeader>
                    </>
                  )}
                </Show>
                <div ref={glideSettingsRowsRef()} class={list.groupCard}>
                  <Keyed each={ctrl.rows()} by={(row) => row.projectId}>
                    {(row) => {
                      const summary = createMemo(() => subtitle(row()));
                      return (
                        <BaseButton
                          class={list.row}
                          data-project-row={row().projectId}
                          data-tooltip={summary() ? row().path : undefined}
                          data-tooltip-no-warm="true"
                          data-tooltip-overflow-text={summary() ? row().name : undefined}
                          onClick={() => ctrl.openEdit(row().projectId)}
                        >
                          <LocationKindIcon
                            kind={projectLocationKind(row().isGit)}
                            size={18}
                            class={list.icon}
                          />
                          <span class={list.body}>
                            <span class={styles.projectName}>
                              <span
                                class={list.title}
                                data-tooltip={summary() ? undefined : row().name}
                                data-tooltip-overflow="true"
                              >
                                <bdi>{row().name}</bdi>
                              </span>
                              <Show when={row().projectId === pinnedProject()}>
                                <Star
                                  size={13}
                                  strokeWidth={1.85}
                                  fill="currentColor"
                                  class={styles.star ?? ""}
                                  aria-label={t("settings.projects.defaultProject")}
                                  role="img"
                                />
                              </Show>
                            </span>
                            <Show
                              when={summary()}
                              fallback={
                                <MiddleTruncate
                                  text={row().path}
                                  tooltip
                                  class={`${list.subtitle} ${styles.rowPath}`}
                                />
                              }
                            >
                              {(text) => <span class={list.subtitle}>{text()}</span>}
                            </Show>
                          </span>
                          <ChevronRight
                            size={15}
                            strokeWidth={1.85}
                            class={list.chevron ?? ""}
                            aria-hidden="true"
                          />
                        </BaseButton>
                      );
                    }}
                  </Keyed>
                </div>
                <Show when={ctrl.system()?.mainCheckoutAutoUpdate()}>
                  {(autoUpdate) => (
                    <>
                      <SectionHeader as="h3">{t("settings.projects.section.git")}</SectionHeader>
                      <div class={list.groupCard}>
                        <div class={list.row}>
                          <div class={list.body}>
                            <span class={list.title}>
                              {t("settings.projects.mainCheckoutUpdate.title")}
                            </span>
                            <span id="settings-main-checkout-update-desc" class={list.subtitle}>
                              {t("settings.projects.mainCheckoutUpdate.subtitle")}
                            </span>
                          </div>
                          <Toggle
                            checked={
                              ctrl.system()?.pendingMainCheckoutAutoUpdate() ?? autoUpdate().enabled
                            }
                            aria-label={t("settings.projects.mainCheckoutUpdate.title")}
                            aria-describedby="settings-main-checkout-update-desc"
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
    <Show when={props.client} fallback={<OfflinePane />}>
      {(client) => {
        const host = merge(() => client().projects);
        return <ProjectsView {...props} host={host} />;
      }}
    </Show>
  );
}
