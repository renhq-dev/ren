import {
  createMemo,
  createSignal,
  createUniqueId,
  Index,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { bindEvent, bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import {
  formatKeySince,
  HARNESS_KEY_SPECS,
  isOnApiKey,
  restartSummary,
} from "../../lib/usage/apiKeyFallback";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import { createModeSwitch, type ApiKeyStore } from "../../lib/usage/apiKeyStore";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { isDisabled } from "../../lib/interaction/disabled";
import { ignoreHeldKey } from "../../lib/interaction/heldEnter";
import {
  blockRepeatedEnter,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/keyGuards";
import { hasPopover } from "../../lib/interaction/overlay";
import { closedTooltip } from "../../lib/interaction/tooltip";
import { errorText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import { InlineExternalLink } from "../ui/InlineLink";
import { Button } from "../ui/Button";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import { ArmedButton } from "../ui/ArmedButton";
import styles from "./ApiKeySection.module.css";
import { ExplainerHeading } from "./ExplainerHeading";
import { ApiKeyForm } from "../ui/ApiKeyForm";
import parts from "./SettingsParts.module.css";

export type ApiKeyControls = Pick<
  ApiKeyStore,
  | "view"
  | "loadError"
  | "switching"
  | "busy"
  | "switchFailure"
  | "retrySwitch"
  | "load"
  | "saveKey"
  | "removeKey"
  | "planModeSwitch"
  | "switchMode"
>;

type ApiKeyCopyKey =
  | "settings.apiKey.antigravity.heading"
  | "settings.apiKey.antigravity.step1"
  | "settings.apiKey.antigravity.step2"
  | "settings.apiKey.antigravity.step3"
  | "settings.apiKey.antigravity.step4"
  | "settings.apiKey.antigravity.subscriptionSubtitle"
  | "settings.apiKey.claude.heading"
  | "settings.apiKey.claude.step1"
  | "settings.apiKey.claude.step2"
  | "settings.apiKey.claude.step3"
  | "settings.apiKey.claude.step4"
  | "settings.apiKey.claude.subscriptionSubtitle";

type ApiKeyCopySpec = {
  readonly headingKey: ApiKeyCopyKey;
  readonly steps: readonly ApiKeyCopyKey[];
  readonly subscriptionSubtitleKey: ApiKeyCopyKey;
};

const COPY_KEYS: Record<ApiKeyHarness, ApiKeyCopySpec> = {
  antigravity: {
    headingKey: "settings.apiKey.antigravity.heading",
    steps: [
      "settings.apiKey.antigravity.step1",
      "settings.apiKey.antigravity.step2",
      "settings.apiKey.antigravity.step3",
      "settings.apiKey.antigravity.step4",
    ],
    subscriptionSubtitleKey: "settings.apiKey.antigravity.subscriptionSubtitle",
  },
  claude: {
    headingKey: "settings.apiKey.claude.heading",
    steps: [
      "settings.apiKey.claude.step1",
      "settings.apiKey.claude.step2",
      "settings.apiKey.claude.step3",
      "settings.apiKey.claude.step4",
    ],
    subscriptionSubtitleKey: "settings.apiKey.claude.subscriptionSubtitle",
  },
};

export function ApiKeySection(props: {
  harness: ApiKeyHarness;
  store: ApiKeyControls;
  connected: boolean;
}) {
  const copy = createMemo(() => COPY_KEYS[props.harness]);
  const armKey = createMemo(() => `${props.harness}-key`);
  const view = () => props.store.view();
  const onKey = createMemo(() => isOnApiKey(view()));
  const [replacing, setReplacing] = createKeyedSignal(onKey, () => false);
  const [removing, setRemoving] = createSignal(false);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const removingSlow = createDelayedPending(removing);
  const change = createModeSwitch(
    untrack(() => props.store),
    {
      harnessLabel: untrack(() => HARNESS_KEY_SPECS[props.harness].name),
    },
  );
  const restartingSlow = createDelayedPending(() => props.store.switching());
  const modeTitleId = createUniqueId();
  const modeDetailId = createUniqueId();
  let formCardEl: HTMLDivElement | undefined;
  let savedCardEl: HTMLDivElement | undefined;
  let modeRow: HTMLDivElement | undefined;
  let replaceBtn: HTMLButtonElement | undefined;
  let removeBtn: HTMLButtonElement | undefined;
  let focusOwner: "form" | "saved" | null = null;
  let modeSwitchFocusOwned = false;
  let stopRemoveWatch: (() => void) | null = null;
  let stopModeWatch: (() => void) | null = null;

  const isRestingFocus = (anchor?: HTMLElement) => {
    const active = document.activeElement;
    const dialog = (anchor ?? modeRow ?? formCardEl ?? savedCardEl)?.closest('[role="dialog"]');
    return !active || active === document.body || active === dialog;
  };

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target;
    if (!(target instanceof Node)) return;
    if (formCardEl?.contains(target)) focusOwner = "form";
    else if (savedCardEl?.contains(target)) focusOwner = "saved";
    else focusOwner = null;
  };
  bindEvent(() => document, "focusin", onFocusIn, true);
  onCleanup(() => {
    stopRemoveWatch?.();
    stopRemoveWatch = null;
    stopModeWatch?.();
    stopModeWatch = null;
  });

  const target = () => (onKey() ? "subscription" : "key");
  const asking = createMemo(() => {
    const pending = change.pending();
    return pending?.target === target() ? pending : null;
  });
  const switchDisabled = () => change.busy() || removing() || !props.connected;

  const removal = createArmConfirm({
    targetKey: () => armKey(),
    onConfirm: () => {
      const initiator =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const focusState = {
        owned: focusOwner === "saved" || Boolean(initiator && savedCardEl?.contains(initiator)),
        moved: false,
      };
      const onFocusMove = (e: FocusEvent) => {
        focusState.moved = e.target !== initiator;
        focusState.owned = e.target instanceof Node && Boolean(savedCardEl?.contains(e.target));
      };
      stopRemoveWatch?.();
      document.addEventListener("focusin", onFocusMove, true);
      const stopWatch = () => {
        document.removeEventListener("focusin", onFocusMove, true);
        if (stopRemoveWatch === stopWatch) stopRemoveWatch = null;
      };
      stopRemoveWatch = stopWatch;
      setRemoving(true);
      setActionError(null);
      void (async () => {
        let failed = false;
        try {
          await props.store.removeKey();
        } catch (err) {
          failed = true;
          setActionError(t("settings.apiKey.removeFailed", { error: errorText(err) }));
        } finally {
          stopWatch();
          setRemoving(false);
        }
        if (failed) {
          if (
            !focusState.moved &&
            focusState.owned &&
            removeBtn?.isConnected &&
            !isDisabled(removeBtn) &&
            isRestingFocus(removeBtn)
          ) {
            removeBtn.focus({ preventScroll: true });
          }
          return;
        }
        if (focusState.owned) {
          queueMicrotask(() => {
            if (!isRestingFocus(formCardEl)) return;
            formCardEl?.querySelector<HTMLElement>("input:not(:disabled)")?.focus({
              preventScroll: true,
            });
          });
        }
      })();
    },
  });

  const modeTitle = () => {
    if (!asking()) return t("settings.apiKey.useApiKey");
    return onKey()
      ? t("settings.apiKey.switchBackConfirmTitle")
      : t("settings.apiKey.useApiKeyConfirmTitle");
  };
  const failed = () => (asking() || restartingSlow() ? null : change.failure());
  const modeDetail = () => {
    const plan = asking();
    if (plan) return restartSummary(plan);
    if (restartingSlow()) return t("settings.apiKey.restartingThreads");
    return (
      failed()?.message ??
      (onKey() ? formatKeySince(view()?.keySince ?? null) : t(copy().subscriptionSubtitleKey))
    );
  };

  const focusToggle = () =>
    queueMicrotask(() => {
      const active = document.activeElement;
      if (active && !modeRow?.contains(active) && !isRestingFocus(modeRow)) return;
      modeRow?.querySelector<HTMLElement>("[role=switch]")?.focus({ preventScroll: true });
    });
  const cancelSwitch = (e?: MouseEvent) => {
    if (e && isKeyboardActivation(e)) ignoreHeldKey("Enter");
    modeSwitchFocusOwned = false;
    change.cancel();
    focusToggle();
  };
  const toggleMode = (next: boolean) => {
    const active = document.activeElement;
    let owned = Boolean(modeRow?.contains(active)) || isRestingFocus(modeRow);
    modeSwitchFocusOwned = owned;
    const onFocusMove = (ev: FocusEvent) => {
      const inRow = ev.target instanceof Node && Boolean(modeRow?.contains(ev.target));
      owned = inRow;
      modeSwitchFocusOwned = inRow;
    };
    stopModeWatch?.();
    document.addEventListener("focusin", onFocusMove, true);
    stopModeWatch = () => {
      document.removeEventListener("focusin", onFocusMove, true);
    };
    void change
      .request(next ? "key" : "subscription")
      .finally(() => {
        stopModeWatch?.();
        stopModeWatch = null;
      })
      .then(() => {
        if (owned && !asking()) focusToggle();
      });
  };
  const confirmSwitch = (e: MouseEvent) => {
    if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
    modeSwitchFocusOwned = false;
    haptic("confirm");
    void change.confirm().then(focusToggle);
  };

  const editingKey = () => !view()?.hasKey || replacing();
  const hiddenFailure = () => (editingKey() ? change.failure() : null);
  bindObserver(editingKey, () => {
    change.cancel();
  });
  bindObserver(
    () => !replacing(),
    () => {
      queueMicrotask(() => {
        const active = document.activeElement;
        const dialog = modeRow?.closest('[role="dialog"]');
        if (active && active !== document.body && active !== dialog) return;
        const target =
          replaceBtn && replaceBtn.isConnected && !isDisabled(replaceBtn)
            ? replaceBtn
            : modeRow?.querySelector<HTMLElement>("[role=switch]");
        target?.focus({ preventScroll: true });
      });
    },
    { defer: true },
  );

  const onEscapeKeyDown = (e: KeyboardEvent) => {
    if (
      e.key !== "Escape" ||
      e.defaultPrevented ||
      e.repeat ||
      closedTooltip(e) ||
      isImeKeyEvent(e) ||
      hasPopover() ||
      removal.isArmed()
    ) {
      return;
    }
    e.preventDefault();
    cancelSwitch();
  };
  bindEvent(() => (asking() ? document : null), "keydown", onEscapeKeyDown, true);

  const save = async (apiKey: string) => {
    const wasReplacing = replacing();
    const hadFormFocus =
      focusOwner === "form" || Boolean(formCardEl?.contains(document.activeElement));
    await props.store.saveKey(apiKey);
    setReplacing(false);
    if (hadFormFocus && focusOwner === "form") {
      queueMicrotask(() => {
        if (!isRestingFocus(savedCardEl)) return;
        const target =
          wasReplacing && replaceBtn && replaceBtn.isConnected && !isDisabled(replaceBtn)
            ? replaceBtn
            : modeRow?.querySelector<HTMLElement>("[role=switch]");
        target?.focus({ preventScroll: true });
      });
    }
  };

  return (
    <>
      <Show when={!view() && props.store.loadError()}>
        {(message) => (
          <ErrorBanner
            class={parts.listInset}
            message={message()}
            action={t("settings.actions.retry")}
            onAction={() => void props.store.load().catch(() => {})}
          />
        )}
      </Show>
      <Show when={view()}>
        {(current) => (
          <>
            <ExplainerHeading
              heading={t(copy().headingKey)}
              title={t("settings.apiKey.howItWorks")}
            >
              <ol>
                <Index each={copy().steps}>{(step) => <li>{t(step())}</li>}</Index>
              </ol>
            </ExplainerHeading>
            <ErrorBanner
              class={parts.listInset}
              message={
                actionError() ??
                change.error() ??
                hiddenFailure()?.message ??
                props.store.loadError()
              }
              action={actionError() || change.error() ? undefined : t("settings.actions.retry")}
              dismissible
              onAction={() => {
                if (hiddenFailure()) change.retry();
                else void props.store.load().catch(() => {});
              }}
              onDismiss={() => {
                if (!actionError() && !change.error()) return;
                setActionError(null);
                change.dismissError();
              }}
            />
            <Switch>
              <Match when={editingKey()}>
                <div
                  ref={(el) => {
                    formCardEl = el;
                    onCleanup(() => {
                      if (formCardEl === el) formCardEl = undefined;
                    });
                  }}
                  class={list.groupCard}
                  data-api-key="form"
                >
                  <ApiKeyForm
                    variant={props.harness}
                    class={styles.form}
                    submitLabel={t("common.actions.save")}
                    hint={replacing() ? undefined : t("settings.apiKey.formHint")}
                    disabled={!props.connected}
                    autofocus={replacing()}
                    onSubmit={save}
                    onCancel={replacing() ? () => setReplacing(false) : undefined}
                  />
                </div>
              </Match>
              <Match when={current().hasKey}>
                <div
                  ref={(el) => {
                    savedCardEl = el;
                    onCleanup(() => {
                      if (savedCardEl === el) savedCardEl = undefined;
                    });
                  }}
                  class={list.groupCard}
                  data-api-key="saved"
                >
                  <div
                    ref={(el) => {
                      modeRow = el;
                    }}
                    class={`${list.row} ${styles.mode}`}
                  >
                    <span class={`${list.body} ${styles.modeText}`} aria-live="polite">
                      <span id={modeTitleId} class={list.title}>
                        {modeTitle()}
                      </span>
                      <span
                        id={modeDetailId}
                        class={`${list.subtitle} ${styles.detail} ${failed() ? styles.failed : ""}`}
                      >
                        {modeDetail()}
                      </span>
                    </span>
                    <Show
                      when={asking()}
                      fallback={
                        <span class={`${styles.trail} ${styles.modeActions}`}>
                          <Show when={change.failure()}>
                            <Button
                              variant="secondary"
                              size="sm"
                              class={parts.action}
                              disabled={switchDisabled()}
                              onClick={change.retry}
                            >
                              {t("settings.actions.retry")}
                            </Button>
                          </Show>
                          <Toggle
                            checked={onKey()}
                            disabled={removing() || !props.connected}
                            aria-disabled={change.busy() ? "true" : undefined}
                            aria-label={t("settings.apiKey.useApiKey")}
                            aria-describedby={modeDetailId}
                            onChange={toggleMode}
                          />
                        </span>
                      }
                    >
                      <span
                        class={`${styles.trail} ${styles.modeActions}`}
                        role="group"
                        aria-labelledby={modeTitleId}
                      >
                        <Button
                          ref={(el) =>
                            queueMicrotask(() => {
                              if (!modeSwitchFocusOwned) return;
                              if (
                                !modeRow?.contains(document.activeElement) &&
                                !isRestingFocus(modeRow)
                              ) {
                                return;
                              }
                              el.focus({ preventScroll: true });
                            })
                          }
                          variant="ghost"
                          size="sm"
                          class={parts.action}
                          onKeyDown={(e) => {
                            blockRepeatedEnter(e);
                          }}
                          onClick={(e) => cancelSwitch(e)}
                        >
                          {t("common.actions.cancel")}
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          class={parts.action}
                          disabled={switchDisabled()}
                          onKeyDown={(e) => {
                            blockRepeatedEnter(e);
                          }}
                          onClick={(e) => confirmSwitch(e)}
                        >
                          {onKey()
                            ? t("settings.apiKey.switchBack")
                            : t("settings.apiKey.useApiKey")}
                        </Button>
                      </span>
                    </Show>
                  </div>
                  <div class={list.row}>
                    <span class={list.body}>
                      <span class={list.title}>{t("settings.dictation.gemini.apiKeyLabel")}</span>
                      <span class={`${list.subtitle} ${styles.spend}`}>
                        <Show when={current().hint}>
                          {(hint) => <span class={`${styles.hint} ${parts.mono}`}>{hint()}</span>}
                        </Show>
                        {t("settings.apiKey.billedPerToken")}
                        <InlineExternalLink href={HARNESS_KEY_SPECS[props.harness].spendUrl} muted>
                          {t("settings.apiKey.spend")}
                        </InlineExternalLink>
                      </span>
                    </span>
                    <span class={styles.trail}>
                      <Button
                        ref={(el) => {
                          replaceBtn = el;
                        }}
                        variant="ghost"
                        size="sm"
                        class={parts.action}
                        disabled={removing() || removal.isArmed() || change.busy() || onKey()}
                        data-tooltip={
                          onKey() ? t("settings.apiKey.replaceDisabledTooltip") : undefined
                        }
                        onKeyDown={(e) => {
                          blockRepeatedEnter(e);
                        }}
                        onClick={(e) => {
                          if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
                          setReplacing(true);
                        }}
                      >
                        {t("settings.apiKey.replace")}
                      </Button>
                      <ArmedButton
                        ref={(el) => {
                          removeBtn = el;
                          onCleanup(() => {
                            if (removeBtn === el) removeBtn = undefined;
                          });
                        }}
                        class={parts.action}
                        disabled={removing() || change.busy() || !props.connected}
                        pending={removingSlow()}
                        confirm={removal}
                        armKey={armKey()}
                        label={t("settings.actions.remove")}
                        confirmLabel={t("settings.actions.confirmRemove")}
                        acting={removing()}
                      />
                    </span>
                  </div>
                </div>
              </Match>
            </Switch>
          </>
        )}
      </Show>
    </>
  );
}
