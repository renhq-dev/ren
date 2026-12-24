import { createSignal, createUniqueId, Show } from "solid-js";
import {
  getAccountHarnessSpec,
  suggestAccountConfigDir,
} from "../../lib/harnesses/harnessAccounts";
import { createDelayedPending } from "../../lib/pending";
import {
  createDirtyGuard,
  useCloseGuard,
  type RegisterCloseGuard,
} from "../../lib/settings/settingsDirtyGuard";
import { Button } from "../ui/Button";
import { DialogFooter } from "../ui/DialogFooter";
import { useTrailStep } from "../ui/DialogTrail";
import formControls from "../ui/FormControls.module.css";
import { ErrorBanner } from "../ui/States";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

interface AddAccountFormProps {
  harnessId: string;
  takenDirs: readonly (string | null | undefined)[];
  connected: boolean;
  onAdd: (input: {
    name: string;
    configDir: string;
  }) => Promise<{ ok: true } | { ok: false; error: string; field?: "name" | "configDir" }>;
  onDone: () => void;
  onDiscardClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

export function AddAccountForm(props: AddAccountFormProps) {
  const dirPrefix = () => getAccountHarnessSpec(props.harnessId)?.dirPrefix ?? "";
  const nameId = createUniqueId();
  const dirId = createUniqueId();
  const [name, setName] = createSignal("");
  const [editedDir, setEditedDir] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [nameError, setNameError] = createSignal<string | null>(null);
  const [dirError, setDirError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const slowSave = createDelayedPending(saving);
  const configDir = () =>
    editedDir() ?? suggestAccountConfigDir(props.harnessId, name(), props.takenDirs);

  const leaving = createDirtyGuard({
    dirty: () => name().trim().length > 0 || editedDir() !== null,
    saving,
    back: () => props.onDone(),
    close: () => props.onDiscardClose(),
  });

  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), leaving.guard);

  useTrailStep({
    label: () => "Add account",
    busy: saving,
    back: leaving.back,
    confirming: leaving.confirming,
  });

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (saving() || !props.connected) return;
    leaving.keep();
    setSaving(true);
    setError(null);
    setNameError(null);
    setDirError(null);
    try {
      const result = await props.onAdd({ name: name(), configDir: configDir() });
      if (result.ok) props.onDone();
      else if (result.field === "name" || (!result.field && !name().trim()))
        setNameError(result.error);
      else if (result.field === "configDir" || (!result.field && !configDir().trim()))
        setDirError(result.error);
      else setError(result.error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form class={parts.view} data-add-account-form onSubmit={(e) => void submit(e)}>
      <ErrorBanner class={parts.banner} message={error()} onDismiss={() => setError(null)} />
      <SettingsScroll class={parts.form}>
        <div class={formControls.field}>
          <label class={formControls.label} for={nameId}>
            Name
          </label>
          <input
            id={nameId}
            class={formControls.input}
            value={name()}
            placeholder="Alternate"
            disabled={saving()}
            autocomplete="off"
            spellcheck={false}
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
          <label class={formControls.label} for={dirId}>
            Config directory
          </label>
          <input
            id={dirId}
            class={`${formControls.input} ${parts.mono}`}
            value={configDir()}
            placeholder={`${dirPrefix()}alt`}
            disabled={saving()}
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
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
        </div>
      </SettingsScroll>
      <DialogFooter confirm={leaving.confirm()}>
        <Button type="button" variant="ghost" size="sm" disabled={saving()} onClick={leaving.back}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!props.connected || saving()}
          pending={slowSave()}
          aria-busy={saving() || undefined}
        >
          Add
        </Button>
      </DialogFooter>
    </form>
  );
}
