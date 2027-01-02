import { mergeOptionValues } from "../daemon/profileRecords";
import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import { createKeyedSignal } from "../interaction/reactive";
import { errorText } from "../errorText";
import {
  parseHarnessOptions,
  reconcileOptionValues,
  verifiedOptions,
  type OptionValues,
  type HarnessOption,
} from "../harnesses/options";
import type { HarnessSelection } from "../harnesses/models";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";

export interface DraftOptionsTarget extends Omit<HarnessSelection, "harnessId"> {
  harnessId: string | null;
  cwd: string;
}

type Scope = [harnessId: string, model: string, cwd: string];

interface Lookup {
  key: string;
  generation: number;
  token: number;
  harness: string;
  options: HarnessOption[];
  defaults: OptionValues;
}

export function createDraftOptions(input: {
  client: () => { harnesses: Pick<RenDaemonClient["harnesses"], "listControls"> } | null;
  clientEpoch: () => number;
  hostId: () => string | null;
  connState: () => DaemonConnState;
  target: () => DraftOptionsTarget | null;
  fallbackHasOptions?: (() => boolean) | undefined;
  onOptionsChange: (options: OptionValues | null) => void;
}) {
  const cache = new Map<string, Lookup>();
  const lastByHarness = new Map<string, Lookup>();
  let cacheGeneration = 0;
  let lastToken = 0;

  const scope = createMemo<Scope | null>((prev) => {
    const target = input.target();
    if (!target?.harnessId) return null;
    const { harnessId } = target;
    const model = target.modelId ?? "";
    const cwd = target.cwd || ".";
    if (prev?.[0] === harnessId && prev[1] === model && prev[2] === cwd) return prev;
    return [harnessId, model, cwd];
  });
  const key = createMemo(() => {
    const current = scope();
    return current?.[1] ? JSON.stringify(current) : null;
  });
  const connected = createMemo(() => input.connState() === "connected" && Boolean(input.client()));
  const generation = createMemo(
    (
      prev: { hostId: string | null; first: number; latest: number } = {
        hostId: null,
        first: 0,
        latest: 0,
      },
    ) => {
      const hostId = input.hostId();
      void input.clientEpoch();
      void input.client();
      void connected();
      const latest = prev.latest + 1;
      return { hostId, first: hostId === prev.hostId ? prev.first : latest, latest };
    },
  );
  const [error, setError] = createKeyedSignal(
    () => [key(), generation().latest],
    (): string | null => null,
  );
  const [lookup, setLookup] = createSignal<Lookup | null>((last) => {
    const current = key();
    const { first, latest } = generation();
    const cached = current ? cache.get(current) : null;
    if (cached?.generation === latest) return cached;
    return last && last.generation >= first ? last : null;
  });
  const ready = createMemo(() => {
    const current = lookup();
    return connected() && current?.generation === generation().latest && current.key === key();
  });
  const settled = createMemo(() => !connected() || key() === null || ready() || error() !== null);
  const shown = createMemo(() => {
    const current = lookup();
    return current && current.harness === scope()?.[0] ? current : null;
  });

  const reserving = createMemo(() => {
    const harnessId = scope()?.[0];
    if (!harnessId || key() === null || ready() || error() || !connected()) return false;
    const current = lookup();
    if (current?.harness === harnessId) return false;
    const known = lastByHarness.get(harnessId);
    if (known?.generation === generation().latest) return known.options.length > 0;
    return current ? current.options.length > 0 : Boolean(input.fallbackHasOptions?.());
  });

  const remember = (map: Map<string, Lookup>, id: string, next: Lookup) => {
    const existing = map.get(id);
    if (!existing || existing.token < next.token) map.set(id, next);
  };

  const carriedOptions = (current: Lookup) => {
    const selection = input.target();
    return selection?.carriesOptions
      ? { options: reconcileOptionValues(selection.harnessOptions, current.options) }
      : undefined;
  };

  createEffect(
    () => ({
      gen: generation().latest,
      currentKey: key(),
      currentScope: scope(),
      client: input.client(),
      isConnected: connected(),
    }),
    ({ gen, currentKey, currentScope, client, isConnected }) => {
      if (gen !== cacheGeneration) {
        cache.clear();
        lastByHarness.clear();
        cacheGeneration = gen;
      }
      if (currentKey && cache.has(currentKey)) return undefined;
      if (!client || !currentKey || !currentScope || !isConnected) return undefined;
      const [harnessId, model, cwd] = currentScope;
      const {
        permissionId,
        reasoningId,
        harnessOptions: optionValues,
      } = untrack(() => {
        const target = input.target();
        return {
          permissionId: target?.permissionId,
          reasoningId: target?.reasoningId,
          harnessOptions: target && verifiedOptions(target),
        };
      });
      const token = ++lastToken;

      let stale = false;
      const fail = (err: unknown) => {
        if (stale) return;
        setLookup(null);
        setError(errorText(err));
      };
      const isStale = () => stale;
      void (async () => {
        try {
          const res = await client.harnesses.listControls({
            provider: `${harnessId}/${model}`,
            cwd,
            modeId: permissionId ?? undefined,
            thinkingOptionId: reasoningId ?? undefined,
            providerOptions: optionValues ?? undefined,
          });
          if (res.error) {
            fail(res.error);
            return;
          }
          const next: Lookup = {
            key: currentKey,
            generation: gen,
            token,
            harness: harnessId,
            options: parseHarnessOptions(res.controls),
            defaults: res.defaults ?? {},
          };
          if (cacheGeneration === gen) {
            remember(cache, currentKey, next);
            remember(lastByHarness, harnessId, next);
          }
          if (isStale()) return;
          setLookup(next);
          const carried = carriedOptions(next);
          if (carried) input.onOptionsChange(carried.options);
        } catch (err) {
          fail(err);
        }
      })();
      return () => {
        stale = true;
      };
    },
  );

  const cachedReconciliation = createMemo<ReturnType<typeof carriedOptions>>((prev) => {
    const current = lookup();
    return current && ready() ? (carriedOptions(current) ?? prev) : prev;
  });
  createEffect(cachedReconciliation, (result) => {
    if (result) untrack(() => input.onOptionsChange(result.options));
  });

  return {
    ready,
    settled,
    reserving,
    error,
    dismissError: () => setError(null),
    options: () => shown()?.options ?? [],
    defaults: () => shown()?.defaults ?? null,
    edit: (patch: OptionValues) => {
      const target = input.target();
      if (target && ready()) {
        input.onOptionsChange(mergeOptionValues(target.harnessOptions, patch));
      }
    },
  };
}
