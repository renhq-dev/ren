import { createMemo, createSignal, Match, Show, Switch, type JSX } from "solid-js";
import GitBranch from "lucide-solid/icons/git-branch";
import Plus from "lucide-solid/icons/plus";
import { Keyed } from "../../lib/keyed";
import {
  locationFormTitle,
  type LocationField,
  type LocationFlow,
  type ProjectSource,
} from "../../lib/locations/locationFlow";
import { shortRefName } from "../../lib/git/gitHistory";
import { shortDisplayPath } from "../../lib/locations/locationCatalog";
import type { NewWorktreeMode } from "../../lib/locations/worktreeOptions";
import { canPickLocalDirectory, pickLocalDirectory } from "../../lib/platform/platform";
import { parseGithubRepo, type CloneProtocol } from "../../lib/locations/projectOnboarding";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { LocationKind } from "../../lib/locations/location";
import { createDelayedPending } from "../../lib/pending";
import { Button } from "./Button";
import { DialogFooter } from "./DialogFooter";
import { useTrailStep } from "./DialogTrail";
import formControls from "./FormControls.module.css";
import rows from "./MenuRows.module.css";
import { attachMenuGlide } from "./menuGlide";
import { ErrorBanner, InlineEmpty, InlineLoading } from "./States";
import { Tabs, type TabItem } from "./Tabs";
import { LocationKindIcon } from "./LocationKindIcon";
import styles from "./LocationFormView.module.css";

interface LocationFormViewProps {
  flow: LocationFlow;
  surface?: "picker" | "settings" | "dialog";
  allowBrowse?: boolean;
  ref?: (el: HTMLFormElement) => void;
}

const WORKTREE_MODES: readonly TabItem<NewWorktreeMode>[] = [
  { id: "branch-off", label: "New branch" },
  { id: "checkout-branch", label: "Existing branch" },
  { id: "checkout-pr", label: "Pull request" },
];

const PROJECT_SOURCES: readonly TabItem<ProjectSource>[] = [
  { id: "directory", label: "Local path" },
  { id: "github", label: "Clone GitHub" },
  { id: "create", label: "New directory" },
];

const PROTOCOLS: readonly TabItem<CloneProtocol>[] = [
  { id: "https", label: "HTTPS" },
  { id: "ssh", label: "SSH" },
];

function Rail<T extends string>(props: {
  label: string;
  tabs: readonly TabItem<T>[];
  value: T;
  disabled?: boolean;
  class?: string;
  onChange: (id: T) => void;
}) {
  return (
    <Tabs
      variant="rail"
      size="sm"
      stretch
      role="radiogroup"
      class={props.class ?? styles.rail}
      aria-label={props.label}
      items={props.tabs}
      value={props.value}
      disabled={props.disabled}
      onChange={(id) => props.onChange(id)}
    />
  );
}

