import { createMemo, Match, Show, Switch } from "solid-js";
import {
  formatResetPhrase,
  type OutOfQuotaCard as OutOfQuotaCardModel,
} from "../../lib/usage/apiKeyStore";
import { createDelayedPending } from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import { ApiKeyForm } from "../ui/ApiKeyForm";
import { AccountTag } from "../ui/AccountTag";
import { Button } from "../ui/Button";
import styles from "./OutOfQuotaCard.module.css";

interface OutOfQuotaCardProps {
  card: OutOfQuotaCardModel;
  hasKey: boolean;
  nowMs: number;
  connected: boolean;
  continuing: boolean;
  error: string | null;
  onSaveKey: (apiKey: string) => Promise<void>;
  onContinue: () => Promise<void>;
  onWait: () => void;
  accountTag?: string | null;
}

export function OutOfQuotaCard(props: OutOfQuotaCardProps) {
  const slow = createDelayedPending(() => props.continuing);

  const isClaude = () => props.card.harness === "claude";
  const unsupportedModel = () => props.card.harness === "antigravity" && props.card.claude;
  const title = () =>
    isClaude() || unsupportedModel() ? "Out of Claude quota" : "Out of Gemini quota";
  const until = () => {
    const reset = formatResetPhrase(props.card.resetsAt, props.nowMs);
    return reset ? `when your subscription ${reset}` : "when your quota resets";
  };

  const onSaveKey = createMemo(() => props.onSaveKey);
  const onContinue = createMemo(() => props.onContinue);

  const saveAndContinue = async (apiKey: string) => {
    haptic("commit");
    await onSaveKey()(apiKey);
    void onContinue()();
  };

  return (
    <section class={styles.card} aria-label={title()} data-out-of-quota={props.card.harness}>
      <div class={styles.text}>
        <span class={styles.heading}>
          <span class={styles.title}>{title()}</span>
          <AccountTag label={props.accountTag ?? null} />
        </span>
        <p class={styles.body}>
          <Switch>
            <Match when={unsupportedModel()}>
              Claude models can't run on a Gemini API key. Send again {until()}.
            </Match>
            <Match when={isClaude() && props.hasKey}>
              Continue on your Claude API key, billed per token.
            </Match>
            <Match when={isClaude() && !props.hasKey}>
              Add a Claude API key to continue now, billed per token.
            </Match>
            <Match when={props.hasKey}>Continue on your Gemini API key, billed per token.</Match>
            <Match when={!props.hasKey}>
              Add a Gemini API key to continue now, billed per token.
            </Match>
          </Switch>
        </p>
        <Show when={props.error}>
          {(message) => (
            <p class={styles.error} role="alert">
              {message()}
            </p>
          )}
        </Show>
      </div>
      <Switch>
        <Match when={unsupportedModel()}>
          <div class={styles.actions}>
            <Button variant="secondary" size="sm" onClick={() => props.onWait()}>
              Wait
            </Button>
          </div>
        </Match>
        <Match when={props.hasKey}>
          <div class={styles.actions}>
            <Button
              variant="ghost"
              size="sm"
              disabled={props.continuing}
              onClick={() => props.onWait()}
            >
              Wait
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={props.continuing || !props.connected}
              pending={slow()}
              aria-busy={props.continuing || undefined}
              onClick={() => {
                haptic("commit");
                void props.onContinue();
              }}
            >
              Continue on API key
            </Button>
          </div>
        </Match>
        <Match when={!props.hasKey}>
          <ApiKeyForm
            variant={props.card.harness}
            submitLabel="Save and continue"
            hint={
              isClaude()
                ? "Saved for Claude Code in Settings → Harnesses."
                : "Saved for Antigravity in Settings → Harnesses."
            }
            disabled={!props.connected}
            onSubmit={saveAndContinue}
            onCancel={() => props.onWait()}
            cancelLabel="Wait"
          />
        </Match>
      </Switch>
    </section>
  );
}
