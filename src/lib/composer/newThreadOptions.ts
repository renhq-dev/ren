import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { errorText } from "../errorText";
import {
  mergeOptionValues,
  parseHarnessOptions,
  reconcileOptionValues,
  verifiedOptions,
  type OptionValues,
  type HarnessOption,
} from "../harnesses/options";
import type { HarnessSelection } from "../harnesses/models";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";

export interface DraftOptionsTarget extends Omit<HarnessSelection, "provider"> {
  provider: string | null;
  cwd: string;
}

type Scope = [provider: string, model: string, cwd: string];

interface Lookup {
  key: string;
  generation: number;
  token: number;
  harness: string;
  options: HarnessOption[];
  defaults: OptionValues;
}

export function createDraftOptions(input: {
  client: () => { providers: Pick<RenDaemonClient["providers"], "listControls"> } | null;
  clientEpoch: () => number;
  connState: () => DaemonConnState;
  target: () => DraftOptionsTarget | null;
  fallbackHasOptions?: (() => boolean) | undefined;
  onOptionsChange: (options: OptionValues | null) => void;
}) {
  const [lastLookup, setLookup] = createSignal<Lookup | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const cache = new Map<string, Lookup>();
  const lastByHarness = new Map<string, Lookup>();
  let cacheGeneration = 0;
  let lastToken = 0;
  let lastEpoch: number | null = null;
  let lastClient: unknown = null;
  let wasConnected = false;

  const scope = createMemo<Scope | null>(
    () => {
      const target = input.target();
      return target?.provider && target.modelId
        ? [target.provider, target.modelId, target.cwd || "."]
        : null;
    },
    null,
    {
      equals: (prev, next) =>
        prev === next ||
        (prev !== null &&
          next !== null &&
          prev[0] === next[0] &&
          prev[1] === next[1] &&
          prev[2] === next[2]),
    },
  );
  const key = createMemo(() => {
    const current = scope();
    return current ? JSON.stringify(current) : null;
  });
  const connected = createMemo(() => input.connState() === "connected");
  const generation = createMemo(
    (prev: { first: number; latest: number }) => {
      const epoch = input.clientEpoch();
      const client = input.client();
      const isConnected = connected();
      const replaced = epoch !== lastEpoch || client !== lastClient;
      const reconnected = isConnected && !wasConnected;
      lastEpoch = epoch;
      lastClient = client;
      wasConnected = isConnected;
      if (!replaced && !reconnected) return prev;
      const latest = prev.latest + 1;
      return { first: replaced ? latest : prev.first, latest };
    },
    { first: 0, latest: 0 },
  );
  const lookup = createMemo(() => {
    const last = lastLookup();
    return last && last.generation >= generation().first ? last : null;
  });
  const ready = createMemo(() => {
    const current = lookup();
    return connected() && current?.generation === generation().latest && current.key === key();
  });
  const shown = createMemo(() => {
    const current = lookup();
    return current && current.harness === input.target()?.provider ? current : null;
  });

  const reserving = createMemo(() => {
    const harnessId = input.target()?.provider;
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

  createEffect(() => {
    const gen = generation().latest;
    if (gen !== cacheGeneration) {
      cache.clear();
      lastByHarness.clear();
      cacheGeneration = gen;
    }
    setError(null);
    const currentKey = key();
    const currentScope = scope();
    const cached = currentKey ? cache.get(currentKey) : undefined;
    if (cached) {
      setLookup(cached);
      return;
    }
    const client = input.client();
    if (!client || !currentKey || !currentScope || !connected()) return;
    const [harnessId, model, cwd] = currentScope;
    const {
      permissionId,
      thinkingOptionId: reasoningId,
      providerOptions: optionValues,
    } = untrack(() => {
      const target = input.target();
      return {
        permissionId: target?.permissionId,
        thinkingOptionId: target?.thinkingOptionId,
        providerOptions: target && verifiedOptions(target),
      };
    });
    const token = ++lastToken;

    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    const fail = (err: unknown) => {
      if (stale) return;
      setLookup(null);
      setError(errorText(err));
    };
    const isStale = () => stale;
    void (async () => {
      try {
        const res = await client.providers.listControls({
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
      } catch (err) {
        fail(err);
      }
    })();
  });

  createEffect(() => {
    const target = input.target();
    const current = lookup();
    if (target?.carriesOptions && current && ready()) {
      input.onOptionsChange(reconcileOptionValues(target.providerOptions, current.options));
    }
  });

  return {
    ready,
    reserving,
    error,
    dismissError: () => setError(null),
    options: () => shown()?.options ?? [],
    defaults: () => shown()?.defaults ?? null,
    edit: (patch: OptionValues) => {
      const target = input.target();
      if (target && ready()) {
        input.onOptionsChange(mergeOptionValues(target.providerOptions, patch));
      }
    },
  };
}
