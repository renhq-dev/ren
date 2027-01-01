import { createEffect, createSignal, untrack } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import { errorText } from "../errorText";
import type { AgentOptionChoice, AgentOptionControl } from "@ren/protocol/agent-types";
import type { RenDaemonClient } from "../daemon/daemon";

export interface ProfileOption extends Pick<
  AgentOptionControl,
  "type" | "key" | "label" | "description" | "defaultValue"
> {
  choices?: Array<Pick<AgentOptionChoice, "value" | "label">> | undefined;
}

type ControlsClient = { harnesses: Pick<RenDaemonClient["harnesses"], "listControls"> };
type ControlsReply = Awaited<ReturnType<ControlsClient["harnesses"]["listControls"]>>;

function mapOptions(res: ControlsReply | undefined): ProfileOption[] {
  const mapped: ProfileOption[] = [];
  for (const ctrl of Array.isArray(res?.controls) ? res.controls : []) {
    if (ctrl.type === "toggle") {
      mapped.push({
        type: "toggle",
        key: ctrl.key,
        label: ctrl.label,
        description: ctrl.description,
        defaultValue: ctrl.defaultValue,
      });
    } else {
      mapped.push({
        type: "select",
        key: ctrl.key,
        label: ctrl.label,
        description: ctrl.description,
        defaultValue: ctrl.defaultValue,
        choices: ctrl.choices.map((c) => ({ value: c.value, label: c.label })),
      });
    }
  }
  return mapped;
}

export function createProfileOptions(input: {
  client: () => ControlsClient | null;
  connected: () => boolean;
  cwd: () => string;
  target: () => string | null;
  onRemovedKeys: (keys: string[]) => void;
}) {
  const [available, setAvailable] = createSignal<ProfileOption[]>([]);
  const [defaults, setDefaults] = createSignal<Record<string, unknown>>({});
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [unchecked, setUnchecked] = createSignal<ReadonlySet<string> | null>(null);
  const [attempt, setAttempt] = createSignal(0);
  let previousKeys: Set<string> | null = null;
  let harness: string | null = null;

  const clear = () => {
    setAvailable([]);
    setDefaults({});
    setLoading(false);
  };

  createEffect(
    () => ({
      attempt: attempt(),
      target: input.target(),
      client: input.client(),
      cwd: input.cwd(),
      connected: input.connected(),
    }),
    ({ target, client, cwd, connected }) => {
      const nextHarness = target ? target.slice(0, target.indexOf("/")) : null;
      if (nextHarness !== harness) clear();
      harness = nextHarness;
      setError(null);
      setUnchecked(target === null ? null : previousKeys);
      if (!target) return undefined;
      setLoading(true);
      if (!client || !connected) return undefined;
      let stale = false;
      const fail = (err: unknown) => {
        if (stale) return;
        clear();
        setError(untrack(() => errorText(err)));
      };
      try {
        void client.harnesses.listControls({ provider: target, cwd }).then((res) => {
          if (stale) return;
          if (res.error) {
            fail(res.error);
            return;
          }
          const mapped = mapOptions(res);
          const nextKeys = new Set(mapped.map((c) => c.key));
          const removed = previousKeys ? [...previousKeys].filter((k) => !nextKeys.has(k)) : [];
          if (removed.length > 0) input.onRemovedKeys(removed);
          previousKeys = nextKeys;
          setAvailable(mapped);
          setDefaults(res.options && typeof res.options === "object" ? { ...res.options } : {});
          setLoading(false);
          setUnchecked(null);
        }, fail);
      } catch (err) {
        fail(err);
      }
      return () => {
        stale = true;
      };
    },
  );

  const reset = () => {
    previousKeys = null;
    setUnchecked(null);
  };

  return {
    available,
    defaults,
    loading,
    error,
    holdsSave: (options: Readonly<Record<string, unknown>>) => {
      const keys = unchecked();
      return keys !== null && Object.keys(options).some((key) => keys.has(key));
    },
    retry: () => setAttempt((n) => n + 1),
    reset,
  };
}

export type ProfileOptions = StoreAccessors<ReturnType<typeof createProfileOptions>>;
