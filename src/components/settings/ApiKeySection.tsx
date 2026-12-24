import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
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
import { isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { closedTooltip } from "../../lib/interaction/tooltip";
import { errorText } from "../../lib/errorText";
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

const COPY: Record<
  ApiKeyHarness,
  { heading: string; steps: readonly string[]; subscriptionSubtitle: string }
> = {
  antigravity: {
    heading: "Gemini API key",
    steps: [
      "Threads run on your Google AI subscription as usual.",
      "When one runs out, Continue on API key picks up in the same thread, billed per token.",
      "Turn Use API key on or off here anytime. It applies to every Antigravity thread.",
      "Claude models through Antigravity run only on the subscription.",
    ],
    subscriptionSubtitle: "Using your Google AI subscription",
  },
  claude: {
    heading: "Claude API key",
    steps: [
      "Threads run on your Claude subscription as usual.",
      "When one runs out, Continue on API key picks up in the same thread, billed per token.",
      "Turn Use API key on or off here anytime. It applies to threads on this host's default Claude Code account.",
      "Alternate accounts stay on their own sign-in.",
    ],
    subscriptionSubtitle: "Using your Claude subscription",
  },
};

export function ApiKeySection(props: {
  harness: ApiKeyHarness;
  store: ApiKeyControls;
  connected: boolean;
}) {
  const copy = createMemo(() => COPY[props.harness]);
  const armKey = createMemo(() => `${props.harness}-key`);
  const [replacing, setReplacing] = createSignal(false);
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
  let modeRow: HTMLDivElement | undefined;
  let replaceBtn: HTMLButtonElement | undefined;

  const view = () => props.store.view();
  const onKey = () => isOnApiKey(view());
  const target = () => (onKey() ? "subscription" : "key");
  const asking = createMemo(() => {
    const pending = change.pending();
    return pending?.target === target() ? pending : null;
  });
  const switchDisabled = () => change.busy() || removing() || !props.connected;

  const removal = createArmConfirm({
    targetKey: () => armKey(),
    onConfirm: () => {
      setRemoving(true);
      setActionError(null);
      void (async () => {
        try {
          await props.store.removeKey();
        } catch (err) {
          setActionError(`Couldn't remove the key. ${errorText(err)}`);
        } finally {
          setRemoving(false);
        }
      })();
    },
  });

  const modeTitle = () => {
    if (!asking()) return "Use API key";
    return onKey() ? "Switch back to subscription?" : "Use API key?";
  };
  const failed = () => (asking() || restartingSlow() ? null : change.failure());
  const modeDetail = () => {
    const plan = asking();
    if (plan) return restartSummary(plan);
    if (restartingSlow()) return "Restarting threads…";
    return (
      failed()?.message ??
      (onKey() ? formatKeySince(view()?.keySince ?? null) : copy().subscriptionSubtitle)
    );
  };

  const focusToggle = () =>
    queueMicrotask(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !modeRow?.contains(active)) return;
      modeRow?.querySelector<HTMLElement>("[role=switch]")?.focus({ preventScroll: true });
    });
  const cancelSwitch = () => {
    change.cancel();
    focusToggle();
  };
  const toggleMode = (next: boolean) =>
    void change.request(next ? "key" : "subscription").then(focusToggle);
  const confirmSwitch = () => {
    haptic("confirm");
    void change.confirm().then(focusToggle);
  };

  const editingKey = () => !view()?.hasKey || replacing();
  const hiddenFailure = () => (editingKey() ? change.failure() : null);
  createEffect(() => {
    if (onKey()) setReplacing(false);
  });
  createEffect(() => {
    if (editingKey()) change.cancel();
  });
  createEffect(
    on(
      replacing,
      (next, prev) => {
        if (!prev || next) return;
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
    ),
  );

  createEffect(() => {
    if (!asking()) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || closedTooltip(e) || isImeKeyEvent(e)) return;
      e.preventDefault();
      cancelSwitch();
    };
    document.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown, true));
  });

  const save = async (apiKey: string) => {
    await props.store.saveKey(apiKey);
    setReplacing(false);
  };

  return (
    <>
      <Show when={!view() && props.store.loadError()}>
        {(message) => (
          <ErrorBanner
            class={parts.listInset}
            message={message()}
            action="Retry"
            onAction={() => void props.store.load().catch(() => {})}
          />
        )}
      </Show>
      <Show when={view()}>
        {(current) => (
          <>
            <ExplainerHeading heading={copy().heading} title="How the API key works">
              <ol>
                <For each={copy().steps}>{(step) => <li>{step}</li>}</For>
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
              action={actionError() || change.error() ? undefined : "Retry"}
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
                <div class={list.groupCard} data-api-key="form">
                  <ApiKeyForm
                    variant={props.harness}
                    class={styles.form}
                    submitLabel="Save"
                    hint={
                      replacing()
                        ? undefined
                        : "Used only once you turn it on or continue a thread that ran out."
                    }
                    disabled={!props.connected}
                    autofocus={replacing()}
                    onSubmit={save}
                    onCancel={replacing() ? () => setReplacing(false) : undefined}
                  />
                </div>
              </Match>
              <Match when={current().hasKey}>
                <div class={list.groupCard} data-api-key="saved">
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
                              Retry
                            </Button>
                          </Show>
                          <Toggle
                            checked={onKey()}
                            disabled={switchDisabled()}
                            aria-label="Use API key"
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
                          ref={(el) => queueMicrotask(() => el.focus({ preventScroll: true }))}
                          variant="ghost"
                          size="sm"
                          class={parts.action}
                          onClick={cancelSwitch}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          class={parts.action}
                          disabled={switchDisabled()}
                          onClick={confirmSwitch}
                        >
                          {onKey() ? "Switch back" : "Use API key"}
                        </Button>
                      </span>
                    </Show>
                  </div>
                  <div class={list.row}>
                    <span class={list.body}>
                      <span class={list.title}>API key</span>
                      <span class={`${list.subtitle} ${styles.spend}`}>
                        <Show when={current().hint}>
                          {(hint) => <span class={`${styles.hint} ${parts.mono}`}>{hint()}</span>}
                        </Show>
                        Billed per token
                        <InlineExternalLink
                          href={HARNESS_KEY_SPECS[props.harness].spendUrl}
                          tone="muted"
                        >
                          Spend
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
                        data-tooltip={onKey() ? "Switch back before replacing the key" : undefined}
                        onClick={() => setReplacing(true)}
                      >
                        Replace
                      </Button>
                      <ArmedButton
                        class={parts.action}
                        disabled={removing() || change.busy() || !props.connected}
                        pending={removingSlow()}
                        confirm={removal}
                        armKey={armKey()}
                        label="Remove"
                        confirmLabel="Confirm remove"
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
