import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import { locationHostId, newWorktreeLocation, type NewThreadCatalog } from "./locationCatalog";
import {
  parseWorktreeForm,
  worktreeFormFrom,
  type NewWorktreeForm,
  type NewWorktreeOptions,
} from "./worktreeOptions";
import type { ProjectsHost } from "../daemon/daemon";
import { OnboardingFieldError } from "../daemon/projectOnboarding";
import { shortRefName } from "./location";
import { shortDisplayPath, fileBaseName } from "../links";
import {
  describeDirectory,
  parseCloneRequest,
  parseGithubRepo,
  parseNewDirectory,
  suggestCloneDirectory,
  typedDirectoryPath,
  type CloneProtocol,
} from "./projectOnboarding";
import { locationKey, type NewThreadLocation } from "@ren/protocol/ren/sidebar";
import {
  createSuggestions,
  isSameQuery,
  type Suggestion,
  type SuggestionQuery,
} from "./suggestions";
import { reportActionFailure } from "../actionFailure";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

type PathCheck =
  | { kind: "directory"; path: string; name: string; meta: string }
  | { kind: "missing" }
  | { kind: "pending" };

export type LocationHost = Pick<
  ProjectsHost,
  | "addProject"
  | "cloneProject"
  | "createDirectory"
  | "setWorktreeBaseBranch"
  | "suggestBranches"
  | "suggestDirectories"
  | "inspectPath"
  | "searchRepositories"
>;

const hostOffline = () => Promise.reject(new Error(i18n().t("errors.common.hostOffline")));

export const offlineLocationHost: LocationHost = {
  addProject: hostOffline,
  cloneProject: hostOffline,
  createDirectory: hostOffline,
  setWorktreeBaseBranch: hostOffline,
  suggestBranches: hostOffline,
  suggestDirectories: hostOffline,
  inspectPath: hostOffline,
  searchRepositories: hostOffline,
};

export type ProjectSource = "directory" | "github" | "create";

type LocationView =
  | { kind: "list" }
  | { kind: "worktree"; projectId: string; label: string }
  | { kind: "base"; worktreeId: string; label: string }
  | { kind: "add" };

type LocationFormKind = Exclude<LocationView, { kind: "list" }>;

export function locationFormTitle(view: LocationFormKind, translator: Translator = i18n()): string {
  if (view.kind === "worktree") {
    return translator.t("locations.flow.newWorktreeIn", { label: view.label });
  }
  if (view.kind === "base") {
    return translator.t("locations.flow.baseBranchOf", { label: view.label });
  }
  return translator.t("locations.flow.addProject");
}

interface LocationForm extends NewWorktreeForm {
  baseRef: string;
  source: ProjectSource;
  path: string;
  repository: string;
  targetDirectory: string;
  protocol: CloneProtocol;
  directoryName: string;
  parentDirectory: string;
}

export type LocationField = Exclude<keyof LocationForm, "mode" | "source" | "protocol">;

export interface RetainedForm {
  read: (owner: LocationHost) => LocationForm | null;
  write: (owner: LocationHost, form: LocationForm | null) => void;
}

export function createRetainedForm(): RetainedForm {
  const kept = new WeakMap<LocationHost, LocationForm>();
  return {
    read: (owner) => kept.get(owner) ?? null,
    write: (owner, form) => {
      if (form) kept.set(owner, form);
      else kept.delete(owner);
    },
  };
}

export const retainedAddProject = createRetainedForm();

interface FormTarget {
  projects: Accessor<LocationHost>;
  catalog: Accessor<NewThreadCatalog>;
}

interface LocationFlowOptions {
  host: LocationHost | Accessor<LocationHost>;
  retainAdd?: RetainedForm | undefined;
  catalog: Accessor<NewThreadCatalog>;
  location: Accessor<NewThreadLocation | null>;
  chosenLocation: Accessor<NewThreadLocation | null>;
  worktreeOptions: Accessor<NewWorktreeOptions | null>;
  defaultBaseBranch?: ((projectId: string) => string | null) | undefined;
  connected: Accessor<boolean>;
  isOpen: Accessor<boolean>;
  onSelect: (location: NewThreadLocation, options: NewWorktreeOptions | null) => void;
  onDone: () => void;
}

