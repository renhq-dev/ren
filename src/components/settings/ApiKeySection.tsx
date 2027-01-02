import {
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { bindEvent, bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { HARNESS_KEY_SPECS, isOnApiKey } from "../../lib/usage/apiKeyFallback";
import { createModeSwitch, formatKeySince, restartSummary } from "../../lib/usage/apiKeyModeSwitch";
import type { ApiKeyHarness } from "@ren/protocol/ren/credentials";
import type { ApiKeyStore } from "../../lib/usage/apiKeyStore";
import { createArmConfirm } from "../../lib/interaction/confirm";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isDisabled,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { hasPopover } from "../../lib/interaction/overlay";
import { closedTooltip } from "../../lib/interaction/tooltip";
import { errorText } from "../../lib/errorText";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import {
  createFocusWatch,
  focusIfResting,
  isRestingFocus,
} from "../../lib/settings/settingsListPage";
import { InlineExternalLink } from "../ui/InlineLink";
import { Button } from "../ui/Button";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner } from "../ui/Notice";
import { Switch as Toggle } from "../ui/Switch";
import { ArmedButton } from "../ui/ArmedButton";
import styles from "./ApiKeySection.module.css";
import { ExplainerHeading } from "./ExplainerHeading";
import { ownedRef } from "../../lib/ownedRef";
import { ApiKeyForm } from "../shared/ApiKeyForm";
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
  const removeWatch = createFocusWatch();
  const modeWatch = createFocusWatch();

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target;
    if (!(target instanceof Node)) return;
    if (formCardEl?.contains(target)) focusOwner = "form";
    else if (savedCardEl?.contains(target)) focusOwner = "saved";
    else focusOwner = null;
  };
  bindEvent(() => document, "focusin", onFocusIn, true);

  const target = () => (onKey() ? "subscription" : "key");
  const asking = createMemo(() => {
    const pending = change.pending();
    return pending?.target === target() ? pending : null;
  });
  const switchDisabled = () => change.busy() || removing() || !props.connected;

  const focusSavedPrimary = (preferReplace: boolean, anchor: () => HTMLElement | undefined) =>
    focusIfResting(
      () =>
        preferReplace && replaceBtn?.isConnected && !isDisabled(replaceBtn)
          ? replaceBtn
          : modeRow?.querySelector<HTMLElement>("[role=switch]"),
      { anchor },
    );

  const removal = createArmConfirm({
    targetKey: () => armKey(),
    onConfirm: () => {
      const initiator =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      void removeWatch.preserve({
        container: () => savedCardEl,
        initialOwned:
          focusOwner === "saved" || Boolean(initiator && savedCardEl?.contains(initiator)),
        run: async () => {
          setRemoving(true);
          setActionError(null);
          try {
            await props.store.removeKey();
            return true;
          } catch (err) {
            setActionError(t("settings.apiKey.removeFailed", { error: errorText(err) }));
            return false;
          } finally {
            setRemoving(false);
          }
        },
        onSettled: ({ owned, moved, value }) => {
          if (!value) {
            if (
              !moved &&
              owned &&
              removeBtn?.isConnected &&
              !isDisabled(removeBtn) &&
              isRestingFocus(removeBtn)
            ) {
              removeBtn.focus({ preventScroll: true });
            }
            return;
          }
          if (owned) {
            focusIfResting(() => formCardEl?.querySelector<HTMLElement>("input:not(:disabled)"), {
              anchor: () => formCardEl,
            });
          }
        },
      });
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
    focusIfResting(() => modeRow?.querySelector<HTMLElement>("[role=switch]"), {
      allowInside: () => modeRow,
    });
  const cancelSwitch = (e?: MouseEvent) => {
    if (e && isKeyboardActivation(e)) ignoreHeldKey("Enter");
    modeSwitchFocusOwned = false;
    change.cancel();
    focusToggle();
  };
  const toggleMode = (next: boolean) => {
    const initialOwned =
      Boolean(modeRow?.contains(document.activeElement)) || isRestingFocus(modeRow);
    modeSwitchFocusOwned = initialOwned;
    void modeWatch.preserve({
      container: () => modeRow,
      initialOwned,
      onOwnershipChange: (owned) => {
        modeSwitchFocusOwned = owned;
      },
      run: () => change.request(next ? "key" : "subscription"),
      onSettled: ({ owned }) => {
        if (owned && !asking()) focusToggle();
      },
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
    () => focusSavedPrimary(true, () => modeRow),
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
      focusSavedPrimary(wasReplacing, () => savedCardEl);
    }
  };

  const removeBtnRef = ownedRef<HTMLButtonElement>((el) => {
    removeBtn = el;
    return () => {
      if (removeBtn === el) removeBtn = undefined;
    };
  });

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
                <For keyed={false} each={copy().steps}>
                  {(step) => <li>{t(step())}</li>}
                </For>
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
                  ref={ownedRef((el) => {
                    formCardEl = el;
                    return () => {
                      if (formCardEl === el) formCardEl = undefined;
                    };
                  })}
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
                  ref={ownedRef((el) => {
                    savedCardEl = el;
                    return () => {
                      if (savedCardEl === el) savedCardEl = undefined;
                    };
                  })}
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
                            focusIfResting(() => el, {
                              allowInside: () => modeRow,
                              when: () => modeSwitchFocusOwned,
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
                          {(hint) => (
                            <span class={`${styles.hint} ${parts.mono}`} translate="no">
                              {hint()}
                            </span>
                          )}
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
                        ref={removeBtnRef}
                        class={parts.action}
                        disabled={removing() || change.busy() || !props.connected || onKey()}
                        data-tooltip={
                          onKey() ? t("settings.apiKey.removeDisabledTooltip") : undefined
                        }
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
