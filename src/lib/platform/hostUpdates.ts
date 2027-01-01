import { createMemo, createSignal, getOwner, type Accessor } from "solid-js";
import { isRecord } from "@ren/protocol/ren/records";
import type { RenPluginRpcOutput } from "@ren/protocol/ren/plugin-rpc";
import type { BlockingWork } from "@ren/protocol/ren/host-update";
import { createInterval } from "./clock";
import { callEdgeRoute, type EdgeFetcher } from "./edgeClient";
import type { HostUpdateAction, HostUpdateStatus, PendingUpdate } from "./edgeContract";
import { readReleaseVersion } from "./releaseCheck";

function parseWork(raw: unknown): BlockingWork | null {
  if (!isRecord(raw)) return null;
  const count = (n: unknown): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  const { activeAgents, activeWorkflows, activeSwarms, activeSchedules, incompatibleTerminals } =
    raw;
  if (
    !count(activeAgents) ||
    !count(activeWorkflows) ||
    !count(activeSwarms) ||
    !count(activeSchedules) ||
    !count(incompatibleTerminals)
  )
    return null;
  const counts = {
    activeAgents,
    activeWorkflows,
    activeSwarms,
    activeSchedules,
    incompatibleTerminals,
  };
  const blocking = Object.values(counts).some((n) => n > 0);
  return raw.blocking === blocking ? { ...counts, blocking } : null;
}

function parsePending(raw: unknown): PendingUpdate | null {
  if (!isRecord(raw)) return null;
  const { mode, requestedAt, state, lastError } = raw;
  const targetVersion = readReleaseVersion(raw.targetVersion);
  if (
    !targetVersion ||
    typeof requestedAt !== "string" ||
    (mode !== "now" && mode !== "when-idle") ||
    (state !== "pending" && state !== "applying" && state !== "failed") ||
    (lastError !== null && typeof lastError !== "string")
  )
    return null;
  return { mode, requestedAt, state, lastError, targetVersion };
}

function parseStatus(raw: unknown): HostUpdateStatus | null {
  if (!isRecord(raw) || typeof raw.canSelfUpdate !== "boolean") return null;
  const work = parseWork(raw.work);
  const pending = parsePending(raw.pending);
  if ((!work && raw.work !== null) || (!pending && raw.pending !== null)) return null;
  return { canSelfUpdate: raw.canSelfUpdate, work, pending };
}

export type FleetStatus = RenPluginRpcOutput<"ren-host-update", "status">;
export type FleetUpdateRequest = HostUpdateAction | "update-all";

export interface FleetUpdate {
  id: string;
  currentVersion: string | null;
  version: string;
  work: BlockingWork | null;
  phase: "idle" | "busy" | "waiting" | "applying" | "manual" | "unavailable";
  online: boolean;
  sending: boolean;
  error: string | null;
  act(request: FleetUpdateRequest): Promise<void>;
}

export interface FleetUpdates {
  row(id: string | null): FleetUpdate | null | undefined;
  primary(): string | null;
  multiple(): boolean;
  available(): boolean;
  connected(): boolean;
  refresh(offersOnly?: boolean): Promise<FleetStatus | null> | undefined;
}

function applying(pending?: FleetStatus["pending"]) {
  return pending?.state === "applying" || (pending?.state === "pending" && pending.mode === "now");
}

export function hostUpdatePhase({ pending, work }: Pick<FleetStatus, "pending" | "work">) {
  if (applying(pending)) return "applying";
  if (pending?.state === "pending") return "waiting";
  if (!work) return "unavailable";
  return work.blocking ? "busy" : "idle";
}

export interface HostUpdateView {
  version: string;
  phase: "checking" | "idle" | "busy" | "waiting" | "applying" | "reload" | "unavailable";
  work: BlockingWork | null;
  failed: boolean;
  error: string | null;
  sending: boolean;
  act(action: HostUpdateAction): Promise<void>;
  refresh(): Promise<void>;
  reload(): Promise<void>;
}

