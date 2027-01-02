import type { JSX } from "@solidjs/web";
import { lazy, Show } from "solid-js";
import { ensureI18nNamespaces, t } from "../../lib/i18n/runtime";
import {
  registerTimelineChunkPreloader,
  timelineChunkLoaded,
} from "../../lib/shell/timelinePreload";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { createQuotaController, type OutOfQuotaTailDeps } from "../../lib/usage/quotaController";
import { LazyBoundary } from "../shared/LazyBoundary";

const OutOfQuotaCard = lazy(async () => {
  const [mod] = await Promise.all([import("./OutOfQuotaCard"), ensureI18nNamespaces(["usage"])]);
  return timelineChunkLoaded("outOfQuota")({ default: mod.OutOfQuotaCard });
});

registerTimelineChunkPreloader("outOfQuota", () => OutOfQuotaCard.preload());

export function createOutOfQuotaTail(deps: OutOfQuotaTailDeps) {
  const forThread = createQuotaController(deps);
  return (threadId: string, items: () => readonly TimelineItem[]): JSX.Element => {
    const { card, accountTag, activeStore, nowMs, continuation, continueOnKey, wait } = forThread(
      threadId,
      items,
    );
    return (
      <Show when={card()}>
        {(shown) => (
          <LazyBoundary inline title={t("startup.somethingWentWrong")}>
            <OutOfQuotaCard
              card={shown()}
              accountTag={accountTag()}
              hasKey={activeStore()?.view()?.hasKey ?? false}
              nowMs={nowMs()}
              connected={deps.connected()}
              busy={Boolean(activeStore()?.busy() && continuation()?.kind !== "busy")}
              continuing={continuation()?.kind === "busy"}
              error={(() => {
                const current = continuation();
                return current?.kind === "error" ? current.error : null;
              })()}
              onSaveKey={(apiKey) => activeStore()?.saveKey(apiKey) ?? Promise.resolve()}
              onContinue={continueOnKey}
              onWait={() => wait(shown().turnKey)}
            />
          </LazyBoundary>
        )}
      </Show>
    );
  };
}
