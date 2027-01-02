import { createSignal, untrack } from "solid-js";
import { t } from "../i18n/runtime";
import { daemonErrorText, invokeRenRpc } from "./daemonRpc";
import { observeHosts } from "./observeHosts";
import type { PluginHost, PluginHosts } from "./pluginHosts";
import { createInterval } from "../platform/clock";
import {
  hostUpdatePhase,
  type FleetStatus,
  type FleetUpdate,
  type FleetUpdateRequest,
  type FleetUpdates,
} from "../platform/hostUpdates";
import { isNewerVersion, readReleaseVersion } from "../platform/releaseCheck";

const STATUS_TIMEOUT_MS = 5000;

function offer(status: FleetStatus) {
  if (status.ownerKind === "checkout") return null;
  const latest = readReleaseVersion(status.latestVersion);
  const current = status.currentVersion;
  const version =
    status.pending?.targetVersion ??
    (latest && current && isNewerVersion(latest, current) ? latest : null);
  if (!version) return null;
  if (!status.canSelfUpdate && status.ownerKind !== "npm") return null;
  return version;
}

export function createFleetUpdates(pool: PluginHosts): FleetUpdates {
  const readers = new Map<string, () => Promise<FleetStatus | null>>();
  const connected = () => pool.connected?.() ?? true;
  const hosts = () => (connected() ? pool.hosts() : []);
  const primary = pool.primaryHostId;
  const multiple = () =>
    Boolean(pool.registeredPeers?.().length || hosts().some((h) => h.serverId !== primary()));
  type Snapshot = { client: PluginHost["client"]; update: FleetUpdate | null };
  const [rows, setRows] = createSignal<Map<string, Snapshot>>(
    (previous = new Map<string, Snapshot>()) => {
      const online = new Map(hosts().map(({ serverId, client }) => [serverId, client]));
      const retained = new Set([primary(), ...(pool.registeredPeers?.() ?? []), ...online.keys()]);
      const next = new Map(previous);
      for (const [id, snapshot] of previous) {
        if (connected() && !retained.has(id)) next.delete(id);
        else if (snapshot.update?.online && online.get(id) !== snapshot.client) {
          next.set(id, {
            ...snapshot,
            update: { ...snapshot.update, online: false, sending: false },
          });
        }
      }
      return next;
    },
  );
  const row = (id: string | null) => (id ? rows().get(id)?.update : undefined);
  const available = () =>
    hosts().some(({ serverId }) => {
      const update = row(serverId);
      return update?.online && update.phase !== "waiting" && update.phase !== "applying";
    });

  const entries = () => hosts().map(({ serverId, client }) => ({ key: serverId, client }));
  observeHosts(entries, ({ key: id, client }, current) => {
    let status: FleetStatus | undefined;
    let sending = false;
    let reading: Promise<FleetStatus | null> | null = null;
    let sequence = 0;
    let error: string | null = null;
    const live = () =>
      current() && untrack(hosts).some((h) => h.serverId === id && h.client === client);
    const publish = (update: FleetUpdate | null) =>
      setRows((previous) => new Map(previous).set(id, { client, update }));
    const render = () => {
      if (!live() || !status) return;
      const version = offer(status);
      publish(
        version
          ? {
              id,
              version,
              currentVersion: status.currentVersion,
              work: status.work,
              phase: status.canSelfUpdate ? hostUpdatePhase(status) : "manual",
              online: true,
              sending,
              error:
                error ??
                (status.pending?.state === "failed"
                  ? status.pending.lastError || t("settings.hosts.updateFailed")
                  : null),
              act: (request) => act(request, version),
            }
          : null,
      );
    };
    const read = async () => {
      const next = await invokeRenRpc(client, "ren-host-update", "status", {});
      if (!Object.hasOwn(next, "ownerKind")) return null;
      return next;
    };
    const refreshStatus = async () => {
      const token = ++sequence;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), STATUS_TIMEOUT_MS);
      });
      try {
        const next = await Promise.race([read(), deadline]);
        if (token !== sequence || !next || !live()) return null;
        if (next.pending?.requestedAt !== status?.pending?.requestedAt) error = null;
        status = next;
        render();
        return next;
      } catch {
        if (token === sequence && status) {
          status = { ...status, work: null };
          render();
        }
        return null;
      } finally {
        clearTimeout(timer);
        reading = null;
      }
    };
    const refresh = () => {
      if (sending || !live()) return Promise.resolve(null);
      reading ??= refreshStatus();
      return reading;
    };
    const act = async (request: FleetUpdateRequest, version: string) => {
      if (!live() || sending || !status?.canSelfUpdate || offer(status) !== version) return;
      const initial = hostUpdatePhase(status);
      if (initial === "applying" || (request === "cancel" && initial !== "waiting")) return;
      sending = true;
      sequence++;
      error = null;
      render();
      try {
        let action = request;
        if (action === "update-all" || (action === "apply-now" && initial === "idle")) {
          const next = await read();
          if (!live() || !next) return;
          status = next;
          if (!next.canSelfUpdate || offer(next) !== version) return;
          const state = hostUpdatePhase(next);
          if (state === "idle") action = "apply-now";
          else if (state === "busy" && action === "update-all") action = "when-idle";
          else return;
        }
        const result =
          action === "cancel"
            ? await invokeRenRpc(client, "ren-host-update", "cancel", {})
            : await invokeRenRpc(client, "ren-host-update", action, { targetVersion: version });
        status = { ...status, ...result, work: result.work ?? status.work };
      } catch (err) {
        error = daemonErrorText(err);
      } finally {
        sending = false;
        render();
      }
    };
    readers.set(id, refresh);
    void refresh();
    return () => readers.delete(id);
  });
  const refresh = (offersOnly = false) => {
    const self = primary();
    const checks = [...readers].filter(([id]) => !offersOnly || row(id));
    if (!checks.length) return undefined;
    const primaryIndex = checks.findIndex(([id]) => id === self);
    return Promise.all(checks.map(([, read]) => read())).then(
      (results) => results[primaryIndex] ?? null,
    );
  };
  createInterval(() => {
    if (document.visibilityState === "visible") void refresh();
  }, 5 * 60_000);
  return { row, primary, multiple, available, refresh, connected };
}
