import { createEffect, createSignal, untrack } from "solid-js";
import type { HarnessKeyMode } from "@ren/protocol/ren/credentials";
import { dateFormat } from "../dateFormat";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n, t } from "../i18n/runtime";
import { HARNESS_KEY_SPECS } from "./apiKeyFallback";
import type { ApiKeyStore } from "./apiKeyStore";

interface ModeSwitchPlan {
  restart: number;
  busy: number;
}

interface PendingModeSwitch extends ModeSwitchPlan {
  target: HarnessKeyMode;
}

export function restartSummary(
  plan: { restart: number; busy: number },
  translator: Translator = i18n(),
): string {
  if (plan.busy > 0) {
    return translator.t("usage.apiKey.restartsThreadsBusy", {
      count: plan.restart,
      busy: plan.busy,
    });
  }
  return translator.t("usage.apiKey.restartsThreads", { count: plan.restart });
}

export function formatKeySince(
  keySince: string | null,
  options?: { locale?: string; timeZone?: string; translator?: Translator },
): string {
  const active = options?.translator ?? i18n();
  const ms = keySince ? Date.parse(keySince) : Number.NaN;
  if (!Number.isFinite(ms)) return active.t("usage.apiKey.onKey");
  const locale = options?.locale ?? active.formatLocale;
  const timeZone = options?.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = dateFormat(locale, { timeStyle: "short", timeZone })
    .format(ms)
    .replace(/[\u00a0\u202f]/g, " ");
  return active.t("usage.apiKey.onKeySince", { time });
}

type ModeSwitchStore = Pick<
  ApiKeyStore,
  "planModeSwitch" | "switchMode" | "busy" | "switchFailure" | "retrySwitch"
> &
  Partial<Pick<ApiKeyStore, "epoch">>;

export function createModeSwitch(store: ModeSwitchStore, options: { harnessLabel?: string } = {}) {
  const harnessLabel = options.harnessLabel ?? HARNESS_KEY_SPECS.antigravity.name;
  const [pending, setPending] = createSignal<PendingModeSwitch | null>(null);
  const [planningCount, setPlanningCount] = createSignal(0);
  const [error, setError] = createSignal<string | null>(null);
  let pendingEpoch: number | null = null;
  let planSeq = 0;

  const readEpoch = () => untrack(() => store.epoch?.() ?? 0);

  if (store.epoch) {
    createEffect(
      store.epoch,
      () => {
        planSeq += 1;
        pendingEpoch = null;
        setPending(null);
        setError(null);
      },
      { defer: true },
    );
  }

  const apply = (target: HarnessKeyMode, expectedEpoch: number) => {
    if (readEpoch() !== expectedEpoch) return Promise.resolve();
    planSeq += 1;
    pendingEpoch = null;
    setPending(null);
    return store.switchMode(target).catch((err: unknown) => {
      if (readEpoch() !== expectedEpoch) return;
      setError(
        errorText(err, {
          fallback:
            target === "key" ? t("usage.apiKey.useKeyFailed") : t("usage.apiKey.switchBackFailed"),
        }),
      );
    });
  };

  const request = async (target: HarnessKeyMode) => {
    if (store.busy()) return;
    const reqEpoch = readEpoch();
    const seq = ++planSeq;
    pendingEpoch = null;
    setError(null);
    setPending(null);
    setPlanningCount((n) => n + 1);
    let plan: ModeSwitchPlan;
    try {
      plan = await store.planModeSwitch();
    } catch (err) {
      if (seq === planSeq && readEpoch() === reqEpoch) {
        setError(
          t("usage.apiKey.listHarnessThreadsFailed", {
            harness: harnessLabel,
            error: errorText(err),
          }),
        );
      }
      return;
    } finally {
      setPlanningCount((n) => n - 1);
    }
    if (seq !== planSeq || readEpoch() !== reqEpoch || store.busy()) return;
    if (plan.restart === 0) await apply(target, reqEpoch);
    else {
      pendingEpoch = reqEpoch;
      setPending({ target, ...plan });
    }
  };

  return {
    pending,
    busy: () => planningCount() > 0 || store.busy(),
    failure: () => store.switchFailure(),
    error,
    dismissError: () => setError(null),
    request,
    confirm: async () => {
      if (planningCount() > 0 || store.busy()) return;
      const current = pending();
      const epoch = pendingEpoch;
      if (!current || epoch === null || readEpoch() !== epoch) {
        pendingEpoch = null;
        setPending(null);
        return;
      }
      await apply(current.target, epoch);
    },
    cancel: () => {
      planSeq += 1;
      pendingEpoch = null;
      setPending(null);
    },
    retry: () => {
      if (planningCount() > 0 || store.busy()) return;
      const reqEpoch = readEpoch();
      planSeq += 1;
      pendingEpoch = null;
      setPending(null);
      setError(null);
      void store.retrySwitch().catch((err: unknown) => {
        if (readEpoch() !== reqEpoch) return;
        setError(errorText(err, { fallback: t("usage.apiKey.restartFailedFallback") }));
      });
    },
  };
}
