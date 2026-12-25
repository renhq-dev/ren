import { batch, createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { errorText } from "../errorText";

export const SUGGESTION_DELAY_MS = 180;

export interface Suggestion {
  value: string;
  label: string;
  meta?: string;
}

export interface SuggestionQuery {
  scope: string;
  text: string;
  load: () => Promise<Suggestion[]>;
}

type SuggestionStatus = "idle" | "loading" | "ready" | "failed";

export function createSuggestions(
  query: Accessor<SuggestionQuery | null>,
  connected: Accessor<boolean> = () => true,
) {
  const [items, setItems] = createSignal<readonly Suggestion[]>([]);
  const [error, setError] = createSignal<string | null>(null);
  const [status, setStatus] = createSignal<SuggestionStatus>("idle");
  const [attempt, setAttempt] = createSignal(0);

  createEffect(
    on([query, attempt], ([next], prev) => {
      const last = prev?.[0];
      batch(() => {
        if (!next || next.scope !== last?.scope) setItems([]);
        setError(null);
        setStatus(next ? "loading" : "idle");
      });
      if (!next) return;
      let isCurrent = true;
      const timer = setTimeout(
        () => {
          void (async () => {
            try {
              const loaded = await next.load();
              if (!isCurrent) return;
              batch(() => {
                setItems(loaded);
                setStatus("ready");
              });
            } catch (err) {
              if (!isCurrent) return;
              batch(() => {
                setItems([]);
                setError(errorText(err));
                setStatus("failed");
              });
            }
          })();
        },
        next !== last && next.scope === last?.scope ? SUGGESTION_DELAY_MS : 0,
      );
      onCleanup(() => {
        isCurrent = false;
        clearTimeout(timer);
      });
    }),
  );

  const retry = () => setAttempt((count) => count + 1);

  createEffect(
    on(
      connected,
      (isConnected) => {
        if (isConnected && status() === "failed") retry();
      },
      { defer: true },
    ),
  );

  return { items, error, status, retry };
}

export function isSameQuery(a: SuggestionQuery | null, b: SuggestionQuery | null): boolean {
  return a?.scope === b?.scope && a?.text === b?.text;
}
