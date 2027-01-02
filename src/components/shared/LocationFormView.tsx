import { createKeyedSignal } from "../../lib/interaction/reactive";
import { shortDisplayPath } from "../../lib/links";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, Match, Show, Switch, untrack } from "solid-js";
import GitBranch from "@lucide/solid/icons/git-branch";
import Plus from "@lucide/solid/icons/plus";
import { Keyed } from "../../lib/keyed";
import { t } from "../../lib/i18n/runtime";
import {
  locationFormTitle,
  type LocationField,
  type LocationFlow,
  type ProjectSource,
} from "../../lib/locations/locationFlow";
import { isImeKeyEvent, isPlainKey } from "../../lib/interaction/inputGuards";
import { allEnabled, moveListIndex, VERTICAL_LIST_KEYS } from "../../lib/interaction/listNav";
import { shortRefName } from "../../lib/locations/location";
import type { NewWorktreeMode } from "../../lib/locations/worktreeOptions";
import { canPickLocalDirectory, pickLocalDirectory } from "../../lib/platform/platform";
import { createAnimationFrames } from "../../lib/platform/clock";
import {
  parseGithubRepo,
  typedDirectoryPath,
  type CloneProtocol,
} from "../../lib/locations/projectOnboarding";
import { ownedRef } from "../../lib/ownedRef";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import type { LocationKind } from "../../lib/locations/location";
import { createDelayedPending } from "../../lib/pending";
import { LocationKindIcon } from "./EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import formControls from "../ui/FormControls.module.css";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { ErrorBanner } from "../ui/Notice";
import { InlineEmpty, InlineLoading } from "../ui/EmptyPane";
import { Tabs, type TabItem } from "../ui/Tabs";
import styles from "./LocationFormView.module.css";

interface LocationFormViewProps {
  flow: LocationFlow;
  surface?: "picker" | "settings" | "dialog" | undefined;
  allowBrowse?: boolean | undefined;
  remote?: boolean | undefined;
  ref?: (el: HTMLFormElement) => void;
}

