import { isDeepStrictEqual } from "node:util";
import type { ProviderOptions } from "@ren/protocol/agent-types";

// COMPAT(claudeUltracodeThinkingOption): added in v0.17.0, remove after 2027-05-18
// once schedules stop writing the legacy effort and existing records have migrated.
export function convertLegacyClaudeUltracode<
  T extends { provider: string; thinkingOptionId?: string; providerOptions?: ProviderOptions },
>(config: T, adapter = config.provider): T {
  if (adapter !== "claude" || config.thinkingOptionId !== "ultracode") return config;
  return {
    ...config,
    thinkingOptionId: "xhigh",
    providerOptions: { ultracode: true, ...config.providerOptions },
  };
}

/**
 * A patch over an agent's own options: top-level keys replace, `null` removes the key so the
 * `config.json` default (or the provider's own default) applies again.
 */
export type ProviderOptionsPatch = Record<string, unknown>;

export function applyProviderOptionsPatch(input: {
  options: ProviderOptions | undefined;
  patch: ProviderOptionsPatch;
}): ProviderOptions {
  const { options, patch } = input;
  const next: ProviderOptions = { ...options };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete next[key];
    } else if (value !== undefined) {
      next[key] = value;
    }
  }
  return next;
}

/** COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01. */
export interface LegacyFeatureValues {
  featureValues?: Record<string, unknown>;
}

/**
 * COMPAT(codexFastPreference): added in v0.10.0, remove after 2027-03-29 once saved Fast
 * preferences have migrated. Codex used to take `fast_mode`; it takes `service_tier` now. Old
 * data (stored records, config.json defaults, profiles, older clients, hooks) is converted here
 * as it enters, so nothing past this point sees `fast_mode` for Codex. A `service_tier` in the
 * same input wins. A patch's `null` stays `null`, which removes the speed.
 */
interface LegacyOptionsInput<O> {
  provider: string | undefined;
  options: O;
}

/** A legacy option value the conversion cannot read. */
export class MalformedLegacyOptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MalformedLegacyOptionError";
  }
}

export function convertLegacyOptions(
  input: LegacyOptionsInput<Record<string, unknown>>,
): Record<string, unknown>;
export function convertLegacyOptions(
  input: LegacyOptionsInput<Record<string, unknown> | undefined>,
): Record<string, unknown> | undefined;
export function convertLegacyOptions(
  input: LegacyOptionsInput<Record<string, unknown> | undefined>,
): Record<string, unknown> | undefined {
  const { provider, options } = input;
  if (provider !== "codex" || !options || !("fast_mode" in options)) return options;
  const { fast_mode: legacy, ...rest } = options;
  if (legacy !== undefined && legacy !== null && typeof legacy !== "boolean") {
    throw new MalformedLegacyOptionError("Codex fast_mode must be true, false or null");
  }
  if ("service_tier" in rest || legacy === undefined) return rest;
  if (legacy === null) return { ...rest, service_tier: null };
  return { ...rest, service_tier: legacy ? "fast" : "default" };
}

/**
 * The built-in adapter a provider id runs on: a custom provider is named by the one it
 * `extends`, followed until a provider that extends nothing. `extendsOf` is where the caller
 * reads that link (the registry's definitions, or `config.json`'s `providers` section).
 */
export function resolveAdapter(input: {
  provider: string;
  extendsOf: (provider: string) => string | null | undefined;
}): string {
  const seen = new Set<string>();
  let current = input.provider;
  for (;;) {
    seen.add(current);
    const base = input.extendsOf(current);
    if (!base || seen.has(base)) return current;
    current = base;
  }
}

/**
 * COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01.
 * Older clients, stored records, profiles, and plugin hooks carry composer values in
 * `featureValues`. This is the one place they become `providerOptions`; an explicit
 * `providerOptions` key wins over a `featureValues` key of the same name.
 */
export function foldFeatureValues<
  T extends {
    providerOptions?: ProviderOptions | null;
    featureValues?: Record<string, unknown> | null;
  },
>(config: T): Omit<T, "featureValues"> {
  const { featureValues, ...rest } = config;
  if (!featureValues || Object.keys(featureValues).length === 0) return rest;
  return { ...rest, providerOptions: { ...featureValues, ...rest.providerOptions } };
}

/**
 * COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01.
 * A plugin written against the previous SDK reads and edits `config.featureValues`, so a
 * hook sees a copy of the config's options there. What the hook did to that copy (set,
 * replaced or deleted a key, or dropped the field) is applied as a patch over the options it
 * returned; keys it left alone change nothing.
 */
export function exposeFeatureValuesToHook<
  T extends { providerOptions?: ProviderOptions | null; featureValues?: Record<string, unknown> },
>(config: T): T {
  if (!config.providerOptions || Object.keys(config.providerOptions).length === 0) return config;
  return { ...config, featureValues: { ...config.providerOptions } };
}

export function foldHookFeatureValues<
  T extends {
    providerOptions?: ProviderOptions | null;
    featureValues?: Record<string, unknown>;
  },
>(input: {
  returned: T;
  sent: T;
  /** Brings what the hook returned to the form of the copy it was sent. */
  convert: (options: Record<string, unknown>) => Record<string, unknown>;
}): Omit<T, "featureValues"> {
  const { returned, sent, convert } = input;
  const { featureValues, ...rest } = returned;
  const before = sent.featureValues;
  if (!before) {
    // No copy was sent, so everything the hook put in `featureValues` is new.
    return foldFeatureValues(returned);
  }
  // A hook may return an older key where it was sent the current one; comparing in the same
  // form keeps a replaced value from reading as a deletion.
  const after = convert(featureValues ?? {});
  const patch: ProviderOptionsPatch = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (isDeepStrictEqual(after[key], before[key])) continue;
    patch[key] = key in after ? after[key] : null;
  }
  return {
    ...rest,
    providerOptions: applyProviderOptionsPatch({
      options: rest.providerOptions ?? undefined,
      patch,
    }),
  };
}
