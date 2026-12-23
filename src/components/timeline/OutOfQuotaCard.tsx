import { createMemo, Show } from "solid-js";
import TimerReset from "lucide-solid/icons/timer-reset";
import {
  formatResetPhrase,
  type OutOfQuotaCard as OutOfQuotaCardModel,
} from "../../lib/usage/apiKeyStore";
import { formatUsageReset } from "../../lib/usage/usageFormat";
import { createDelayedPending } from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import { AccountTag } from "../ui/AccountTag";
import { ApiKeyForm } from "../ui/ApiKeyForm";
import { Button } from "../ui/Button";
import { EditorialCompactCard } from "../ui/EditorialCard";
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
  as?: "h2" | "h3";
}

export function OutOfQuotaCard(props: OutOfQuotaCardProps) {
  const slow = createDelayedPending(() => props.continuing);

  const isClaude = createMemo(() => props.card.harness === "claude");
  const unsupportedModel = createMemo(
    () => props.card.harness === "antigravity" && props.card.claude,
  );
  const title = createMemo(() =>
    isClaude() || unsupportedModel() ? "Out of Claude quota" : "Out of Gemini quota",
  );
  const resetPhrase = createMemo(() => formatResetPhrase(props.card.resetsAt, props.nowMs));
  const resetInfo = createMemo(() =>
    resetPhrase() ? formatUsageReset(props.card.resetsAt, props.nowMs) : null,
  );
  const resetBadge = createMemo(() => {
    const info = resetInfo();
    return info ? (
      <span data-out-of-quota-reset="" data-tooltip={info.label}>
        {info.tooltip}
      </span>
    ) : undefined;
  });
  const accountTag = createMemo(() =>
    props.accountTag?.trim() ? <AccountTag label={props.accountTag} /> : undefined,
  );
  const until = createMemo(() => {
    const reset = resetPhrase();
    return reset ? `when your subscription ${reset}` : "when your quota resets";
  });
  const detail = createMemo(() => {
    if (unsupportedModel()) {
      return `Claude models can't run on a Gemini API key. Send again ${until()}.`;
    }
    if (isClaude()) {
      return props.hasKey
        ? "Continue on your Claude API key, billed per token."
        : "Add a Claude API key to continue now, billed per token.";
    }
    return props.hasKey
      ? "Continue on your Gemini API key, billed per token."
      : "Add a Gemini API key to continue now, billed per token.";
  });
  const meta = createMemo(() =>
    !unsupportedModel() && props.hasKey ? "Saved in Settings › Harnesses" : undefined,
  );
  const formHint = createMemo(() =>
    isClaude()
      ? "Saved for Claude Code in Settings › Harnesses."
      : "Saved for Antigravity in Settings › Harnesses.",
  );

  const onSaveKey = createMemo(() => props.onSaveKey);
  const onContinue = createMemo(() => props.onContinue);
  const onWait = createMemo(() => props.onWait);

  const saveAndContinue = async (apiKey: string) => {
    haptic("commit");
    await onSaveKey()(apiKey);
    void onContinue()();
  };

  const actions = createMemo(() => {
    if (unsupportedModel()) {
      return (
        <Button variant="secondary" size="sm" onClick={() => onWait()()}>
          Wait
        </Button>
      );
    }
    if (!props.hasKey) return undefined;
    return (
      <>
        <Button variant="ghost" size="sm" disabled={props.continuing} onClick={() => onWait()()}>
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
            void onContinue()();
          }}
        >
          Continue on API key
        </Button>
      </>
    );
  });

  return (
    <div class={styles.wrap} data-out-of-quota={props.card.harness}>
      <EditorialCompactCard
        as={props.as ?? "h3"}
        tone="warn"
        icon={<TimerReset size={15} strokeWidth={1.85} aria-hidden="true" />}
        title={title()}
        tag={accountTag()}
        badge={resetBadge()}
        detail={detail()}
        meta={meta()}
        actions={actions()}
      >
        <Show when={props.error}>
          {(message) => (
            <p class={styles.error} role="alert" data-selectable="true">
              {message()}
            </p>
          )}
        </Show>
        <Show when={!unsupportedModel() && !props.hasKey}>
          <ApiKeyForm
            variant={props.card.harness}
            submitLabel="Save and continue"
            hint={formHint()}
            disabled={!props.connected}
            onSubmit={saveAndContinue}
            onCancel={() => onWait()()}
            cancelLabel="Wait"
          />
        </Show>
      </EditorialCompactCard>
    </div>
  );
}