const PROTOCOLS: readonly TabItem<CloneProtocol>[] = [
  { id: "https", label: "HTTPS", noTranslate: true },
  { id: "ssh", label: "SSH", noTranslate: true },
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
  const suggestionScope = () =>
    [view().kind, flow.shownSuggestionField(), form()[flow.shownSuggestionField()]] as const;
  type Suggestion = ReturnType<LocationFlow["shownSuggestions"]["items"]>[number];
  const [optionSelection, setOption] = createKeyedSignal(
    suggestionScope,
    (): { key: string; item: Suggestion | null } | null => null,
  );
  const activeSuggestionKey = () => optionSelection()?.key ?? null;
  const suggestionsId = createUniqueId();
  const errorId = `${suggestionsId}-error`;
  let suggestionsEl: HTMLDivElement | undefined;
  const ADD_OPTION_KEY = "\0add";
  const itemOptionKey = (value: string) => value;

  const setActiveOption = (key: string | null) => {
    const item =
      key === null || key === ADD_OPTION_KEY
        ? null
        : (listed().find((item) => itemOptionKey(item.value) === key) ?? null);
    setOption(key === null ? null : { key, item });
  };

  useTrailStep({
    when: inSettings,
    label: () => locationFormTitle(view()),
    back: () => flow.back(),
    busy: flow.busy,
  });

  const worktreeModes = createMemo<readonly TabItem<NewWorktreeMode>[]>(() => [
    { id: "branch-off", label: t("ui.locationForm.worktreeMode.branchOff") },
    { id: "checkout-branch", label: t("ui.locationForm.worktreeMode.checkoutBranch") },
    { id: "checkout-pr", label: t("ui.locationForm.worktreeMode.checkoutPr") },
  ]);

  const projectSources = createMemo<readonly TabItem<ProjectSource>[]>(() => [
    {
      id: "directory",
      label: props.remote
        ? t("ui.locationForm.projectSource.hostDirectory")
        : t("ui.locationForm.projectSource.directory"),
    },
    { id: "github", label: t("ui.locationForm.projectSource.github") },
    { id: "create", label: t("ui.locationForm.projectSource.create") },
  ]);

  const action = () => {
    const { kind } = view();
    if (kind === "worktree") return t("ui.locationForm.action.use");
    if (kind === "base") return t("common.actions.save");
    const { source } = form();
    return source === "github"
      ? t("ui.locationForm.action.clone")
      : source === "create"
        ? t("ui.locationForm.action.create")
        : t("ui.locationForm.action.add");
  };

  const busySlow = createDelayedPending(flow.shownBusy);

  const pathCheck = () => (view().kind === "add" ? flow.shownPathCheck() : null);
  const addRow = createMemo(() => {
    if (flow.shownSuggestions.status() === "loading") return null;
    const check = pathCheck();
    return check?.kind === "directory" ? check : null;
  });
  const dedupePath = createMemo(() => {
    const check = pathCheck();
    if (check?.kind === "directory") return check.path;
    if (check?.kind === "pending" && form().source === "directory") {
      return typedDirectoryPath(form().path);
    }
    return null;
  });
  const listed = createMemo(() => {
    if (flow.shownSuggestions.status() === "loading") return [];
    const targetPath = dedupePath();
    const items = flow.shownSuggestions.items();
    if (!targetPath) return items;
    const target = shortDisplayPath(targetPath);
    return items.filter((item) => shortDisplayPath(item.value) !== target);
  });

  const optionKeys = createMemo<readonly string[]>(() => [
    ...listed().map((item) => itemOptionKey(item.value)),
    ...(addRow() ? [ADD_OPTION_KEY] : []),
  ]);
  const hasSuggestions = createMemo(() => !flow.shownBusy() && optionKeys().length > 0);
  const totalSuggestions = createMemo(() => optionKeys().length);
  const activeSuggestion = createMemo(() => {
    const key = activeSuggestionKey();
    return key === null ? -1 : optionKeys().indexOf(key);
  });
  const optionIdAt = (index: number) => `${suggestionsId}-opt-${index}`;
  const activeOptionId = createMemo(() => {
    const idx = activeSuggestion();
    if (!hasSuggestions() || idx < 0 || idx >= totalSuggestions()) return undefined;
    return optionIdAt(idx);
  });

  const pickAt = (index: number): boolean => {
    if (index < 0) return false;
    const items = listed();
    if (index < items.length) {
      const item = items[index];
      if (!item) return false;
      setActiveOption(null);
      flow.pick(item);
      return true;
    }
    if (addRow() && index === items.length) {
      setActiveOption(null);
      flow.submit();
      return true;
    }
    return false;
  };

  const onSuggestionKeyDown = (e: KeyboardEvent) => {
    if (isImeKeyEvent(e) || e.defaultPrevented) return;
    if (e.key === "Escape" && activeSuggestionKey() !== null) {
      e.preventDefault();
      e.stopPropagation();
      setActiveOption(null);
      return;
    }
    if (!isPlainKey(e)) return;
    if (e.key === "Enter" && activeSuggestionKey() !== null) {
      e.preventDefault();
      if (e.repeat) return;
      const idx = activeSuggestion();
      if (idx >= 0) pickAt(idx);
      else {
        const picked = optionSelection()?.item;
        setActiveOption(null);
        if (picked) flow.pick(picked);
      }
      return;
    }
    if (!hasSuggestions()) return;
    const count = totalSuggestions();
    if (count === 0) return;
    const move = VERTICAL_LIST_KEYS[e.key];
    if (!move) return;
    if ((move === "first" || move === "last") && activeSuggestion() < 0) return;
    const next = moveListIndex(allEnabled(count), activeSuggestion(), move, true);
    if (next < 0) return;
    e.preventDefault();
    setActiveOption(optionKeys()[next] ?? null);
    const activeOption = suggestionsEl?.querySelector<HTMLElement>(
      `#${CSS.escape(optionIdAt(next))}`,
    );
    if (activeOption && typeof activeOption.scrollIntoView === "function") {
      activeOption.scrollIntoView({ block: "nearest" });
    }
  };

  const suggestionTarget = (): "branches" | "repositories" | "directories" => {
    if (view().kind !== "add") return "branches";
    return flow.shownSuggestionField() === "repository" ? "repositories" : "directories";
  };

  const loadingSuggestionsLabel = () => {
    const target = suggestionTarget();
    if (target === "branches") return t("ui.locationForm.loadingBranches");
    return target === "repositories"
      ? t("ui.locationForm.loadingRepositories")
      : t("ui.locationForm.loadingDirectories");
  };

  const noMatchingSuggestionsLabel = () => {
    const target = suggestionTarget();
    if (target === "branches") return t("ui.locationForm.noMatchingBranches");
    return target === "repositories"
      ? t("ui.locationForm.noMatchingRepositories")
      : t("ui.locationForm.noMatchingDirectories");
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
    const explicit = flow.shownErrorField();
    if (explicit) return explicit;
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
      return err.startsWith(t("locations.onboarding.parentDirectory")) ||
        err.startsWith("Directory") ||
        err.startsWith("No directory at ") ||
        err.startsWith("No permission to create ")
        ? "parentDirectory"
        : "directoryName";
    }
    return err.startsWith(t("locations.onboarding.cloneDirectory")) ||
      err.startsWith("Directory") ||
      err.startsWith("Checkout path ") ||
      err.startsWith("No directory at ") ||
      err.startsWith("No permission ")
      ? "targetDirectory"
      : "repository";
  });

  const field = (
    name: LocationField,
    label: () => string,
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
        <span class={styles.fieldLabel}>{label()}</span>
        <input
          type="text"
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
            if (drivesSuggestions()) setActiveOption(null);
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
    const input = field(
      "path",
      () => t("ui.locationForm.field.path"),
      () => "~/Developer/project",
    );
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
          {t("ui.locationForm.browse")}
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
      <div ref={scrollFadeRef()} class={styles.body}>
        <Switch>
          <Match when={view().kind === "worktree"}>
            <Rail
              label={t("ui.locationForm.branchSourceLabel")}
              tabs={worktreeModes()}
              value={form().mode}
              onChange={(mode) => flow.patch({ mode })}
            />
            <Switch>
              <Match when={form().mode === "branch-off"}>
                {field(
                  "branchName",
                  () => t("ui.locationForm.field.name"),
                  () => t("ui.locationForm.placeholder.automatic"),
                )}
                {field(
                  "baseBranch",
                  () => t("ui.locationForm.field.from"),
                  () => flow.inheritedBase() || t("ui.locationForm.placeholder.defaultBranch"),
                )}
              </Match>
              <Match when={form().mode === "checkout-branch"}>
                {field(
                  "branch",
                  () => t("ui.locationForm.field.branch"),
                  () => t("ui.locationForm.placeholder.branchName"),
                )}
              </Match>
              <Match when={form().mode === "checkout-pr"}>
                {field(
                  "prNumber",
                  () => t("ui.locationForm.field.number"),
                  () => "123",
                  { inputmode: "numeric" },
                )}
              </Match>
            </Switch>
          </Match>
          <Match when={view().kind === "base"}>
            {field(
              "baseRef",
              () => t("ui.locationForm.field.base"),
              () => shortRefName(flow.currentBase()) || t("ui.locationForm.placeholder.branchName"),
            )}
          </Match>
          <Match when={view().kind === "add"}>
            <Rail
              label={t("ui.locationForm.projectSourceLabel")}
              tabs={projectSources()}
              value={form().source}
              disabled={flow.shownBusy()}
              onChange={(source) => flow.patch({ source })}
            />
            <Switch fallback={pathField()}>
              <Match when={form().source === "github"}>
                {field(
                  "repository",
                  () => t("ui.locationForm.field.repository"),
                  () => t("ui.locationForm.placeholder.repository"),
                )}
                {field(
                  "targetDirectory",
                  () => t("ui.locationForm.field.into"),
                  () => "~/Developer",
                )}
                <div class={styles.field}>
                  <span class={styles.fieldLabel}>{t("ui.locationForm.field.protocol")}</span>
                  <Rail
                    class={styles.fieldRail}
                    label={t("ui.locationForm.cloneProtocolLabel")}
                    tabs={PROTOCOLS}
                    value={repoProtocol() ?? form().protocol}
                    disabled={flow.shownBusy() || repoProtocol() !== null}
                    onChange={(protocol) => flow.patch({ protocol })}
                  />
                </div>
              </Match>
              <Match when={form().source === "create"}>
                {field(
                  "directoryName",
                  () => t("ui.locationForm.field.name"),
                  () => "new-project",
                )}
                {field(
                  "parentDirectory",
                  () => t("ui.locationForm.field.in"),
                  () => "~/Developer",
                )}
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
              action={t("ui.actions.retry")}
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
                <InlineLoading label={loadingSuggestionsLabel()} />
              </Match>
              <Match when={pathCheck()?.kind === "missing" && flow.shownError()}>{null}</Match>
              <Match when={flow.shownSuggestions.status() === "ready"}>
                <InlineEmpty>
                  {pathCheck()?.kind === "missing"
                    ? t("ui.locationForm.noDirectoryAtPath")
                    : noMatchingSuggestionsLabel()}
                </InlineEmpty>
              </Match>
            </Switch>
          </Show>
          <Show when={hasSuggestions()}>
            <div
              ref={ownedRef<HTMLDivElement>((el) => {
                suggestionsEl = el;
                return attachMenuGlide(el, { cursor: '[data-active="true"]' }).stop;
              })}
              id={suggestionsId}
              class={styles.suggestionList}
              role="listbox"
              aria-label={t("ui.locationForm.suggestionsAriaLabel")}
            >
              <Keyed each={listed()} by={(item) => item.value}>
                {(item, index) => {
                  const key = () => itemOptionKey(item().value);
                  const matchesValue = () => {
                    if (addRow()) return false;
                    const value = form()[flow.shownSuggestionField()];
                    return value === item().value || value === item().label;
                  };
                  const isHighlighted = () => activeSuggestionKey() === key();
                  const isSelected = () =>
                    activeSuggestion() >= 0 ? isHighlighted() : matchesValue();
                  return (
                    <BaseButton
                      id={optionIdAt(index())}
                      tabindex={-1}
                      role="option"
                      aria-selected={isSelected() ? "true" : "false"}
                      data-active={isHighlighted() ? "true" : undefined}
                      class={`${rows.row} ${styles.suggestion} ${isSelected() ? rows.rowActive : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerMove={() => setActiveOption(key())}
                      onClick={() => {
                        setActiveOption(null);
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
                        <span class={`${rows.rowLabel} ${styles.suggestionLabel}`} translate="no">
                          <bdi>{item().label}</bdi>
                        </span>
                        <Show when={item().meta}>
                          <span class={styles.suggestionMeta} translate="no">
                            {item().meta}
                          </span>
                        </Show>
                      </span>
                    </BaseButton>
                  );
                }}
              </Keyed>
              <Show when={addRow()}>
                {(row) => {
                  const addIdx = () => listed().length;
                  const active = () => activeSuggestionKey() === ADD_OPTION_KEY;
                  const selected = () =>
                    activeSuggestion() >= 0 ? active() : listed().length === 0;
                  return (
                    <>
                      <Show when={listed().length > 0}>
                        <div class={rows.divider} role="separator" />
                      </Show>
                      <BaseButton
                        id={optionIdAt(addIdx())}
                        tabindex={-1}
                        role="option"
                        aria-selected={selected() ? "true" : "false"}
                        data-active={active() ? "true" : undefined}
                        data-add-directory-option="true"
                        class={`${rows.row} ${styles.suggestion} ${selected() ? rows.rowActive : ""}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onPointerMove={() => setActiveOption(ADD_OPTION_KEY)}
                        onClick={() => {
                          setActiveOption(null);
                          flow.submit();
                        }}
                      >
                        <span class={`${rows.rowLeft} ${styles.suggestionLeft} ${styles.addLeft}`}>
                          <span class={styles.addIcon}>
                            <Plus size={14} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                          </span>
                          <span class={styles.addText}>
                            <span class={`${rows.rowLabel} ${styles.suggestionLabel}`}>
                              {t("ui.locationForm.addDirectoryOption", { name: row().name })}
                            </span>
                            <span class={styles.addMeta}>{row().meta}</span>
                          </span>
                        </span>
                      </BaseButton>
                    </>
                  );
                }}
              </Show>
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
          {t("common.actions.cancel")}
        </Button>
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={flow.shownBusy() || !flow.connected()}
          pending={busySlow()}
          aria-busy={flow.shownBusy() ? "true" : undefined}
        >
          {action()}
        </Button>
      </DialogFooter>
    </form>
  );
}

export default LocationFormView;
