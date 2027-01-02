import { createMemo, createSignal, createUniqueId, For, Show, untrack, onSettled } from "solid-js";
import Plus from "@lucide/solid/icons/plus";
import Trash from "@lucide/solid/icons/trash";
import type { HarnessesStore } from "../../lib/harnesses/harnessesStore";
import {
  validateEnvironment,
  type AccountEditor,
} from "../../lib/settings/harnessesSettingsController";
import {
  getAccountHarnessSpec,
  suggestAccountConfigDir,
} from "../../lib/harnesses/harnessAccounts";
import { createDelayedPending } from "../../lib/pending";
import { t } from "../../lib/i18n/runtime";
import {
  createDirtyGuard,
  useCloseGuard,
  type RegisterCloseGuard,
} from "../../lib/settings/settingsDirtyGuard";
import { BaseButton } from "../ui/BaseButton";
import { Switch as Toggle } from "../ui/Switch";
import { Tabs } from "../ui/Tabs";
import list from "../ui/SettingsList.module.css";
import styles from "./HarnessesSettings.module.css";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import formControls from "../ui/FormControls.module.css";
import { ErrorBanner } from "../ui/Notice";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

interface AddAccountFormProps {
  harnessId: string;
  takenDirs: readonly (string | null | undefined)[];
  connected: boolean;
  editor: AccountEditor;
  onSave: HarnessesStore["saveEnvironment"];
  onAdd: (
    input: Parameters<HarnessesStore["addAccount"]>[1],
  ) => ReturnType<HarnessesStore["addAccount"]>;
  onDone: () => void;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

export function AddAccountForm(props: AddAccountFormProps) {
  const spec = createMemo(() => getAccountHarnessSpec(props.harnessId));
  const editor = untrack(() => props.editor);
  const adding = editor.kind === "add";
  const initial = adding ? { baseUrl: "", env: {} } : editor.initial;
  const initialRows = Object.entries(initial.env);
  const [rows, setRows] = createSignal(initialRows);
  const [baseUrl, setBaseUrl] = createSignal(initial.baseUrl);
  const [expanded, setExpanded] = createSignal(!adding);
  const [mode, setMode] = createSignal<"managed" | "custom">("managed");
  const [sharing, setSharing] = createSignal(false);
  const managed = () => mode() === "managed";
  const connected = createMemo(() => props.connected);
  const onAdd = createMemo(() => props.onAdd);
  const onSave = createMemo(() => props.onSave);
  const onDone = createMemo(() => props.onDone);
  const onDiscardClose = createMemo(() => props.onDiscardClose);
  const urlId = createUniqueId();
  const shareId = createUniqueId();
  const advancedId = createUniqueId();
  let variables: HTMLDivElement | undefined;
  let addVariable: HTMLButtonElement | undefined;
  const nameId = createUniqueId();
  const dirId = createUniqueId();
  const [name, setName] = createSignal("");
  const [editedDir, setEditedDir] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [nameError, setNameError] = createSignal<string | null>(null);
  const [dirError, setDirError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const slowSave = createDelayedPending(saving);
  let nameInputEl: HTMLInputElement | undefined;
  let dirInputEl: HTMLInputElement | undefined;
  const configDir = createMemo(
    () => editedDir() ?? suggestAccountConfigDir(props.harnessId, name(), props.takenDirs),
  );

  const dirty = createMemo(
    () =>
      name().trim().length > 0 ||
      editedDir() !== null ||
      !managed() ||
      sharing() ||
      baseUrl() !== initial.baseUrl ||
      rows().length !== initialRows.length ||
      rows().some(
        ([key, value], index) => initialRows[index]?.[0] !== key || initialRows[index][1] !== value,
      ),
  );

  const updateRow = (index: number, row: [string, string] | null) => {
    setError(null);
    setRows((prev) => (row ? prev.with(index, row) : prev.toSpliced(index, 1)));
  };

  const focusKey = (index: number) => {
    const target = variables?.querySelectorAll<HTMLInputElement>("[data-env-key]")[index];
    (target ?? addVariable)?.focus();
  };

  const leaving = createDirtyGuard({
    dirty,
    saving,
    back: () => onDone()(),
    close: () => onDiscardClose()(),
  });

  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), leaving.guard);

