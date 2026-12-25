import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Match,
  on,
  Show,
  Switch,
  untrack,
  type JSX,
} from "solid-js";
import GitBranch from "lucide-solid/icons/git-branch";
import Plus from "lucide-solid/icons/plus";
import { Keyed } from "../../lib/keyed";
import {
  locationFormTitle,
  type LocationField,
  type LocationFlow,
  type ProjectSource,
} from "../../lib/locations/locationFlow";
import { isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { allEnabled, moveListIndex, VERTICAL_LIST_KEYS } from "../../lib/interaction/listNav";
import { shortRefName } from "../../lib/locations/location";
import { shortDisplayPath } from "../../lib/locations/locationCatalog";
import type { NewWorktreeMode } from "../../lib/locations/worktreeOptions";
import { canPickLocalDirectory, pickLocalDirectory } from "../../lib/platform/platform";
import { createAnimationFrames } from "../../lib/platform/clock";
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
  surface?: "picker" | "settings" | "dialog" | undefined;
  allowBrowse?: boolean | undefined;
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
  class?: string | undefined;
  onChange: (id: T) => void;
}) {
  return (
    <Tabs
      variant="rail"
      stretch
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
  const frames = createAnimationFrames();
  const flow = untrack(() => props.flow);
  const view = flow.formView;
  const form = flow.shownForm;
  const repoProtocol = createMemo(() => parseGithubRepo(form().repository)?.protocol ?? null);
  const inSettings = () => props.surface === "settings";
  const canBrowse = () => props.allowBrowse !== false && canPickLocalDirectory();
  const [browsing, setBrowsing] = createSignal(false);
  const [activeSuggestion, setActiveSuggestion] = createSignal(-1);
  const suggestionsId = createUniqueId();
  const errorId = `${suggestionsId}-error`;
  let suggestionsEl: HTMLDivElement | undefined;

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

  const hasSuggestions = createMemo(
    () => !flow.shownBusy() && (addRow() !== null || listed().length > 0),
  );
  const totalSuggestions = createMemo(() => (addRow() ? 1 : 0) + listed().length);
  const optionIdAt = (index: number) => `${suggestionsId}-opt-${index}`;
  const activeOptionId = createMemo(() => {
    const idx = activeSuggestion();
    if (!hasSuggestions() || idx < 0 || idx >= totalSuggestions()) return undefined;
    return optionIdAt(idx);
  });

  createEffect(
    on(
      () => [
        view().kind,
        flow.shownSuggestionField(),
        form()[flow.shownSuggestionField()],
        addRow()?.path ?? null,
        listed()
          .map((item) => item.value)
          .join("\n"),
      ],
      () => setActiveSuggestion(-1),
    ),
  );

  const pickAt = (index: number): boolean => {
    if (index < 0) return false;
    const hasAdd = addRow() !== null;
    if (hasAdd && index === 0) {
      setActiveSuggestion(-1);
      flow.submit();
      return true;
    }
    const itemIndex = hasAdd ? index - 1 : index;
    const item = itemIndex >= 0 ? listed().at(itemIndex) : undefined;
    if (!item) return false;
    setActiveSuggestion(-1);
    flow.pick(item);
    return true;
  };

  const onSuggestionKeyDown = (e: KeyboardEvent) => {
    if (isImeKeyEvent(e) || e.defaultPrevented || !hasSuggestions()) return;
    const count = totalSuggestions();
    if (count === 0) return;
    if (e.key === "Escape" && activeSuggestion() >= 0) {
      e.preventDefault();
      e.stopPropagation();
      setActiveSuggestion(-1);
      return;
    }
    if (e.key === "Enter" && activeSuggestion() >= 0) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      e.preventDefault();
      if (!e.repeat) pickAt(activeSuggestion());
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const move = VERTICAL_LIST_KEYS[e.key];
    if (!move) return;
    if ((move === "first" || move === "last") && activeSuggestion() < 0) return;
    const next = moveListIndex(allEnabled(count), activeSuggestion(), move, true);
    if (next < 0) return;
    e.preventDefault();
    setActiveSuggestion(next);
    const activeOption = suggestionsEl?.querySelector<HTMLElement>(
      `#${CSS.escape(optionIdAt(next))}`,
    );
    if (activeOption && typeof activeOption.scrollIntoView === "function") {
      activeOption.scrollIntoView({ block: "nearest" });
    }
  };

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

  const invalidField = createMemo<LocationField | null>(() => {
    const err = flow.shownError();
    if (!err) return null;
    const { kind } = view();
    if (kind === "base") return "baseRef";
    if (kind === "worktree") {
      const { mode } = form();
      if (mode === "checkout-branch") return "branch";
      if (mode === "checkout-pr") return "prNumber";
      return "branchName";
    }
    const { source } = form();
    if (source === "directory") return "path";
    if (source === "create") {
      return err.startsWith("Directory") ||
        err.startsWith("No directory at ") ||
        err.startsWith("No permission to create ")
        ? "parentDirectory"
        : "directoryName";
    }
    return err.startsWith("Directory") ||
      err.startsWith("Checkout path ") ||
      err.startsWith("No directory at ") ||
      err.startsWith("No permission ")
      ? "targetDirectory"
      : "repository";
  });

  const field = (
    name: LocationField,
    label: string,
    placeholder: () => string,
    attrs: JSX.InputHTMLAttributes<HTMLInputElement> = {},
  ) => {
    const drivesSuggestions = () =>
      name !== "directoryName" && flow.shownSuggestionField() === name;
    const hasError = () => invalidField() === name;
    const describedBy = () => {
      const base = attrs["aria-describedby"];
      if (!hasError()) return base;
      return base ? `${base} ${errorId}` : errorId;
    };
    return (
      <label class={styles.field}>
        <span class={styles.fieldLabel}>{label}</span>
        <input
          enterkeyhint="done"
          {...attrs}
          name={name}
          data-field={name}
          class={formControls.input}
          placeholder={placeholder()}
          value={form()[name]}
          disabled={flow.shownBusy()}
          role={drivesSuggestions() ? "combobox" : undefined}
          aria-autocomplete={drivesSuggestions() ? "list" : undefined}
          aria-expanded={drivesSuggestions() ? (hasSuggestions() ? "true" : "false") : undefined}
          aria-controls={drivesSuggestions() && hasSuggestions() ? suggestionsId : undefined}
          aria-activedescendant={drivesSuggestions() ? activeOptionId() : undefined}
          aria-invalid={hasError() ? "true" : undefined}
          aria-describedby={describedBy()}
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          onFocus={() => flow.setField(name)}
          onBlur={() => {
            if (drivesSuggestions()) setActiveSuggestion(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.repeat && !isImeKeyEvent(e)) {
              e.preventDefault();
              return;
            }
            if (drivesSuggestions()) onSuggestionKeyDown(e);
          }}
          onInput={(e) => flow.patch({ [name]: e.currentTarget.value })}
        />
      </label>
    );
  };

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
            id={errorId}
            ref={(el) => {
              frames.schedule(() => {
                if (typeof el.scrollIntoView === "function") {
                  el.scrollIntoView({ block: "nearest" });
                }
              });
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
          <Show when={hasSuggestions()}>
            <div
              ref={(el) => {
                suggestionsEl = el;
                attachMenuGlide(el, { cursor: '[data-active="true"]' });
              }}
              id={suggestionsId}
              class={styles.suggestionList}
              role="listbox"
              aria-label="Suggestions"
            >
              <Show when={addRow()}>
                {(row) => {
                  const active = () => activeSuggestion() === 0;
                  return (
                    <button
                      type="button"
                      id={optionIdAt(0)}
                      tabIndex={-1}
                      role="option"
                      aria-selected={activeSuggestion() >= 0 ? active() : true}
                      data-active={active() ? "true" : undefined}
                      class={`${rows.row} ${styles.suggestion} ${active() || activeSuggestion() < 0 ? rows.rowActive : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerMove={() => setActiveSuggestion(0)}
                      onClick={() => {
                        setActiveSuggestion(-1);
                        flow.submit();
                      }}
                    >
                      <span class={`${rows.rowLeft} ${styles.suggestionLeft} ${styles.addLeft}`}>
                        <span class={styles.addIcon}>
                          <Plus size={14} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                        </span>
                        <span class={styles.addText}>
                          <span class={`${rows.rowLabel} ${styles.suggestionLabel}`}>
                            Add “{row().name}”
                          </span>
                          <span class={styles.addMeta}>{row().meta}</span>
                        </span>
                      </span>
                    </button>
                  );
                }}
              </Show>
              <Keyed each={listed()} by={(item) => item.value}>
                {(item, index) => {
                  const optionIdx = () => (addRow() ? index() + 1 : index());
                  const matchesValue = () => {
                    if (addRow()) return false;
                    const value = form()[flow.shownSuggestionField()];
                    return value === item().value || value === item().label;
                  };
                  const isHighlighted = () => activeSuggestion() === optionIdx();
                  const isSelected = () =>
                    activeSuggestion() >= 0 ? isHighlighted() : matchesValue();
                  return (
                    <button
                      type="button"
                      id={optionIdAt(optionIdx())}
                      tabIndex={-1}
                      role="option"
                      aria-selected={isSelected()}
                      data-active={isHighlighted() ? "true" : undefined}
                      class={`${rows.row} ${styles.suggestion} ${isSelected() ? rows.rowActive : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerMove={() => setActiveSuggestion(optionIdx())}
                      onClick={() => {
                        setActiveSuggestion(-1);
                        flow.pick(item());
                      }}
                    >
                      <span class={`${rows.rowLeft} ${styles.suggestionLeft}`}>
                        <Show
                          when={suggestionKind()}
                          fallback={
                            <GitBranch size={14} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                          }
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