function LocationFormView(props: LocationFormViewProps) {
  const { flow } = props;
  const view = flow.formView;
  const form = flow.shownForm;
  const repoProtocol = createMemo(() => parseGithubRepo(form().repository)?.protocol ?? null);
  const inSettings = () => props.surface === "settings";
  const canBrowse = () => props.allowBrowse !== false && canPickLocalDirectory();
  const [browsing, setBrowsing] = createSignal(false);

  useTrailStep({
    when: inSettings,
    label: () => locationFormTitle(view()),
    back: () => flow.back(),
    busy: flow.busy,
  });

  const action = () => {
    const { kind } = view();
    if (kind === "worktree") return "Use";
    if (kind === "base") return "Save";
    const { source } = form();
    return source === "github" ? "Clone" : source === "create" ? "Create" : "Add";
  };

  const busySlow = createDelayedPending(flow.shownBusy);

  const pathCheck = () => (view().kind === "add" ? flow.shownPathCheck() : null);
  const addRow = createMemo(() => {
    const check = pathCheck();
    return check?.kind === "directory" ? check : null;
  });
  const listed = createMemo(() => {
    const row = addRow();
    const items = flow.shownSuggestions.items();
    if (!row) return items;
    const target = shortDisplayPath(row.path);
    return items.filter((item) => shortDisplayPath(item.value) !== target);
  });

  const suggestionNoun = () => {
    if (view().kind !== "add") return "branches";
    return flow.shownSuggestionField() === "repository" ? "repositories" : "directories";
  };

  const suggestionKind = (): LocationKind | null => {
    if (view().kind !== "add") return null;
    return flow.shownSuggestionField() === "repository" ? "main" : "directory";
  };

  const browse = async (button: HTMLButtonElement) => {
    if (browsing()) return;
    setBrowsing(true);
    const picked = await pickLocalDirectory().finally(() => setBrowsing(false));
    if (picked === null || flow.busy() || flow.form().source !== "directory") return;
    flow.setField("path");
    flow.patch({ path: picked });
    const input = button.parentElement?.querySelector<HTMLInputElement>('[data-field="path"]');
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(picked.length, picked.length);
  };

  const field = (
    name: LocationField,
    label: string,
    placeholder: () => string,
    attrs: JSX.InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <label class={styles.field}>
      <span class={styles.fieldLabel}>{label}</span>
      <input
        {...attrs}
        name={name}
        data-field={name}
        class={formControls.input}
        placeholder={placeholder()}
        value={form()[name]}
        disabled={flow.shownBusy()}
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck={false}
        onFocus={() => flow.setField(name)}
        onInput={(e) => flow.patch({ [name]: e.currentTarget.value })}
      />
    </label>
  );

  const pathField = () => {
    const input = field("path", "Path", () => "~/Developer/project");
    if (!canBrowse()) return input;
    return (
      <div class={styles.browseRow}>
        {input}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={flow.shownBusy() || browsing()}
          onClick={(e) => void browse(e.currentTarget)}
        >
          Browse…
        </Button>
      </div>
    );
  };

  return (
    <form
      ref={props.ref}
      class={styles.view}
      data-surface={props.surface ?? "picker"}
      data-view={view().kind}
      onSubmit={(e) => {
        e.preventDefault();
        flow.submit();
      }}
    >
      <div
        ref={(el) => {
          attachScrollFade(el);
        }}
        class={styles.body}
      >
        <Switch>
          <Match when={view().kind === "worktree"}>
            <Rail
              label="Branch source"
              tabs={WORKTREE_MODES}
              value={form().mode}
              onChange={(mode) => flow.patch({ mode })}
            />
            <Switch>
              <Match when={form().mode === "branch-off"}>
                {field("branchName", "Name", () => "Automatic")}
                {field("baseBranch", "From", () => flow.inheritedBase() || "Default branch")}
              </Match>
              <Match when={form().mode === "checkout-branch"}>
                {field("branch", "Branch", () => "Branch name")}
              </Match>
              <Match when={form().mode === "checkout-pr"}>
                {field("prNumber", "Number", () => "123", { inputmode: "numeric" })}
              </Match>
            </Switch>
          </Match>
          <Match when={view().kind === "base"}>
            {field("baseRef", "Base", () => shortRefName(flow.currentBase()) || "Branch name")}
          </Match>
          <Match when={view().kind === "add"}>
            <Rail
              label="Project source"
              tabs={PROJECT_SOURCES}
              value={form().source}
              disabled={flow.shownBusy()}
              onChange={(source) => flow.patch({ source })}
            />
            <Switch fallback={pathField()}>
              <Match when={form().source === "github"}>
                {field("repository", "Repository", () => "owner/repo or GitHub URL")}
                {field("targetDirectory", "Into", () => "~/Developer")}
                <div class={styles.field}>
                  <span class={styles.fieldLabel}>Protocol</span>
                  <Rail
                    class={styles.fieldRail}
                    label="Clone protocol"
                    tabs={PROTOCOLS}
                    value={repoProtocol() ?? form().protocol}
                    disabled={flow.shownBusy() || repoProtocol() !== null}
                    onChange={(protocol) => flow.patch({ protocol })}
                  />
                </div>
              </Match>
              <Match when={form().source === "create"}>
                {field("directoryName", "Name", () => "new-project")}
                {field("parentDirectory", "In", () => "~/Developer")}
              </Match>
            </Switch>
          </Match>
        </Switch>

        <Show when={flow.shownError()}>
          <div
            ref={(el) => {
              requestAnimationFrame(() => el.scrollIntoView({ block: "nearest" }));
            }}
            class={styles.error}
          >
            <ErrorBanner message={flow.shownError()} onDismiss={flow.dismissError} />
          </div>
        </Show>

        <Show when={!flow.shownBusy() && flow.shownSuggestions.error()}>
          <div class={styles.error}>
            <ErrorBanner
              message={flow.shownSuggestions.error()}
              action="Retry"
              disabled={!flow.connected()}
              onAction={flow.shownSuggestions.retry}
            />
          </div>
        </Show>

        <div class={styles.suggestions}>
          <Show when={!flow.shownBusy() && !addRow() && listed().length === 0}>
            <Switch>
              <Match
                when={
                  flow.shownSuggestions.status() === "loading" || pathCheck()?.kind === "pending"
                }
              >
                <InlineLoading label={`Loading ${suggestionNoun()}`} />
              </Match>
              <Match when={pathCheck()?.kind === "missing" && flow.shownError()}>{null}</Match>
              <Match when={flow.shownSuggestions.status() === "ready"}>
                <InlineEmpty>
                  {pathCheck()?.kind === "missing"
                    ? "No directory at this path"
                    : `No matching ${suggestionNoun()}`}
                </InlineEmpty>
              </Match>
            </Switch>
          </Show>
          <Show when={!flow.shownBusy() && (addRow() || listed().length > 0)}>
            <div
              ref={(el) => void attachMenuGlide(el)}
              class={styles.suggestionList}
              role="listbox"
              aria-label="Suggestions"
            >
              <Show when={addRow()}>
                {(row) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected="true"
                    class={`${rows.row} ${styles.suggestion} ${rows.rowActive}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => flow.submit()}
                  >
                    <span class={`${rows.rowLeft} ${styles.suggestionLeft} ${styles.addLeft}`}>
                      <span class={styles.addIcon}>
                        <Plus size={14} strokeWidth={1.85} class={rows.rowIcon} />
                      </span>
                      <span class={styles.addText}>
                        <span class={`${rows.rowLabel} ${styles.suggestionLabel}`}>
                          Add “{row().name}”
                        </span>
                        <span class={styles.addMeta}>{row().meta}</span>
                      </span>
                    </span>
                  </button>
                )}
              </Show>
              <Keyed each={listed()} by={(item) => item.value}>
                {(item) => {
                  const isActive = () => {
                    if (addRow()) return false;
                    const value = form()[flow.shownSuggestionField()];
                    return value === item().value || value === item().label;
                  };
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-selected={isActive()}
                      class={`${rows.row} ${styles.suggestion} ${isActive() ? rows.rowActive : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => flow.pick(item())}
                    >
                      <span class={`${rows.rowLeft} ${styles.suggestionLeft}`}>
                        <Show
                          when={suggestionKind()}
                          fallback={<GitBranch size={14} strokeWidth={1.85} class={rows.rowIcon} />}
                        >
                          {(kind) => <LocationKindIcon kind={kind()} class={rows.rowIcon} />}
                        </Show>
                        <span class={`${rows.rowLabel} ${styles.suggestionLabel}`}>
                          {item().label}
                        </span>
                        <Show when={item().meta}>
                          <span class={styles.suggestionMeta}>{item().meta}</span>
                        </Show>
                      </span>
                    </button>
                  );
                }}
              </Keyed>
            </div>
          </Show>
        </div>
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={flow.shownBusy()}
          onClick={flow.back}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={flow.shownBusy() || !flow.connected()}
          pending={busySlow()}
          aria-busy={flow.shownBusy() || undefined}
        >
          {action()}
        </Button>
      </DialogFooter>
    </form>
  );
}

export default LocationFormView;