  useTrailStep({
    label: () => (adding ? t("settings.harnesses.accounts.addTitle") : editor.label),
    busy: saving,
    back: leaving.back,
    confirming: leaving.confirming,
  });

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (saving() || !connected()) return;
    leaving.keep();
    const invalid = validateEnvironment(baseUrl().trim(), rows(), initial, {
      hasConfigDir: adding,
    });
    if (invalid) {
      setExpanded(true);
      setError(invalid);
      return;
    }
    const environment = { baseUrl: baseUrl().trim(), env: Object.fromEntries(rows()) };
    setSaving(true);
    setError(null);
    setNameError(null);
    setDirError(null);
    let invalidField: "name" | "configDir" | null = null;
    try {
      if (!adding) {
        const result = await onSave()(editor.id, initial, environment);
        if (result.ok) onDone()();
        else setError(result.error);
        return;
      }
      const result = await onAdd()({
        name: name(),
        configDir: managed() ? null : configDir(),
        shareStaticConfig: sharing(),
        ...environment,
      });
      if (result.ok) onDone()();
      else if (result.field === "name") {
        invalidField = "name";
        setNameError(result.error);
      } else if (result.field === "configDir") {
        invalidField = "configDir";
        setDirError(result.error);
      } else setError(result.error);
    } finally {
      setSaving(false);
    }
    onSettled(() => {
      if (invalidField === "name") nameInputEl?.focus();
      else if (invalidField === "configDir") dirInputEl?.focus();
    });
  };

  return (
    <form
      class={parts.view}
      data-add-account-form={adding || undefined}
      onSubmit={(e) => void submit(e)}
    >
      <ErrorBanner class={parts.banner} message={error()} onDismiss={() => setError(null)} />
      <SettingsScroll class={parts.form}>
        <Show when={adding}>
          <div class={formControls.field}>
            <label class={formControls.label} for={nameId}>
              {t("settings.fields.name")}
            </label>
            <input
              ref={(el) => {
                nameInputEl = el;
              }}
              id={nameId}
              name="account-name"
              type="text"
              class={formControls.input}
              value={name()}
              placeholder={t("settings.harnesses.accounts.namePlaceholder")}
              disabled={saving()}
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              enterkeyhint="done"
              aria-invalid={nameError() ? "true" : undefined}
              aria-describedby={nameError() ? `${nameId}-error` : undefined}
              data-account-name-input
              onInput={(e) => {
                setName(e.currentTarget.value);
                setError(null);
                setNameError(null);
                setDirError(null);
              }}
            />
            <Show when={nameError()}>
              {(message) => (
                <p id={`${nameId}-error`} class={formControls.fieldError} role="alert">
                  {message()}
                </p>
              )}
            </Show>
          </div>
          <div class={formControls.field}>
            <span id={dirId} class={formControls.label}>
              {t("settings.harnesses.accounts.configDir")}
            </span>
            <Tabs<"managed" | "custom">
              variant="rail"
              stretch
              aria-labelledby={dirId}
              items={[
                { id: "managed", label: t("settings.harnesses.accounts.managed") },
                { id: "custom", label: t("settings.harnesses.accounts.custom") },
              ]}
              value={mode()}
              disabled={saving()}
              onChange={(next) => {
                setMode(next);
                setDirError(null);
                setError(null);
              }}
            />
            <Show when={managed()}>
              <div class={`${list.groupCard} ${parts.formCard}`}>
                <div class={list.row}>
                  <span class={list.body}>
                    <span class={list.title}>{t("settings.harnesses.accounts.share")}</span>
                    <span id={shareId} class={list.subtitle}>
                      {t("settings.harnesses.accounts.links", {
                        file: spec()?.instructionsFile ?? "",
                        directory: spec()?.defaultDir ?? "",
                      })}
                    </span>
                  </span>
                  <Toggle
                    checked={sharing()}
                    onChange={setSharing}
                    disabled={saving()}
                    aria-label={t("settings.harnesses.accounts.share")}
                    aria-describedby={shareId}
                  />
                </div>
              </div>
            </Show>
            <Show when={!managed()}>
              <input
                ref={(el) => {
                  dirInputEl = el;
                }}
                name="account-config-dir"
                type="text"
                aria-labelledby={dirId}
                class={`${formControls.input} ${parts.mono}`}
                value={configDir()}
                placeholder={`${spec()?.dirPrefix}alt`}
                disabled={saving()}
                autocomplete="off"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                enterkeyhint="done"
                aria-invalid={dirError() ? "true" : undefined}
                aria-describedby={dirError() ? `${dirId}-error` : undefined}
                data-account-dir-input
                onInput={(e) => {
                  setEditedDir(e.currentTarget.value);
                  setError(null);
                  setDirError(null);
                }}
              />
              <Show when={dirError()}>
                {(message) => (
                  <p id={`${dirId}-error`} class={formControls.fieldError} role="alert">
                    {message()}
                  </p>
                )}
              </Show>
            </Show>
          </div>
          <BaseButton
            class={styles.advanced}
            aria-expanded={expanded() ? "true" : "false"}
            aria-controls={advancedId}
            disabled={saving()}
            onClick={() => setExpanded((prev) => !prev)}
          >
            <DisclosureChevron open={expanded()} />
            {t("settings.harnesses.accounts.advanced")}
          </BaseButton>
        </Show>
        <Show when={expanded()}>
          <div class={styles.environment} id={advancedId}>
            <Show when={spec()}>
              <div class={formControls.field}>
                <label for={urlId} class={formControls.label}>
                  {t("settings.harnesses.accounts.url")}
                </label>
                <input
                  id={urlId}
                  name="account-base-url"
                  type="url"
                  class={formControls.input}
                  inputmode="url"
                  placeholder="https://api.example.com/v1"
                  translate="no"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="off"
                  spellcheck="false"
                  enterkeyhint="done"
                  disabled={saving()}
                  value={baseUrl()}
                  onInput={(e) => {
                    setError(null);
                    setBaseUrl(e.currentTarget.value);
                  }}
                />
              </div>
            </Show>
            <div
              class={formControls.field}
              ref={(el) => {
                variables = el;
              }}
            >
              <span class={formControls.label}>{t("settings.harnesses.accounts.variables")}</span>
              <For keyed={false} each={rows()}>
                {(row, index) => (
                  <div class={styles.variable}>
                    <input
                      type="text"
                      name={`env-key-${index}`}
                      class={`${formControls.input} ${parts.mono}`}
                      data-env-key
                      aria-label={t("settings.harnesses.accounts.key")}
                      placeholder={t("settings.harnesses.accounts.key")}
                      autocomplete="off"
                      autocapitalize="off"
                      autocorrect="off"
                      spellcheck="false"
                      enterkeyhint="done"
                      disabled={saving()}
                      value={row()[0]}
                      onInput={(e) => updateRow(index, [e.currentTarget.value, row()[1]])}
                    />
                    <input
                      type="text"
                      name={`env-value-${index}`}
                      class={`${formControls.input} ${parts.mono}`}
                      aria-label={t("settings.harnesses.accounts.value")}
                      placeholder={t("settings.harnesses.accounts.value")}
                      autocomplete="off"
                      autocapitalize="off"
                      autocorrect="off"
                      spellcheck="false"
                      enterkeyhint="done"
                      disabled={saving()}
                      value={row()[1]}
                      onInput={(e) => updateRow(index, [row()[0], e.currentTarget.value])}
                    />
                    <Button
                      icon
                      size="sm"
                      aria-label={
                        row()[0].trim()
                          ? t("settings.harnesses.accounts.removeVariableAria", {
                              key: row()[0].trim(),
                            })
                          : t("settings.harnesses.accounts.removeVariable")
                      }
                      data-tooltip={t("settings.actions.remove")}
                      disabled={saving()}
                      onClick={() => {
                        updateRow(index, null);
                        onSettled(() => focusKey(index));
                      }}
                    >
                      <Trash size={14} strokeWidth={1.85} aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </For>
              <Button
                ref={(el) => {
                  addVariable = el;
                }}
                size="sm"
                class={styles.addVariable}
                disabled={saving()}
                onClick={() => {
                  setRows((prev) => [...prev, ["", ""]]);
                  onSettled(() => focusKey(rows().length - 1));
                }}
              >
                <Plus size={14} strokeWidth={1.85} aria-hidden="true" />
                {t("settings.harnesses.accounts.addVariable")}
              </Button>
            </div>
          </div>
        </Show>
      </SettingsScroll>
      <DialogFooter confirm={leaving.confirm()}>
        <Button type="button" variant="ghost" size="sm" disabled={saving()} onClick={leaving.back}>
          {t("common.actions.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!connected() || saving() || (!adding && !dirty())}
          pending={slowSave()}
          aria-busy={saving() ? "true" : undefined}
        >
          {adding ? t("settings.actions.add") : t("common.actions.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