const LIST: LocationView = { kind: "list" };
const ADD: LocationFormKind = { kind: "add" };

const branchSuggestion = (ref: string): Suggestion => ({ value: ref, label: shortRefName(ref) });

function createForm(
  catalog: NewThreadCatalog,
  worktree: NewWorktreeOptions | null = null,
): LocationForm {
  const parent = suggestCloneDirectory(catalog);
  return {
    ...worktreeFormFrom(worktree),
    baseRef: "",
    source: "directory",
    path: "",
    repository: "",
    targetDirectory: parent,
    protocol: "https",
    directoryName: "",
    parentDirectory: parent,
  };
}

export function createLocationFlow(options: LocationFlowOptions) {
  const getHost = (): LocationHost =>
    typeof options.host === "function" ? options.host() : options.host;
  const [view, setView] = createSignal<LocationView>(LIST);
  const inList = createMemo(() => view().kind === "list");
  const [form, setForm] = createSignal(createForm(untrack(options.catalog)));
  const [field, setField] = createSignal<LocationField>("branchName");
  const [pickedRef, setPickedRef] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [errorField, setErrorField] = createSignal<LocationField | null>(null);
  const clearError = () => {
    setError(null);
    setErrorField(null);
  };
  let disposed = false;
  let failedWhileClosed = false;
  let workToken = 0;
  onCleanup(() => {
    disposed = true;
  });

  const firstField = (kind: LocationView["kind"], value: LocationForm): LocationField => {
    if (kind === "base") return "baseRef";
    if (kind === "add") {
      if (value.source === "create") return "directoryName";
      return value.source === "github" ? "repository" : "path";
    }
    if (value.mode === "checkout-branch") return "branch";
    return value.mode === "checkout-pr" ? "prNumber" : "branchName";
  };

  let viewHost = untrack(getHost);
  const operationHost = () =>
    options.connected() && getHost() === viewHost ? viewHost : offlineLocationHost;

  const currentTarget: FormTarget = { projects: getHost, catalog: options.catalog };
  const show = (
    next: LocationView,
    worktree: NewWorktreeOptions | null = null,
    target = currentTarget,
  ) => {
    viewHost = target.projects();
    const retained = next.kind === "add" ? options.retainAdd?.read(viewHost) : null;
    const value = retained ?? createForm(target.catalog(), worktree);
    setForm(value);
    setField(firstField(next.kind, value));
    setPickedRef(null);
    clearError();
    setView(next);
  };

  createEffect(
    getHost,
    (next) => {
      if (next === viewHost) return;
      untrack(() => {
        workToken++;
        failedWhileClosed = false;
        setBusy(false);
        show(LIST);
      });
    },
    { defer: true },
  );

  const formView = createMemo<LocationFormKind>((last = ADD) => {
    const current = view();
    return current.kind === "list" ? last : current;
  });

  const currentBase = createMemo(() => {
    const current = formView();
    if (current.kind !== "base") return "";
    return options.catalog().locationById.get(current.worktreeId)?.location.baseBranch ?? "";
  });

  const suggestionField = (): LocationField => {
    const { kind } = formView();
    const { mode, source } = form();
    if (kind === "base") return "baseRef";
    if (kind === "worktree") return mode === "checkout-branch" ? "branch" : "baseBranch";
    if (source === "directory") return "path";
    if (source === "create") {
      return field() === "parentDirectory" ? "parentDirectory" : "directoryName";
    }
    return field() === "targetDirectory" ? "targetDirectory" : "repository";
  };

  const query = createMemo<SuggestionQuery | null>(
    () => {
      const current = view();
      const value = form();
      if (current.kind === "list" || !options.isOpen()) return null;
      const hostScope = options.catalog().hostId ?? "self";
      const branches = (cwd: string | undefined, text: string, exact: boolean) =>
        cwd
          ? {
              scope: `${hostScope}:${exact ? "ref" : "branch"}:${cwd}`,
              text,
              load: async () =>
                (await operationHost().suggestBranches(cwd, text, exact)).map(branchSuggestion),
            }
          : null;

      const target = suggestionField();
      const text = value[target].trim();
      if (current.kind === "base") {
        const worktree = options.catalog().locationById.get(current.worktreeId)?.location;
        return branches(worktree?.workspaceDirectory, text, true);
      }
      if (current.kind === "worktree") {
        if (value.mode === "checkout-pr") return null;
        const root = options.catalog().projectById.get(current.projectId)?.rootPath;
        return branches(root, text, false);
      }
      if (!text || target === "directoryName") return null;
      if (target !== "repository") {
        return {
          scope: `${hostScope}:directory`,
          text,
          load: async () =>
            (await operationHost().suggestDirectories(text)).map((path) => ({
              value: path,
              label: shortDisplayPath(path),
            })),
        };
      }
      if (parseGithubRepo(text)?.protocol) return null;
      return {
        scope: `${hostScope}:repository`,
        text,
        load: async () =>
          (await operationHost().searchRepositories(text)).map((repo) => ({
            value: repo.nameWithOwner,
            label: repo.nameWithOwner,
            meta: repo.description ?? undefined,
          })),
      };
    },
    { equals: isSameQuery },
  );
  const suggestions = createSuggestions(query, options.connected);

  const buildProbeQuery = (hostScope: string, targetPath: string): SuggestionQuery => ({
    scope: `${hostScope}:probe`,
    text: targetPath,
    load: async () => {
      const found = await operationHost().inspectPath(targetPath);
      if (!found.isDirectory) return [];
      return [
        { value: targetPath, label: fileBaseName(targetPath), meta: describeDirectory(found) },
      ];
    },
  });

  const probeQuery = createMemo<SuggestionQuery | null>(
    () => {
      if (view().kind !== "add" || !options.isOpen() || form().source !== "directory") return null;
      const targetPath = typedDirectoryPath(form().path);
      if (!targetPath) return null;
      return buildProbeQuery(options.catalog().hostId ?? "self", targetPath);
    },
    { equals: isSameQuery },
  );
  const probe = createSuggestions(probeQuery, options.connected);
  const pathCheck = createMemo<PathCheck | null>(() => {
    if (!probeQuery()) return null;
    const status = probe.status();
    if (status === "loading") return { kind: "pending" };
    if (status !== "ready") return null;
    const found = probe.items().at(0);
    if (!found) return { kind: "missing" };
    return { kind: "directory", path: found.value, name: found.label, meta: found.meta ?? "" };
  });

  const settled = () => inList() || !options.isOpen();
  const retain = <T>(read: Accessor<T>) =>
    createMemo<T>((last = untrack(read)) => (settled() ? last : read()));
  const shownForm = retain(form);
  const shownError = retain(error);
  const shownErrorField = retain(errorField);
  const shownBusy = retain(busy);
  const shownSuggestionField = retain(() => suggestionField());
  const shownPathCheck = retain(pathCheck);
  const shownSuggestions = {
    items: retain(suggestions.items),
    status: retain(suggestions.status),
    error: retain(suggestions.error),
    retry: suggestions.retry,
  };

  const patch = (next: Partial<LocationForm>) => {
    const value = setForm((prev) => ({ ...prev, ...next }));
    clearError();
    if (next.baseRef !== undefined) setPickedRef(null);
    if (next.mode || next.source) setField(firstField(formView().kind, value));
    if (view().kind === "add") options.retainAdd?.write(viewHost, value);
  };

  const pick = (item: Suggestion) => {
    const target = suggestionField();
    patch({ [target]: target === "baseRef" ? item.label : item.value });
    if (target === "baseRef") setPickedRef(item.value);
  };

  const chosenKey = () => {
    const location = options.chosenLocation();
    return location ? locationKey(location) : "";
  };

  const run = async (failure: string, task: (live: () => boolean) => Promise<void>) => {
    if (busy()) return;
    const token = workToken;
    const live = () => !disposed && token === workToken && viewHost === getHost();
    setBusy(true);
    clearError();
    try {
      await task(live);
    } catch (err) {
      const unseen = !live() || !options.isOpen();
      if (unseen) {
        reportActionFailure(
          i18n().t("locations.flow.error.withDetail", { action: failure, detail: errorText(err) }),
        );
      }
      if (!live()) return;
      failedWhileClosed = unseen;
      setError(errorText(err));
      setErrorField(err instanceof OnboardingFieldError ? err.field : null);
    } finally {
      if (live()) setBusy(false);
    }
  };

  const addLocation = (host: LocationHost) => {
    const value = form();
    const before = chosenKey();
    const active = i18n();
    const failure =
      value.source === "directory"
        ? active.t("locations.flow.error.addProject")
        : value.source === "create"
          ? active.t("locations.flow.error.createDirectory")
          : active.t("locations.flow.error.cloneRepository");
    return run(failure, async (live) => {
      const location = await (value.source === "directory"
        ? host.addProject(value.path)
        : value.source === "create"
          ? host.createDirectory(parseNewDirectory(value))
          : host.cloneProject(parseCloneRequest(value)));
      if (options.retainAdd?.read(host) === value) options.retainAdd.write(host, null);
      if (!live()) return;
      show(LIST);
      if (chosenKey() !== before) return;
      options.onSelect(location, null);
      if (options.isOpen()) options.onDone();
    });
  };

  const saveBase = (host: LocationHost, worktreeId: string) => {
    const ref = pickedRef() ?? form().baseRef.trim();
    const existingBase = currentBase();
    return run(i18n().t("locations.flow.error.saveBaseBranch"), async (live) => {
      if (ref !== existingBase) await host.setWorktreeBaseBranch(worktreeId, ref);
      if (live()) show(LIST);
    });
  };

  const submit = () => {
    const current = view();
    if (busy() || current.kind === "list") return;
    const host = operationHost();
    if (host === offlineLocationHost) return;
    if (current.kind === "add") {
      void addLocation(host);
      return;
    }
    if (current.kind === "base") {
      void saveBase(host, current.worktreeId);
      return;
    }
    const parsed = parseWorktreeForm(form());
    if (parsed.error !== null) {
      setError(parsed.error);
      setErrorField(null);
      return;
    }
    options.onSelect(newWorktreeLocation(current, options.catalog().hostId), parsed.options);
    options.onDone();
  };

  return {
    view,
    inList,
    formView,
    form,
    shownForm,
    field,
    setField,
    shownSuggestionField,
    shownPathCheck,
    busy,
    shownBusy,
    connected: options.connected,
    error,
    shownError,
    shownErrorField,
    dismissError: () => clearError(),
    suggestions,
    shownSuggestions,
    currentBase,
    inheritedBase: () => {
      const current = formView();
      return current.kind === "worktree"
        ? (options.defaultBaseBranch?.(current.projectId) ?? "")
        : "";
    },
    openWorktree: (projectId: string, label: string, target = currentTarget) => {
      const location = options.location();
      const isCurrent =
        location?.kind === "worktree" &&
        location.projectId === projectId &&
        locationHostId(location) === (target.catalog().hostId ?? null);
      show(
        { kind: "worktree", projectId, label },
        isCurrent ? options.worktreeOptions() : null,
        target,
      );
    },
    openBase: (worktreeId: string, label: string, target = currentTarget) =>
      show({ kind: "base", worktreeId, label }, null, target),
    openAdd: (target = currentTarget) => show(ADD, null, target),
    back: () => {
      if (busy()) return;
      if (view().kind === "add") options.retainAdd?.write(viewHost, null);
      show(LIST);
    },
    reopen: () => {
      if (!busy() && !failedWhileClosed) show(LIST);
      failedWhileClosed = false;
    },
    patch,
    pick,
    submit,
  };
}

export type LocationFlow = ReturnType<typeof createLocationFlow>;
