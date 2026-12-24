import { createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { errorText } from "../../lib/errorText";
import type { OverlayCloseReason } from "../../lib/interaction/overlay";
import { createDelayedPending } from "../../lib/pending";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { DialogFooter } from "./DialogFooter";
import { DialogHeader } from "./DialogHeader";
import form from "./FormControls.module.css";
import { ErrorBanner } from "./States";
import styles from "./NameDialog.module.css";
import { discardChangesConfirm } from "../../lib/settings/settingsDirtyGuard";

interface NameRequest {
  title: string;
  inputLabel: string;
  placeholder: string;
  maxLength: number;
  initialValue: string;
  submitLabel: string;
  errorFallback: string;
  normalize: (value: string) => string | null;
  returnFocus?: () => HTMLElement | null | undefined;
  onSubmit: (value: string) => void | Promise<void>;
}

const [request, setRequest] = createSignal<NameRequest | null>(null);

export const requestName = (next: NameRequest) => setRequest(next);

type NameGuard = (reason: OverlayCloseReason) => boolean;

interface NameFormProps {
  request: NameRequest;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onDone: () => void;
  onRegisterGuard: (guard: NameGuard | null) => void;
}

function NameForm(props: NameFormProps) {
  const initialValue = untrack(() => props.request.initialValue);
  const [value, setValue] = createSignal(initialValue);
  const saving = () => props.saving;
  const slow = createDelayedPending(saving);
  const [error, setError] = createSignal<string | null>(null);
  const [discard, setDiscard] = createSignal(false);
  let inputEl: HTMLInputElement | undefined;
  let disposed = false;

  const guard: NameGuard = (reason) => {
    if (reason === "escape" && discard()) {
      setDiscard(false);
      return true;
    }
    if (value() === initialValue) return false;
    setDiscard(true);
    return true;
  };
  createEffect(() => {
    const register = props.onRegisterGuard;
    register(guard);
    onCleanup(() => register(null));
  });

  onMount(() => {
    const raf = requestAnimationFrame(() => {
      inputEl?.focus();
      inputEl?.select();
    });
    onCleanup(() => cancelAnimationFrame(raf));
  });
  onCleanup(() => {
    disposed = true;
  });

  const submit = async () => {
    setDiscard(false);
    const next = props.request.normalize(value());
    if (!next || saving()) return;
    if (next === initialValue) {
      props.onDone();
      return;
    }
    props.onSaving(true);
    setError(null);
    try {
      await props.request.onSubmit(next);
      if (!disposed) props.onDone();
    } catch (err) {
      props.onSaving(false);
      if (disposed) return;
      setError(errorText(err, { fallback: props.request.errorFallback }));
      requestAnimationFrame(() => {
        const activeEl = document.activeElement;
        if (!activeEl || activeEl === document.body) inputEl?.focus();
      });
    }
  };

  const close = () => {
    if (!saving()) props.onDone();
  };

  return (
    <form
      class={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <DialogHeader
        title={props.request.title}
        closeLabel={`Close ${props.request.title}`}
        closeDisabled={saving()}
        onClose={() => {
          if (!saving() && !guard("dismiss")) props.onDone();
        }}
      />
      <div class={styles.body}>
        <input
          ref={(el) => {
            inputEl = el;
          }}
          type="text"
          class={form.input}
          maxLength={props.request.maxLength}
          placeholder={props.request.placeholder}
          aria-label={props.request.inputLabel}
          disabled={saving()}
          value={value()}
          onInput={(e) => {
            setDiscard(false);
            setValue(e.currentTarget.value);
            if (error()) setError(null);
          }}
        />
        <ErrorBanner message={error()} onDismiss={() => setError(null)} />
      </div>
      <DialogFooter
        confirm={
          discard()
            ? discardChangesConfirm(
                () => setDiscard(false),
                () => props.onDone(),
              )
            : null
        }
      >
        <Button variant="ghost" size="sm" disabled={saving()} onClick={close}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={saving() || !props.request.normalize(value())}
          pending={slow()}
          aria-busy={saving() || undefined}
        >
          {props.request.submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function NameDialogHost(props: { sheet: boolean }) {
  const [savingFor, setSavingFor] = createSignal<NameRequest | null>(null);
  const isSaving = () => savingFor() !== null && savingFor() === request();

  let guard: NameGuard | null = null;
  let lastReturnFocus: (() => HTMLElement | null | undefined) | undefined;
  const close = (reason: OverlayCloseReason) => {
    if (isSaving() || guard?.(reason)) return;
    setRequest(null);
  };

  return (
    <Dialog
      when={request()}
      sheet={props.sheet}
      expandForKeyboard
      class={styles.dialog}
      aria-label={request()?.title ?? ""}
      returnFocus={() => {
        const current = request();
        if (current) lastReturnFocus = current.returnFocus;
        return lastReturnFocus?.();
      }}
      canDismiss={() => !isSaving()}
      requestDismiss={() => !guard?.("dismiss")}
      onClose={close}
    >
      {(current) => {
        const saving = createMemo(() => savingFor() !== null && savingFor() === current());
        return (
          <NameForm
            request={current()}
            saving={saving()}
            onSaving={(next) => setSavingFor(next ? request() : null)}
            onDone={() => setRequest(null)}
            onRegisterGuard={(next) => {
              guard = next;
            }}
          />
        );
      }}
    </Dialog>
  );
}
