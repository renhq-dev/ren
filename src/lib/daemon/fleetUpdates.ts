import { createSignal, untrack } from "solid-js";
import type { RenPluginRpcOutput } from "@ren/protocol/ren/plugin-rpc";
import { t } from "../i18n/runtime";
import { daemonErrorText, invokeRenRpc } from "./daemonRpc";
import { observeHosts } from "./observeHosts";
import type { PluginHost, PluginHosts } from "./pluginHosts";
import { createInterval } from "../platform/clock";
import type { FleetUpdate, FleetUpdateRequest, FleetUpdates } from "../platform/hostUpdates";
import { isNewerVersion, readReleaseVersion } from "../platform/releaseCheck";

type Status = RenPluginRpcOutput<"ren-host-update", "status">;

function offer(status: Status) {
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

function phase({ pending, work, canSelfUpdate }: Status): FleetUpdate["phase"] {
  let state: FleetUpdate["phase"];
  if (!canSelfUpdate) state = "manual";
  else if (
    pending?.state === "applying" ||
    (pending?.state === "pending" && pending.mode === "now")
  )
    state = "applying";
  else if (pending?.state === "pending") state = "waiting";
  else if (!work) state = "unavailable";
  else state = work.blocking ? "busy" : "idle";
  return state;
}

export function createFleetUpdates(pool: PluginHosts): FleetUpdates {
  const readers = new Map<string, () => Promise<void>>();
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
    let status: Status | undefined;
    let sending = false;
    let reading = false;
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
              phase: phase(status),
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
    const refresh = async () => {
      if (sending || reading || !live()) return;
      const token = ++sequence;
      reading = true;
      try {
        const next = await read();
        if (token !== sequence || !next) return;
        if (next.pending?.requestedAt !== status?.pending?.requestedAt) error = null;
        status = next;
        render();
      } catch {
        if (token === sequence && status) {
          status = { ...status, work: null };
          render();
        }
      } finally {
        reading = false;
      }
    };
    const act = async (request: FleetUpdateRequest, version: string) => {
      if (!live() || sending || !status?.canSelfUpdate || offer(status) !== version) return;
      const initial = phase(status);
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
          if (offer(next) !== version) return;
          const state = phase(next);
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
    for (const [id, read] of readers) if (!offersOnly || row(id)) void read();
  };
  createInterval(() => {
    if (document.visibilityState === "visible") refresh();
  }, 5 * 60_000);
  return { row, primary, multiple, available, refresh, connected };
}