export function createHostUpdates(options: {
  signal: AbortSignal;
  fetcher: EdgeFetcher | undefined;
  offered: Accessor<string | null>;
  ready: Accessor<string | null>;
  checkManifest(): Promise<boolean>;
  reload(): Promise<void>;
}) {
  const { signal, fetcher } = options;
  const stopped = () => signal.aborted;
  let current: HostUpdateStatus | null = null;
  const [status, setStatus] = createSignal<HostUpdateStatus | null>(null);
  const [unavailable, setUnavailable] = createSignal(false);
  const [actionFailed, setActionFailed] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  let writing = false;
  let seq = 0;
  const publish = (next: HostUpdateStatus) => {
    const previous = current?.pending;
    if (
      previous?.state !== next.pending?.state ||
      previous?.mode !== next.pending?.mode ||
      previous?.requestedAt !== next.pending?.requestedAt ||
      previous?.targetVersion !== next.pending?.targetVersion
    )
      setActionFailed(false);
    current = next;
    setStatus(next);
    setUnavailable(false);
  };
  const read = () =>
    callEdgeRoute("hostUpdateStatus", {
      signal,
      fetcher,
      cache: "no-store",
      parse: parseStatus,
    });
  const refresh = async (primary?: Promise<FleetStatus | null>) => {
    if (writing || stopped()) return;
    const token = ++seq;
    const shared = primary && parseStatus(await primary);
    if (token !== seq || stopped()) return;
    const result = shared?.canSelfUpdate ? ({ ok: true, data: shared } as const) : await read();
    if (token !== seq || stopped()) return;
    const previous = current?.pending;
    if (!result.ok) {
      if (applying(previous)) return;
      if (!current && result.kind === "http" && (result.status === 404 || result.status === 403)) {
        publish({ canSelfUpdate: false, pending: null, work: null });
      } else setUnavailable(true);
      return;
    }
    const next = result.data;
    if (previous && !next.pending) {
      const verified = await options.checkManifest();
      if (token !== seq || stopped() || (!verified && applying(previous))) return;
    }
    publish(next);
  };

  const act = async (action: HostUpdateAction, version: string, phase: HostUpdateView["phase"]) => {
    if (writing || stopped() || !current?.canSelfUpdate || applying(current.pending)) return;
    writing = true;
    seq++;
    setSending(true);
    setActionFailed(false);
    try {
      if (action === "apply-now" && phase === "idle") {
        const check = await read();
        if (signal.aborted) return;
        if (!check.ok) {
          setUnavailable(true);
          return;
        }
        publish(check.data);
        if (!check.data.canSelfUpdate || hostUpdatePhase(check.data) !== "idle") return;
      }
      const result = await callEdgeRoute("hostUpdateAction", {
        signal,
        fetcher,
        parse: parseStatus,
        body: action === "cancel" ? { action } : { action, targetVersion: version },
      });
      if (signal.aborted) return;
      if (!result.ok) {
        setActionFailed(true);
        return;
      }
      publish({ ...result.data, work: result.data.work ?? current.work });
    } finally {
      writing = false;
      setSending(false);
    }
  };

  const view = createMemo<HostUpdateView | null>(() => {
    const snapshot = status();
    if (snapshot && !snapshot.canSelfUpdate) return null;
    const pending = snapshot?.pending;
    const ready = options.ready();
    const version = pending?.targetVersion ?? ready ?? options.offered();
    if (!version) return null;
    const work = unavailable() ? null : (snapshot?.work ?? null);
    let phase: HostUpdateView["phase"];
    if (ready && !pending) phase = "reload";
    else if (!snapshot && !unavailable()) phase = "checking";
    else phase = hostUpdatePhase({ pending: pending ?? null, work });
    return {
      version,
      phase,
      work,
      failed:
        pending?.state === "failed" ||
        (phase !== "applying" && phase !== "reload" && actionFailed()),
      error: pending?.lastError ?? null,
      sending: sending(),
      refresh: () => refresh(),
      reload: () => options.reload(),
      act: (action) => act(action, version, phase),
    };
  });
  if (getOwner()) {
    let reading = false;
    createInterval(
      () => {
        if (!reading && document.visibilityState === "visible") {
          reading = true;
          void refresh().finally(() => {
            reading = false;
          });
        }
      },
      2500,
      { when: () => !!view() && view()?.phase !== "reload" },
    );
  }
  return { view, refresh, pending: () => status()?.pending };
}
