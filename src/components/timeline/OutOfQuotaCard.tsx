import { createMemo, Show } from "solid-js";
import TimerReset from "@lucide/solid/icons/timer-reset";
import type { OutOfQuotaCard as OutOfQuotaCardModel } from "../../lib/usage/apiKeyFallback";
import { formatUsageReset, formatUsageResetPhrase } from "../../lib/usage/usageDetailFormat";
import { t } from "../../lib/i18n/runtime";
import { createDelayedPending } from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import { AccountTag } from "../shared/EntityTags";
import { ApiKeyForm } from "../shared/ApiKeyForm";
import { Button } from "../ui/Button";
import { EditorialCompactCard } from "../ui/EditorialCard";
import { ErrorBanner } from "../ui/Notice";
import styles from "./OutOfQuotaCard.module.css";

interface OutOfQuotaCardProps {
  card: OutOfQuotaCardModel;
  hasKey: boolean;
  nowMs: number;
  connected: boolean;
  busy?: boolean;
  continuing: boolean;
  error: string | null;
  onSaveKey: (apiKey: string) => Promise<void>;
  onContinue: () => Promise<void>;
  onWait: () => void;
  accountTag?: string | null;
  as?: "h2" | "h3";
}

export function OutOfQuotaCard(props: OutOfQuotaCardProps) {
  const blocked = createMemo(() => (props.connected ? undefined : t("errors.common.notConnected")));
  const slow = createDelayedPending(() => props.continuing);

  const isClaude = createMemo(() => props.card.harness === "claude");
  const unsupportedModel = createMemo(
    () => props.card.harness === "antigravity" && props.card.claude,
  );
  const title = createMemo(() =>
    isClaude() || unsupportedModel()
      ? t("timeline.quota.claudeTitle")
      : t("timeline.quota.geminiTitle"),
  );
  const resetPhrase = createMemo(() => formatUsageResetPhrase(props.card.resetsAt, props.nowMs));
  const resetInfo = createMemo(() =>
    resetPhrase() ? formatUsageReset(props.card.resetsAt, props.nowMs) : null,
  );
  const hasReset = createMemo(() => Boolean(resetInfo()));

  const until = createMemo(() => {
    const reset = resetPhrase();
    return reset
      ? t("timeline.quota.whenSubscriptionResets", { reset })
      : t("timeline.quota.whenQuotaResets");
  });
  const detail = createMemo(() => {
    if (unsupportedModel()) {
      return t("timeline.quota.claudeOnGeminiDetail", { until: until() });
    }
    if (isClaude()) {
      return props.hasKey ? t("timeline.quota.claudeHasKey") : t("timeline.quota.claudeAddKey");
    }
    return props.hasKey ? t("timeline.quota.geminiHasKey") : t("timeline.quota.geminiAddKey");
  });
  const meta = createMemo(() =>
    !unsupportedModel() && props.hasKey ? t("timeline.quota.savedMeta") : undefined,
  );
  const formHint = createMemo(() =>
    isClaude() ? t("timeline.quota.savedClaudeHint") : t("timeline.quota.savedAntigravityHint"),
  );

  const onSaveKey = createMemo(() => props.onSaveKey);
  const onContinue = createMemo(() => props.onContinue);
  const onWait = createMemo(() => props.onWait);

  const saveAndContinue = async (apiKey: string) => {
    haptic("commit");
    await onSaveKey()(apiKey);
    void onContinue()();
  };

  const hasActions = createMemo(() => unsupportedModel() || props.hasKey);

  return (
    <div class={styles.wrap} data-out-of-quota={props.card.harness}>
      <EditorialCompactCard
        as={props.as ?? "h3"}
        tone="warn"
        icon={<TimerReset size={15} strokeWidth={1.85} aria-hidden="true" />}
        title={title()}
        tag={props.accountTag?.trim() ? <AccountTag label={props.accountTag} /> : undefined}
        badge={
          hasReset() ? (
            <time
              tabindex={0}
              datetime={props.card.resetsAt ?? undefined}
              data-out-of-quota-reset=""
              data-tooltip={resetInfo()?.label}
            >
              {resetInfo()?.tooltip}
            </time>
          ) : undefined
        }
        detail={detail()}
        meta={meta()}
        actions={
          hasActions() ? (
            <Show
              when={unsupportedModel()}
              fallback={
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={props.continuing}
                    onClick={() => onWait()()}
                  >
                    {t("timeline.quota.wait")}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={props.continuing || props.busy || !props.connected}
                    data-tooltip={blocked()}
                    aria-description={blocked()}
                    pending={slow()}
                    aria-busy={props.continuing ? "true" : undefined}
                    onClick={() => {
                      haptic("commit");
                      void onContinue()();
                    }}
                  >
                    {t("timeline.quota.continueOnApiKey")}
                  </Button>
                </>
              }
            >
              <Button variant="secondary" size="sm" onClick={() => onWait()()}>
                {t("timeline.quota.dismiss")}
              </Button>
            </Show>
          ) : undefined
        }
      >
        <ErrorBanner message={props.error} />
        <Show when={!unsupportedModel() && !props.hasKey}>
          <ApiKeyForm
            variant={props.card.harness}
            layout="footer"
            submitLabel={t("timeline.quota.saveAndContinue")}
            hint={formHint()}
            disabled={Boolean(props.busy) || !props.connected}
            blockedReason={blocked()}
            onSubmit={saveAndContinue}
            onCancel={() => onWait()()}
            cancelLabel={t("timeline.quota.wait")}
          />
        </Show>
      </EditorialCompactCard>
    </div>
  );
}
