import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { errorText } from "../../lib/errorText";
import { i18n, t } from "../../lib/i18n/runtime";
import { clearNameRequest, nameRequest, type NameRequest } from "../../lib/interaction/namePrompt";
import type { OverlayCloseReason } from "../../lib/interaction/overlay";
import { createDelayedPending } from "../../lib/pending";
import { createAnimationFrames } from "../../lib/platform/clock";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { DialogFooter } from "../ui/DialogFooter";
import { DialogHeader } from "../ui/DialogHeader";
import form from "../ui/FormControls.module.css";
import { ErrorBanner } from "../ui/Notice";
import styles from "./NameDialog.module.css";
import { discardChangesConfirm } from "../../lib/settings/settingsDirtyGuard";

type NameGuard = (reason: OverlayCloseReason) => boolean;

interface NameFormProps {
  request: NameRequest;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onDone: () => void;
  onRegisterGuard: (guard: NameGuard | null) => void;
}

function NameForm(props: NameFormProps) {
  const frames = createAnimationFrames();
  const errorId = createUniqueId();
  const hintId = createUniqueId();
  const initialValue = untrack(() => props.request.initialValue);
  const [value, setValue] = createSignal(initialValue);
  const normalized = createMemo(() => props.request.normalize(value()));
  const dirty = createMemo(() =>
    props.request.allowEmpty ? normalized() !== initialValue.trim() : value() !== initialValue,
  );
  const canSubmit = createMemo(() =>
    props.request.allowEmpty ? dirty() && normalized() !== null : Boolean(normalized()),
  );
  const saving = () => props.saving;
  const slow = createDelayedPending(saving);
  const [submitError, setSubmitError] = createSignal<{ err: unknown } | null>(null);
  const error = createMemo(() => {
    const failure = submitError();
    return failure
      ? errorText(failure.err, { fallback: props.request.errorFallback, translator: i18n() })
      : null;
  });
  const [discard, setDiscard] = createSignal(false);
  let inputEl: HTMLInputElement | undefined;
  let disposed = false;
  let submitting = false;

  const guard: NameGuard = (reason) => {
    if (reason === "escape" && discard()) {
      setDiscard(false);
      return true;
    }
    if (!dirty()) return false;
    setDiscard(true);
    return true;
  };
  createEffect(
    () => props.onRegisterGuard,
    (register) => {
      register(guard);
      return () => register(null);
    },
  );

  onSettled(() => {
    const raf = requestAnimationFrame(() => {
      inputEl?.focus();
      inputEl?.select();
    });
    return () => cancelAnimationFrame(raf);
  });
  onCleanup(() => {
    disposed = true;
  });

  const submit = async () => {
    setDiscard(false);
    const next = normalized();
    if (submitting || !canSubmit() || next === null) return;
    if (next === initialValue) {
      props.onDone();
      return;
    }
    submitting = true;
    props.onSaving(true);
    setSubmitError(null);
    try {
      await props.request.onSubmit(next);
      if (!disposed) props.onDone();
    } catch (err) {
      submitting = false;
      props.onSaving(false);
      if (disposed) return;
      setSubmitError({ err });
      frames.replace(() => {
        const activeEl = document.activeElement;
        if (!activeEl || activeEl === document.body) inputEl?.focus();
      });
    }
  };

  const close = () => {
    if (!saving() && !guard("dismiss")) props.onDone();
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
        closeLabel={t("ui.nameDialog.closeTitle", { title: props.request.title })}
        closeDisabled={saving()}
        onClose={close}
      />
      <div class={styles.body}>
        <input
          ref={(el) => {
            inputEl = el;
          }}
          type="text"
          class={form.input}
          enterkeyhint="done"
          maxlength={props.request.maxLength}
          placeholder={props.request.placeholder}
          aria-label={props.request.inputLabel}
          aria-describedby={
            [props.request.hint && hintId, error() && errorId].filter(Boolean).join(" ") ||
            undefined
          }
          disabled={saving()}
          value={value()}
          onInput={(e) => {
            setDiscard(false);
            setValue(e.currentTarget.value);
            if (submitError()) setSubmitError(null);
          }}
        />
        <Show when={props.request.hint} keyed>
          {(hint) => (
            <p id={hintId} class={form.hint}>
              {hint()}
            </p>
          )}
        </Show>
        <ErrorBanner messageId={errorId} message={error()} onDismiss={() => setSubmitError(null)} />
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
          {t("common.actions.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={saving() || !canSubmit()}
          pending={slow()}
          aria-busy={saving() ? "true" : undefined}
        >
          {props.request.submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function NameDialogHost(props: { sheet: boolean }) {
  const [savingFor, setSavingFor] = createSignal<NameRequest | null>(null);
  const isSaving = () => savingFor() !== null && savingFor() === nameRequest();

  let guard: NameGuard | null = null;
  let lastReturnFocus: (() => HTMLElement | null | undefined) | undefined;
  const close = (reason: OverlayCloseReason) => {
    if (isSaving() || guard?.(reason)) return;
    clearNameRequest();
  };

  return (
    <Dialog
      when={nameRequest()}
      sheet={props.sheet}
      expandForKeyboard
      class={styles.dialog}
      aria-label={nameRequest()?.title ?? ""}
      returnFocus={() => {
        const current = nameRequest();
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
            onSaving={(next) => setSavingFor(next ? nameRequest() : null)}
            onDone={clearNameRequest}
            onRegisterGuard={(next) => {
              guard = next;
            }}
          />
        );
      }}
    </Dialog>
  );
}
