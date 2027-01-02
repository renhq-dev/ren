import { createSignal } from "solid-js";
import type { AdminClient } from "../daemon/daemon";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";
import { isActiveHarness, type Harness, type HarnessDetail } from "./harnessesAdmin";

type HarnessUpdatePhase = "updating" | "updated";
type UpdateOperation = NonNullable<
  Awaited<ReturnType<AdminClient["updateProvider"]>>["update"]
>["operation"];

const UPDATED_LINGER_MS = 2000;

interface DetailResult {
  harness: string;
  active: boolean;
  inspected: boolean;
  patch: Partial<HarnessDetail>;
  problem: string | null;
}

interface HarnessDiscoveryOptions {
  admin: AdminClient;
  getHarnesses: () => readonly Harness[] | null;
  isOpen: () => boolean;
  onActionFailure: (failure: { message: string; harnessId: string | null } | null) => void;
  onClearDiagnostic: (harnessId: string) => void;
}

export function createHarnessDiscovery(options: HarnessDiscoveryOptions) {
  const { admin } = options;
  const [details, setDetails] = createSignal<ReadonlyMap<string, HarnessDetail>>(new Map());
  const [phases, setPhases] = createSignal<ReadonlyMap<string, HarnessUpdatePhase>>(new Map());
  const [failedChecks, setFailedChecks] = createSignal<ReadonlyMap<string, string>>(new Map());

  const tracked = new Set<string>();
  const detailed = new Map<string, boolean>();
  const observed = new Map<string, () => void>();
  const detailSeq = new Map<string, number>();
  const detailInFlight = new Map<string, Promise<void>>();

  const patchDetail = (harnessId: string, patch: Partial<HarnessDetail>) =>
    setDetails((prev) =>
      new Map(prev).set(harnessId, {
        installation: null,
        updateCheck: null,
        ...prev.get(harnessId),
        ...patch,
      }),
    );

  const setPhase = (harnessId: string, phase: HarnessUpdatePhase | null) =>
    setPhases((prev) => {
      const next = new Map(prev);
      if (phase) next.set(harnessId, phase);
      else next.delete(harnessId);
      return next;
    });

  const failUpdate = (harnessId: string, detail: string, kind: "update" | "follow" = "update") => {
    const label =
      options.getHarnesses()?.find((h) => h.harnessId === harnessId)?.label ?? harnessId;
    const message = i18n().t(
      kind === "follow"
        ? "locations.harnesses.error.followUpdateFailed"
        : "locations.harnesses.error.updateFailed",
      { label, detail },
    );
    setPhase(harnessId, null);
    options.onActionFailure({ message, harnessId });
  };

  const recheck = (harnessId: string, phase: HarnessUpdatePhase | null) => {
    options.onClearDiagnostic(harnessId);
    setPhase(harnessId, phase);
    patchDetail(harnessId, { updateCheck: null });
    void loadDetail(harnessId, true);
  };

  const settle = (harnessId: string, operation: UpdateOperation) => {
    if (operation.status === "failed") {
      failUpdate(harnessId, operation.message);
      return;
    }
    recheck(harnessId, "updated");
    setTimeout(() => {
      if (phases().get(harnessId) === "updated") setPhase(harnessId, null);
    }, UPDATED_LINGER_MS);
  };

  const applyOperation = (harnessId: string, operation: UpdateOperation | null) => {
    if (operation?.status === "running") {
      tracked.add(harnessId);
      setPhase(harnessId, "updating");
      return;
    }
    if (!tracked.delete(harnessId)) return;
    if (operation) settle(harnessId, operation);
    else recheck(harnessId, null);
  };

  const observeUpdates = (harnessId: string) => {
    if (!options.isOpen() || observed.has(harnessId)) return;
    const sub = admin.observeProviderUpdates(harnessId);
    const off = sub.subscribe({
      snapshot: (snapshot) => applyOperation(harnessId, snapshot.update?.operation ?? null),
      update: (msg) => {
        if (msg.type === "provider.installation.update.progress") {
          applyOperation(harnessId, msg.payload.operation);
        }
      },
      error: (err) => {
        observed.delete(harnessId);
        if (tracked.delete(harnessId)) {
          failUpdate(harnessId, errorText(err), "follow");
        }
      },
    });
    observed.set(harnessId, () => {
      off();
      void sub.release().catch(() => {});
    });
  };

  const fetchDetail = async (
    harnessId: string,
    active: boolean,
    refresh: boolean,
  ): Promise<DetailResult> => {
    const inspect = async () => {
      const { installation, error } = await admin
        .inspectProviderInstallation(harnessId, { refresh })
        .catch((err: unknown) => ({ installation: null, error: errorText(err) }));
      const inspection = installation?.inspection;
      const problem = error ?? (inspection?.status === "error" ? inspection.message : null);
      return { installation: problem === null ? installation : null, problem };
    };
    const check = async () => {
      if (!active) return { updateCheck: undefined, problem: null };
      const { updateCheck, error } = await admin
        .checkProviderUpdates(harnessId, { refresh })
        .catch((err: unknown) => ({ updateCheck: null, error: errorText(err) }));
      const result = error === null ? updateCheck : { status: "error" as const, message: error };
      return { updateCheck: result, problem: result?.status === "error" ? result.message : null };
    };
    const [inspected, checked] = await Promise.all([inspect(), check()]);
    const patch: Partial<HarnessDetail> = {};
    if (inspected.problem === null) patch.installation = inspected.installation;
    if (checked.updateCheck !== undefined) patch.updateCheck = checked.updateCheck;
    return {
      harness: harnessId,
      active,
      inspected: inspected.problem === null,
      patch,
      problem: active ? (inspected.problem ?? checked.problem) : null,
    };
  };

  const nextDetailSeq = (harnessId: string) => {
    const seq = (detailSeq.get(harnessId) ?? 0) + 1;
    detailSeq.set(harnessId, seq);
    return seq;
  };

  const invalidateDetail = (harnessId: string) => {
    nextDetailSeq(harnessId);
    detailed.delete(harnessId);
    detailInFlight.delete(harnessId);
    setDetails((prev) => {
      if (!prev.has(harnessId)) return prev;
      const next = new Map(prev);
      next.delete(harnessId);
      return next;
    });
  };

  const commitDetail = (result: DetailResult, refresh: boolean) => {
    const { harness, active, inspected, patch, problem } = result;
    if (inspected) {
      patchDetail(harness, patch);
    } else {
      const known = details().get(harness)?.installation;
      patchDetail(harness, {
        ...patch,
        installation: known ? { ...known, canUpdate: false } : null,
      });
    }
    if (active && patch.installation?.canUpdate) observeUpdates(harness);
    if (problem !== null && !refresh) return;
    setFailedChecks((prev) => {
      const next = new Map(prev);
      if (problem === null) next.delete(harness);
      else next.set(harness, problem);
      return next;
    });
  };

  const loadDetail = (
    harnessId: string,
    refresh: boolean,
    activeOverride?: boolean,
  ): Promise<void> => {
    const seq = nextDetailSeq(harnessId);
    const active =
      activeOverride ??
      (() => {
        const harness = options.getHarnesses()?.find((h) => h.harnessId === harnessId);
        return harness !== undefined && isActiveHarness(harness);
      })();
    detailed.set(harnessId, active);
    const pending = fetchDetail(harnessId, active, refresh)
      .then((result) => {
        if (detailSeq.get(harnessId) !== seq) return;
        commitDetail(result, refresh);
      })
      .finally(() => {
        if (detailInFlight.get(harnessId) === pending) detailInFlight.delete(harnessId);
      });
    detailInFlight.set(harnessId, pending);
    return pending;
  };

  const loadDetails = async (list: readonly Harness[], refresh: boolean) => {
    await Promise.all(list.map((h) => loadDetail(h.harnessId, refresh, isActiveHarness(h))));
  };

  const fetchInitialDetails = async (list: readonly Harness[], refresh: boolean) => {
    const seqs = new Map(list.map((h) => [h.harnessId, nextDetailSeq(h.harnessId)]));
    const detailPromises = list.map((h) => {
      const p = fetchDetail(h.harnessId, isActiveHarness(h), refresh);
      const trackedPromise = p.then(
        () => undefined,
        () => undefined,
      );
      detailInFlight.set(h.harnessId, trackedPromise);
      void trackedPromise.finally(() => {
        if (detailInFlight.get(h.harnessId) === trackedPromise) {
          detailInFlight.delete(h.harnessId);
        }
      });
      return p;
    });
    const settled = await Promise.allSettled(detailPromises);
    return () => {
      list.forEach((h, index) => {
        detailed.set(h.harnessId, isActiveHarness(h));
        const result = settled.at(index);
        if (result?.status !== "fulfilled") return;
        if (detailSeq.get(h.harnessId) !== seqs.get(h.harnessId)) return;
        commitDetail(result.value, refresh);
      });
    };
  };

  const waitForDetail = async (harnessId: string) => {
    while (detailInFlight.has(harnessId)) {
      await detailInFlight.get(harnessId);
    }
  };

  const update = async (harnessId: string) => {
    if (phases().has(harnessId)) return;
    options.onActionFailure(null);
    setPhase(harnessId, "updating");
    try {
      const res = await admin.updateProvider(harnessId);
      if (res.error || !res.update) {
        throw new Error(res.error ?? i18n().t("locations.harnesses.error.hostDidNotStart"));
      }
      const { operation } = res.update;
      if (operation.status !== "running") {
        settle(harnessId, operation);
        return;
      }
      applyOperation(harnessId, operation);
      observeUpdates(harnessId);
    } catch (err) {
      failUpdate(harnessId, errorText(err));
    }
  };

  return {
    details,
    phases,
    failedChecks,
    needsDetail: (harness: Harness) => detailed.get(harness.harnessId) !== isActiveHarness(harness),
    resetOnOpen: (resetOptions?: { preserveDetails?: boolean }) => {
      if (!resetOptions?.preserveDetails) {
        detailed.clear();
      } else {
        for (const harness of options.getHarnesses() ?? []) {
          if (
            isActiveHarness(harness) &&
            details().get(harness.harnessId)?.installation?.canUpdate
          ) {
            observeUpdates(harness.harnessId);
          }
        }
      }
      for (const harnessId of tracked) observeUpdates(harnessId);
    },
    closeObservers: () => {
      for (const release of observed.values()) release();
      observed.clear();
    },
    invalidateDetail,
    loadDetail,
    loadDetails,
    fetchInitialDetails,
    waitForDetail,
    update,
  };
}
