import { createMemo, createSignal, createUniqueId, onCleanup, onSettled, Show } from "solid-js";
import { normalizeKey } from "@ren/protocol/ren/credentials";
import { CLAUDE_CONSOLE_KEYS_URL, GEMINI_KEY_URL } from "../../lib/usage/apiKeyFallback";
import { errorText } from "../../lib/errorText";
import { i18n, t } from "../../lib/i18n/runtime";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { createDelayedPending } from "../../lib/pending";
import { Button } from "../ui/Button";
import { InlineExternalLink } from "../ui/InlineLink";
import formControls from "../ui/FormControls.module.css";
import styles from "./ApiKeyForm.module.css";

interface ApiKeyFormProps {
  variant?: "antigravity" | "claude";
  layout?: "inline" | "footer";
  submitLabel: string;
  hint?: string | undefined;
  disabled?: boolean;
  blockedReason?: string | undefined;
  autofocus?: boolean;
  class?: string | undefined;
  onSubmit: (apiKey: string) => Promise<void>;
  onCancel?: (() => void) | undefined;
  cancelLabel?: string;
}

type ApiKeyFormError = { kind: "empty" } | { kind: "submit"; err: unknown };

export function ApiKeyForm(props: ApiKeyFormProps) {
  const hintId = createUniqueId();
  const isClaude = () => props.variant === "claude";
  const isFooter = () => props.layout === "footer";
  const [value, setValue] = createSignal("");
  const [errorState, setErrorState] = createSignal<ApiKeyFormError | null>(null);
  const error = createMemo(() => {
    const current = errorState();
    if (!current) return null;
    if (current.kind === "empty") return t("ui.apiKeyForm.emptyError");
    return errorText(current.err, {
      fallback: t("ui.apiKeyForm.saveFailed"),
      translator: i18n(),
    });
  });
  const [saving, setSaving] = createSignal(false);
  const slow = createDelayedPending(saving);
  let formEl: HTMLFormElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let submitBtnEl: HTMLButtonElement | undefined;
  let stopFocusWatch: (() => void) | null = null;

  onSettled(() => {
    if (props.autofocus) inputEl?.focus({ preventScroll: true });
  });
  onCleanup(() => {
    stopFocusWatch?.();
    stopFocusWatch = null;
  });

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (props.disabled || saving()) return;
    const apiKey = normalizeKey(value());
    if (!apiKey) {
      setErrorState({ kind: "empty" });
      inputEl?.focus();
      return;
    }
    const initiator = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let owned = Boolean(initiator && formEl?.contains(initiator));
    const onFocusMove = (ev: FocusEvent) => {
      if (ev.target !== initiator) owned = false;
    };
    stopFocusWatch?.();
    document.addEventListener("focusin", onFocusMove, true);
    const stopWatch = () => {
      document.removeEventListener("focusin", onFocusMove, true);
      if (stopFocusWatch === stopWatch) stopFocusWatch = null;
    };
    stopFocusWatch = stopWatch;
    setSaving(true);
    setErrorState(null);
    let failed = false;
    try {
      await props.onSubmit(apiKey);
      setValue("");
    } catch (err) {
      failed = true;
      setErrorState({ kind: "submit", err });
    } finally {
      stopWatch();
      setSaving(false);
    }
    if (failed && owned) {
      queueMicrotask(() => {
        if (!inputEl?.isConnected) return;
        const active = document.activeElement;
        const dialog = formEl?.closest('[role="dialog"]');
        if (!active || active === document.body || active === dialog || active === initiator) {
          inputEl.focus({ preventScroll: true });
        }
      });
    }
  };

  const renderCreateKeyLink = () => (
    <InlineExternalLink href={isClaude() ? CLAUDE_CONSOLE_KEYS_URL : GEMINI_KEY_URL}>
      {isClaude() ? t("ui.apiKeyForm.createClaudeKey") : t("ui.apiKeyForm.createGeminiKey")}
    </InlineExternalLink>
  );

  const renderActionButtons = (cancelVariant: "ghost" | "secondary") => (
    <>
      <Show when={props.onCancel}>
        {(cancel) => (
          <Button
            type="button"
            variant={cancelVariant}
            size="sm"
            disabled={saving()}
            onKeyDown={(e) => {
              blockRepeatedEnter(e);
            }}
            onClick={(e) => {
              if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
              cancel()();
            }}
          >
            {props.cancelLabel ?? t("common.actions.cancel")}
          </Button>
        )}
      </Show>
      <Button
        ref={(el) => {
          submitBtnEl = el;
        }}
        type="submit"
        variant="primary"
        size="sm"
        disabled={props.disabled || saving() || !value().trim()}
        data-tooltip={props.blockedReason}
        aria-description={props.blockedReason}
        pending={slow()}
        aria-busy={saving() ? "true" : undefined}
        onKeyDown={(e) => {
          blockRepeatedEnter(e);
        }}
      >
        {props.submitLabel}
      </Button>
    </>
  );

  return (
    <form
      ref={(el) => {
        formEl = el;
      }}
      class={`${styles.form} ${isFooter() ? styles.formFooter : ""} ${props.class ?? ""}`}
      onKeyDown={(e) => {
        if (isImeKeyEvent(e) || e.key !== "Enter" || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.target !== inputEl && e.target !== submitBtnEl) return;
        if (blockRepeatedEnter(e)) return;
        if (!props.disabled && !saving() && normalizeKey(value())) {
          ignoreHeldKey("Enter");
        }
      }}
      onSubmit={(e) => void submit(e)}
    >
      <input
        ref={(el) => {
          inputEl = el;
        }}
        name={isClaude() ? "claude-api-key" : "gemini-api-key"}
        class={formControls.input}
        type="password"
        autocomplete="new-password"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="done"
        placeholder={isClaude() ? "sk-ant-…" : t("ui.apiKeyForm.geminiPlaceholder")}
        aria-label={
          isClaude() ? t("ui.apiKeyForm.claudeAriaLabel") : t("ui.apiKeyForm.geminiAriaLabel")
        }
        aria-invalid={error() ? "true" : undefined}
        aria-describedby={hintId}
        value={value()}
        disabled={saving()}
        onInput={(e) => {
          setValue(e.currentTarget.value);
          setErrorState(null);
        }}
      />
      <Show when={!isFooter()}>
        <div class={styles.actions}>{renderActionButtons("ghost")}</div>
      </Show>
      <p id={hintId} class={styles.hint}>
        <Show when={error()} fallback={<span>{props.hint}</span>}>
          {(message) => (
            <span class={styles.error} role="alert">
              {message()}
            </span>
          )}
        </Show>
        <Show when={!isFooter()}>{renderCreateKeyLink()}</Show>
      </p>
      <Show when={isFooter()}>
        <div class={styles.footer}>
          {renderCreateKeyLink()}
          <div class={styles.footerActions}>{renderActionButtons("secondary")}</div>
        </div>
      </Show>
    </form>
  );
}
