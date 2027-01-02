import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { OutOfQuotaCard } from "./OutOfQuotaCard";
import { createQuotaController, type OutOfQuotaTailDeps } from "../../lib/usage/quotaController";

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
        )}
      </Show>
    );
  };
}
