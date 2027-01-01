import { randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  BlockingWorkSchema,
  HOST_UPDATE_FENCE,
  HOST_UPDATE_PLUGIN_ID,
  WorkerTargetSchema,
  type BlockingWork,
  type WorkerTarget,
} from "../packages/daemon/packages/protocol/src/ren/host-update.ts";
import { isRecord } from "../packages/daemon/packages/protocol/src/ren/records.ts";
import type {
  EdgeJsonRouteMap,
  HostUpdateStatus,
  PendingUpdate,
} from "../src/lib/platform/edgeContract.ts";
import {
  isNewerVersion,
  parseReleaseCheck,
  readReleaseVersion,
  type ReleaseCheck,
} from "../src/lib/platform/releaseCheck.ts";
import { writeAtomic } from "./fsAtomic.ts";
import { CliError, field, readJsonFile } from "./layout.ts";

type Request = EdgeJsonRouteMap["hostUpdateAction"]["body"];

export function parseHostUpdateRequest(raw: unknown): Request | null {
  if (!isRecord(raw) || Object.keys(raw).some((key) => key !== "action" && key !== "targetVersion"))
    return null;
  const { action } = raw;
  if (action !== "when-idle" && action !== "apply-now" && action !== "cancel") return null;
  if (raw.targetVersion === undefined || (raw.targetVersion === "latest" && action !== "cancel"))
    return { action };
  const targetVersion = readReleaseVersion(raw.targetVersion);
  return targetVersion && action !== "cancel" ? { action, targetVersion } : null;
}

