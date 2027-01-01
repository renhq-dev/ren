import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHostUpdate, recordActivationFailure, type HostUpdate } from "./hostUpdate.ts";
import { claimOwner } from "./service.ts";
import { SERVICE_LABEL, type Layout } from "./layout.ts";
import { createLocalRoutes } from "./localRoutes.ts";
import { createReleaseChecker } from "./releaseCheck.ts";
import { runUpdate } from "./update.ts";

const idle = {
  activeAgents: 0,
  activeWorkflows: 0,
  activeSwarms: 0,
  activeSchedules: 0,
  incompatibleTerminals: 0,
  blocking: false,
};
const busy = { ...idle, activeAgents: 1, blocking: true };
const target = { protocolVersion: 9, renProtocolVersion: 1 };
const work = vi.fn(async () => busy);
const install = vi.fn(async (_version: string) => {});
const restart = vi.fn();
const registry = vi.fn(async () => Response.json({ version: "2.0.0", terminalWorker: target }));
let stateDir: string;
let pending: string;
let fence: string;
let updates: HostUpdate;

function open(version = "1.0.0", ready = true, stage?: (version: string) => Promise<void>) {
  return createHostUpdate({
    stateDir,
    version,
    work,
    ...(stage && { stage }),
    release: createReleaseChecker({
      cacheFile: path.join(stateDir, "release-check.json"),
      disabled: false,
      fetch: registry,
    }),
    install,
    ready: async () => ready,
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  stateDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-update-host-"));
  pending = path.join(stateDir, "pending-update.json");
  fence = path.join(stateDir, "daemon/host-update.fence");
  updates = open();
  await updates.start(restart);
});
afterEach(async () => {
  updates.close();
  await fsp.rm(stateDir, { recursive: true, force: true });
});

it("leaves idle hosts alone and cancels a request during an outstanding assessment", async () => {
  await updates.poll();
  expect(existsSync(pending)).toBe(false);
  expect(work).not.toHaveBeenCalled();
  const assessment = Promise.withResolvers<typeof idle>();
  work.mockReturnValueOnce(assessment.promise);
  await updates.act({ action: "when-idle" });
  const poll = updates.poll();
  await updates.act({ action: "cancel" });
  assessment.resolve(idle);
  await poll;
  expect(existsSync(pending)).toBe(false);
  expect(existsSync(fence)).toBe(false);
  expect(install).not.toHaveBeenCalled();
});

it("only stages on request, before admission closes, and cancels without activating", async () => {
  updates.close();
  const downloaded = Promise.withResolvers<void>();
  const stage = vi.fn(() => downloaded.promise);
  updates = open("1.0.0", true, stage);
  await updates.start(restart);
  await updates.release(true);
  await updates.poll();
  expect(stage).not.toHaveBeenCalled();
  await updates.act({ action: "when-idle" });
  const poll = updates.poll();
  expect(stage).toHaveBeenCalledExactlyOnceWith("2.0.0");
  expect(existsSync(fence)).toBe(false);
  await updates.act({ action: "cancel" });
  downloaded.resolve();
  await poll;
  expect(work).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
});

it("allows cancellation until the final fenced assessment completes", async () => {
  const checking = Promise.withResolvers<void>();
  const result = Promise.withResolvers<typeof idle>();
  work.mockResolvedValueOnce(idle).mockImplementationOnce(() => {
    checking.resolve();
    return result.promise;
  });
  await updates.act({ action: "when-idle" });
  const poll = updates.poll();
  await checking.promise;
  expect(existsSync(fence)).toBe(true);
  await updates.act({ action: "cancel" });
  result.resolve(idle);
  await poll;
  expect(existsSync(pending)).toBe(false);
  expect(existsSync(fence)).toBe(false);
  expect(install).not.toHaveBeenCalled();
});

it("resumes a pinned release, rechecks under the fence and waits for verified relaunch", async () => {
  await updates.act({ action: "when-idle", targetVersion: "2.0.0" });
  await updates.poll();
  expect(work).toHaveBeenCalledWith(target);
  expect(install).not.toHaveBeenCalled();
  updates.close();
  updates = open();
  await updates.start(restart);
  work.mockResolvedValueOnce(idle).mockResolvedValueOnce(busy);
  await updates.poll();
  expect(install).not.toHaveBeenCalled();
  expect(existsSync(fence)).toBe(false);
  work.mockResolvedValue(idle);
  install.mockImplementationOnce(async () => {
    expect(existsSync(fence)).toBe(true);
    expect(JSON.parse(await fsp.readFile(pending, "utf8"))).toMatchObject({
      state: "applying",
      mode: "when-idle",
    });
    await expect(updates.act({ action: "cancel" })).rejects.toThrow("already applying");
  });
  await updates.poll();
  expect(install).toHaveBeenCalledExactlyOnceWith("2.0.0");
  expect(restart).toHaveBeenCalledOnce();
  updates.close();
  updates = open("2.0.0");
  await updates.start(restart);
  expect(existsSync(pending)).toBe(false);
  expect(existsSync(fence)).toBe(false);
});

it("upgrades a waiting intent to now and retains failure without retrying", async () => {
  await updates.act({ action: "when-idle" });
  await updates.poll();
  install.mockRejectedValueOnce(new Error("npm refused"));
  await updates.act({ action: "apply-now" });
  await updates.poll();
  expect(restart).not.toHaveBeenCalled();
  expect(existsSync(fence)).toBe(false);
  updates.close();
  updates = open();
  await updates.start(restart);
  await updates.poll();
  expect(install).toHaveBeenCalledOnce();
  expect((await updates.status()).pending).toMatchObject({
    state: "failed",
    mode: "now",
    lastError: "npm refused",
  });
});

it("releases admission and records a failed start before the edge can listen", async () => {
  await updates.act({ action: "apply-now" });
  await updates.poll();
  updates.close();
  await recordActivationFailure(stateDir, new Error("daemon unavailable"));
  updates = open("2.0.0");
  await updates.start(restart);
  expect((await updates.status()).pending).toMatchObject({
    state: "failed",
    lastError: "daemon unavailable",
  });
  expect(existsSync(fence)).toBe(false);
});

it("refreshes a mismatched cached release and keeps the selected version pinned", async () => {
  await fsp.writeFile(
    path.join(stateDir, "release-check.json"),
    JSON.stringify({ latestVersion: "1.1.0", checkedAt: Date.now() }),
  );
  const result = await updates.act({ action: "when-idle", targetVersion: "2.0.0" });
  expect(result.pending).toMatchObject({ targetVersion: "2.0.0", terminalWorker: target });
  expect(registry).toHaveBeenCalledOnce();
  await updates.act({ action: "apply-now" });
  expect(registry).toHaveBeenCalledOnce();
});

it("keeps an available matching release without refreshing it", async () => {
  await fsp.writeFile(
    path.join(stateDir, "release-check.json"),
    JSON.stringify({ latestVersion: "1.1.0", checkedAt: Date.now() }),
  );
  const result = await updates.act({ action: "when-idle", targetVersion: "1.1.0" });
  expect(result.pending?.targetVersion).toBe("1.1.0");
  expect(registry).not.toHaveBeenCalled();
});

it("retains verification failures after activation", async () => {
  await updates.act({ action: "apply-now" });
  await updates.poll();
  updates.close();
  updates = open("2.0.0", false);
  await updates.start(restart);
  expect((await updates.status()).pending?.state).toBe("failed");
  expect(existsSync(fence)).toBe(false);
});

it("shares the service coordinator with the loopback CLI and rejects non-actions", async () => {
  const layout: Layout = {
    root: stateDir,
    mode: "package",
    version: "1.0.0",
    entry: path.join(stateDir, "bin/ren.mjs"),
    daemon: ["unused"],
    daemonManifest: "",
    daemonStamp: "",
    appSource: null,
  };
  await claimOwner(stateDir, layout);
  await fsp.writeFile(
    path.join(stateDir, SERVICE_LABEL + ".plist"),
    `<string>${layout.entry}</string>`,
  );
  const routes = createLocalRoutes({ stateDir, serverMode: "service", hostUpdate: updates });
  const server = http.createServer((req, res) =>
    routes.middleware(req, res, () => res.writeHead(404).end()),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const origin = `http://127.0.0.1:${address.port}`;
    const url = origin + "/api/host-update";
    const out = vi.fn();
    const cli = (...args: string[]) =>
      runUpdate(args, {
        layout,
        env: { REN_STATE_DIR: stateDir, REN_LAUNCH_AGENTS_DIR: stateDir, REN_SERVICE_URL: origin },
        out,
        err: vi.fn(),
        uid: 0,
        execPath: process.execPath,
      });
    const read = await fetch(url);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ canSelfUpdate: true, work: busy, pending: null });
    expect((await fetch(url, { headers: { Origin: "https://other.test" } })).status).toBe(403);
    expect((await fetch(url, { headers: { "X-Forwarded-For": "127.0.0.1" } })).status).toBe(403);
    expect(
      (
        await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "when-idle" }),
        })
      ).status,
    ).toBe(403);
    expect(registry).not.toHaveBeenCalled();
    const post = (body: unknown) =>
      fetch(url, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({ action: "apply-now", command: "untrusted" })).status).toBe(400);
    await fsp.writeFile(
      path.join(stateDir, "release-check.json"),
      JSON.stringify({ latestVersion: "1.0.0", checkedAt: Date.now() }),
    );
    registry.mockResolvedValueOnce(Response.json({ version: "1.0.0" }));
    await cli();
    expect(out).toHaveBeenLastCalledWith("renhq 1.0.0 is up to date");
    expect(registry).toHaveBeenCalledOnce();
    expect(existsSync(pending)).toBe(false);
    registry.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(cli()).rejects.toThrow("npm answered 503");
    expect(existsSync(pending)).toBe(false);
    await cli("--when-idle");
    await cli("--status");
    expect(JSON.parse(out.mock.calls.at(-1)?.[0])).toMatchObject({
      canSelfUpdate: true,
      pending: { mode: "when-idle", targetVersion: "2.0.0" },
      work: busy,
    });
    await cli("--cancel");
    expect((await post({ action: "apply-now", targetVersion: "3.0.0" })).status).toBe(409);
    expect(existsSync(pending)).toBe(false);
    expect(install).not.toHaveBeenCalled();
  } finally {
    routes.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