export async function daemonWork(
  daemonHome: string,
  daemonUrl: string,
  target?: WorkerTarget,
): Promise<BlockingWork> {
  const { createHostClient } = await import("@ren/client/node");
  const ownerEndpoint = field(readJsonFile(path.join(daemonHome, "ren.pid")), "ownerEndpoint");
  const client = createHostClient(ownerEndpoint || daemonUrl, {
    clientId: `host-update-${randomUUID()}`,
    connectTimeoutMs: 3000,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return BlockingWorkSchema.parse(
      await client.invokePluginRpc(HOST_UPDATE_PLUGIN_ID, "work", target ? { target } : {}),
    );
  } finally {
    await client.close();
  }
}

interface HostOptions {
  stateDir: string;
  version: string;
  work(target?: WorkerTarget): Promise<BlockingWork>;
  release(force: boolean): Promise<ReleaseCheck>;
  stage?(version: string): Promise<void>;
  install(version: string): Promise<void>;
  ready(): Promise<boolean>;
}

function readPending(file: string): PendingUpdate | null {
  const raw = readJsonFile(file);
  if (!isRecord(raw)) return null;
  const { mode, requestedAt, state, lastError } = raw;
  const targetVersion = readReleaseVersion(raw.targetVersion);
  if (
    !targetVersion ||
    typeof requestedAt !== "string" ||
    !Number.isFinite(Date.parse(requestedAt)) ||
    (mode !== "when-idle" && mode !== "now") ||
    (state !== "pending" && state !== "applying" && state !== "failed") ||
    (lastError !== null && typeof lastError !== "string")
  )
    return null;
  const terminalWorker = WorkerTargetSchema.safeParse(raw.terminalWorker).data;
  return {
    targetVersion,
    mode,
    state,
    requestedAt,
    lastError,
    ...(terminalWorker && { terminalWorker }),
  };
}

export async function recordActivationFailure(stateDir: string, error: unknown) {
  const file = path.join(stateDir, "pending-update.json");
  const request = readPending(file);
  if (request?.state !== "applying") return;
  await fsp.rm(path.join(stateDir, "daemon", HOST_UPDATE_FENCE), { force: true });
  await writeAtomic(file, JSON.stringify(failure(request, error)) + "\n", 0o600);
}

function failure(request: PendingUpdate, error: unknown): PendingUpdate {
  return {
    ...request,
    state: "failed",
    lastError: error instanceof Error ? error.message : String(error),
  };
}

export function createHostUpdate(options: HostOptions) {
  const { stateDir, version } = options;
  const cachedRelease = () =>
    parseReleaseCheck(readJsonFile(path.join(stateDir, "release-check.json")));
  const file = path.join(stateDir, "pending-update.json");
  const fence = path.join(stateDir, "daemon", HOST_UPDATE_FENCE);
  let pending = readPending(file);
  let timer: NodeJS.Timeout | undefined;
  let restart: (() => void) | undefined;
  let running = false;
  let staged: PendingUpdate | undefined;
  let queue = Promise.resolve();

  function serialize<T>(fn: () => Promise<T>) {
    const result = queue.then(fn);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function save(next: PendingUpdate | null) {
    if (next) await writeAtomic(file, JSON.stringify(next) + "\n", 0o600);
    else await fsp.rm(file, { force: true });
    pending = next;
  }

  async function failed(request: PendingUpdate, error: unknown) {
    await fsp.rm(fence, { force: true });
    await save(failure(request, error));
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    if (restart && pending?.state === "pending") {
      timer = setTimeout(() => void poll().catch(console.error), delay);
      timer.unref();
    }
  }

  async function poll() {
    const request = pending;
    if (running || request?.state !== "pending") return;
    running = true;
    try {
      if (options.stage && staged !== request) {
        await options.stage(request.targetVersion);
        staged = request;
        if (pending !== request || !restart) return;
      }
      if (request.mode === "when-idle" && (await options.work(request.terminalWorker)).blocking)
        return;
      if (pending !== request || !restart) return;
      await writeAtomic(fence, request.requestedAt, 0o600);
      const blocked =
        request.mode === "when-idle" && (await options.work(request.terminalWorker)).blocking;
      const apply = await serialize(async () => {
        if (blocked || pending !== request || !restart) return false;
        await save({ ...request, state: "applying" });
        return restart;
      });
      if (!apply) {
        await fsp.rm(fence, { force: true });
        return;
      }
      const refresh = setInterval(() => {
        const now = new Date();
        void fsp.utimes(fence, now, now).catch(console.error);
      }, 15_000);
      try {
        await options.install(request.targetVersion);
        apply();
      } finally {
        clearInterval(refresh);
      }
    } catch (error) {
      await serialize(async () => {
        if (pending === request || pending?.state === "applying") await failed(request, error);
        else await fsp.rm(fence, { force: true });
      });
    } finally {
      running = false;
      schedule(pending === request ? 2000 : 0);
    }
  }

  async function status(): Promise<HostUpdateStatus> {
    const target = pending?.terminalWorker ?? cachedRelease()?.terminalWorker;
    const work =
      pending?.state === "applying"
        ? null
        : await options.work(target).catch((error) => {
            if (pending) return null;
            throw error;
          });
    return { canSelfUpdate: true, pending, work };
  }

  async function requestedRelease(targetVersion?: string) {
    if (pending?.state === "pending")
      return { latestVersion: pending.targetVersion, terminalWorker: pending.terminalWorker };
    const cached = cachedRelease()?.latestVersion;
    const force =
      !cached ||
      !isNewerVersion(cached, version) ||
      (targetVersion !== undefined && targetVersion !== cached);
    const release = await options.release(force);
    if (release.error) throw new CliError(release.error);
    return release;
  }

  async function act({ action, targetVersion }: Request): Promise<HostUpdateStatus> {
    await serialize(async () => {
      if (pending?.state === "applying") throw new CliError("The update is already applying.");
      if (action === "cancel") {
        await save(null);
        return;
      }
      const release = await requestedRelease(targetVersion);
      const latest = release.latestVersion;
      if (!targetVersion && latest === version && action === "apply-now") return;
      if (
        !latest ||
        !isNewerVersion(latest, version) ||
        (targetVersion && targetVersion !== latest)
      )
        throw new CliError("Release unavailable. Check for updates again.");
      await save({
        targetVersion: latest,
        requestedAt: new Date().toISOString(),
        mode: action === "when-idle" ? "when-idle" : "now",
        state: "pending",
        lastError: null,
        ...(release.terminalWorker && { terminalWorker: release.terminalWorker }),
      });
    });
    schedule(0);
    return { canSelfUpdate: true, pending, work: null };
  }

  return {
    status,
    act,
    poll,
    release: (force: boolean) => options.release(force),
    ownsUpgrade: (next: string) =>
      pending?.state === "applying" ||
      (pending?.state === "failed" && pending.targetVersion === next),
    async start(relaunch: () => void) {
      restart = relaunch;
      const request = pending;
      if (!request || request.state === "failed") return;
      if (request.state === "applying" || request.targetVersion === version) {
        try {
          if (request.targetVersion !== version || !(await options.ready()))
            throw new Error(`Could not verify renhq ${request.targetVersion} after restart.`);
          await fsp.rm(fence, { force: true });
          await save(null);
        } catch (error) {
          await failed(request, error);
        }
      } else if (!isNewerVersion(request.targetVersion, version)) {
        await failed(request, new Error("This release is older than the installed version."));
      } else schedule(0);
    },
    close() {
      restart = undefined;
      clearTimeout(timer);
    },
  };
}

export type HostUpdate = ReturnType<typeof createHostUpdate>;
