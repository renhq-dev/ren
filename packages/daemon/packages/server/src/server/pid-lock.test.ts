import { mkdtemp, open, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import {
  acquirePidLock,
  getPidLockInfo,
  isLocked,
  PidLockError,
  refreshPidLock,
  releasePidLock,
  updatePidLock,
} from "./pid-lock.js";

describe("pid-lock ownership", () => {
  test("writes and releases lock for explicit owner pid", async () => {
    const parent = await mkdtemp(join(tmpdir(), "ren-pid-lock-owner-"));
    const renHome = join(parent, "home");
    const ownerPid = process.pid + 10_000;

    try {
      await (
        acquirePidLock as unknown as (
          home: string,
          sockPath: string | null,
          options: { ownerPid: number },
        ) => Promise<void>
      )(renHome, null, { ownerPid });

      if (process.platform !== "win32") {
        expect((await stat(renHome)).mode & 0o777).toBe(0o700);
      }
      const lock = await getPidLockInfo(renHome);
      expect(lock?.pid).toBe(ownerPid);
      expect(lock?.listen).toBeNull();
      expect(lock?.ownerEndpoint).toBeUndefined();
      expect(lock?.heartbeat).toBe(true);

      await updatePidLock(
        renHome,
        {
          listen: "127.0.0.1:6767",
          serverId: "srv_test",
          ownerEndpoint: "/run/user/1000/ren/owner-1234567890abcdef.sock",
        },
        { ownerPid },
      );

      const updatedLock = await getPidLockInfo(renHome);
      expect(updatedLock?.listen).toBe("127.0.0.1:6767");
      expect(updatedLock?.ownerEndpoint).toBe("/run/user/1000/ren/owner-1234567890abcdef.sock");

      // Degraded worker without ownerEndpoint clears the previous ownerEndpoint.
      await updatePidLock(
        renHome,
        { listen: "127.0.0.1:6767", serverId: "srv_test" },
        { ownerPid },
      );
      const degradedLock = await getPidLockInfo(renHome);
      expect(degradedLock?.listen).toBe("127.0.0.1:6767");
      expect(degradedLock?.ownerEndpoint).toBeUndefined();

      // Worker exit clears both listen and ownerEndpoint.
      await updatePidLock(
        renHome,
        { listen: null, serverId: null, ownerEndpoint: undefined },
        { ownerPid },
      );
      const clearedLock = await getPidLockInfo(renHome);
      expect(clearedLock?.listen).toBeNull();
      expect(clearedLock?.ownerEndpoint).toBeUndefined();

      await (
        releasePidLock as unknown as (home: string, options: { ownerPid: number }) => Promise<void>
      )(renHome, { ownerPid: ownerPid + 1 });
      const lockAfterWrongOwnerRelease = await getPidLockInfo(renHome);
      expect(lockAfterWrongOwnerRelease?.pid).toBe(ownerPid);

      await (
        releasePidLock as unknown as (home: string, options: { ownerPid: number }) => Promise<void>
      )(renHome, { ownerPid });
      const lockAfterOwnerRelease = await getPidLockInfo(renHome);
      expect(lockAfterOwnerRelease).toBeNull();
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  test("keeps a stale heartbeat lock when the recorded pid is alive without a reachability check", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-stale-heartbeat-"));
    const replacementOwnerPid = process.pid + 10_000;

    try {
      const pidPath = join(renHome, "ren.pid");
      await writeFile(
        pidPath,
        JSON.stringify({
          pid: process.pid,
          startedAt: new Date().toISOString(),
          hostname: "old-host",
          uid: process.getuid?.() ?? 0,
          listen: "127.0.0.1:6767",
          heartbeat: true,
        }),
      );
      const staleTime = new Date(Date.now() - 10 * 60_000);
      await utimes(pidPath, staleTime, staleTime);

      await expect(isLocked(renHome)).resolves.toMatchObject({ locked: true });
      await expect(
        acquirePidLock(renHome, null, { ownerPid: replacementOwnerPid }),
      ).rejects.toThrow("Another ren daemon is already running");

      const lock = await getPidLockInfo(renHome);
      expect(lock?.pid).toBe(process.pid);
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });

  test("preserves a stale live desktop heartbeat lock", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-stale-desktop-heartbeat-"));
    const replacementOwnerPid = process.pid + 10_000;

    try {
      const pidPath = join(renHome, "ren.pid");
      await writeFile(
        pidPath,
        JSON.stringify({
          pid: process.pid,
          startedAt: new Date().toISOString(),
          hostname: "old-host",
          uid: process.getuid?.() ?? 0,
          listen: "127.0.0.1:6767",
          heartbeat: true,
        }),
      );
      const staleTime = new Date(Date.now() - 10 * 60_000);
      await utimes(pidPath, staleTime, staleTime);

      await expect(
        acquirePidLock(renHome, null, { ownerPid: replacementOwnerPid }),
      ).rejects.toThrow("Another ren daemon is already running");

      const lock = await getPidLockInfo(renHome);
      expect(lock?.pid).toBe(process.pid);
      expect(lock?.listen).toBe("127.0.0.1:6767");
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });

  test("keeps a stale live lock written by a pre-heartbeat daemon", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-legacy-live-"));
    const pidPath = join(renHome, "ren.pid");

    try {
      await writeFile(
        pidPath,
        JSON.stringify({
          pid: process.pid,
          startedAt: new Date().toISOString(),
          hostname: "old-host",
          uid: process.getuid?.() ?? 0,
          listen: "127.0.0.1:6767",
        }),
      );
      const staleTime = new Date(Date.now() - 10 * 60_000);
      await utimes(pidPath, staleTime, staleTime);

      await expect(
        acquirePidLock(renHome, null, { ownerPid: process.pid + 10_000 }),
      ).rejects.toThrow("Another ren daemon is already running");

      const lock = await getPidLockInfo(renHome);
      expect(lock?.pid).toBe(process.pid);
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });

  test("preserves a stale live legacy desktop lock", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-legacy-desktop-"));
    const replacementOwnerPid = process.pid + 10_000;
    const pidPath = join(renHome, "ren.pid");

    try {
      await writeFile(
        pidPath,
        JSON.stringify({
          pid: process.pid,
          startedAt: new Date().toISOString(),
          hostname: "old-host",
          uid: process.getuid?.() ?? 0,
          listen: "127.0.0.1:6767",
        }),
      );
      const staleTime = new Date(Date.now() - 10 * 60_000);
      await utimes(pidPath, staleTime, staleTime);

      await expect(
        acquirePidLock(renHome, null, { ownerPid: replacementOwnerPid }),
      ).rejects.toThrow("Another ren daemon is already running");

      const lock = await getPidLockInfo(renHome);
      expect(lock?.pid).toBe(process.pid);
      expect(lock?.heartbeat).toBeUndefined();
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });

  test("rejects a heartbeat refresh after another supervisor takes ownership", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-refresh-owner-"));

    try {
      await acquirePidLock(renHome, null, { ownerPid: process.pid + 10_000 });

      await expect(refreshPidLock(renHome, { ownerPid: process.pid })).rejects.toBeInstanceOf(
        PidLockError,
      );
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });

  test("retries a heartbeat refresh while its owner is rewriting the lock", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-refresh-rewrite-"));
    const pidPath = join(renHome, "ren.pid");

    try {
      await acquirePidLock(renHome, null, { ownerPid: process.pid });
      const lock = await getPidLockInfo(renHome);
      expect(lock).not.toBeNull();

      const rewriteHandle = await open(pidPath, "r+");
      await rewriteHandle.truncate(0);

      const refresh = refreshPidLock(renHome, { ownerPid: process.pid });
      await new Promise((resolve) => setTimeout(resolve, 250));
      await rewriteHandle.writeFile(JSON.stringify(lock));
      await rewriteHandle.close();

      await expect(refresh).resolves.toBeUndefined();
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });

  test("keeps a fresh lock when the recorded pid is alive", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-fresh-heartbeat-"));

    try {
      await writeFile(
        join(renHome, "ren.pid"),
        JSON.stringify({
          pid: process.pid,
          startedAt: new Date().toISOString(),
          hostname: "current-host",
          uid: process.getuid?.() ?? 0,
          listen: "127.0.0.1:6767",
          heartbeat: true,
        }),
      );

      await expect(
        acquirePidLock(renHome, null, { ownerPid: process.pid + 10_000 }),
      ).rejects.toThrow("Another ren daemon is already running");

      const lock = await getPidLockInfo(renHome);
      expect(lock?.pid).toBe(process.pid);
      expect(lock?.listen).toBe("127.0.0.1:6767");
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });

  test("starts over an empty lock file left by a supervisor killed before writing it", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-empty-"));
    const ownerPid = process.pid + 10_000;

    try {
      await writeFile(join(renHome, "ren.pid"), "");

      await expect(getPidLockInfo(renHome)).resolves.toBeNull();
      await acquirePidLock(renHome, null, { ownerPid });

      const lock = await getPidLockInfo(renHome);
      expect(lock?.pid).toBe(ownerPid);
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });

  test("keeps a lock file whose contents cannot be read as a lock", async () => {
    const renHome = await mkdtemp(join(tmpdir(), "ren-pid-lock-unparseable-"));
    const pidPath = join(renHome, "ren.pid");

    try {
      await writeFile(pidPath, JSON.stringify({ pid: "unknown" }));

      await expect(
        acquirePidLock(renHome, null, { ownerPid: process.pid + 10_000 }),
      ).rejects.toThrow("Cannot read daemon state");

      await expect(readFile(pidPath, "utf-8")).resolves.toBe(JSON.stringify({ pid: "unknown" }));
    } finally {
      await rm(renHome, { recursive: true, force: true });
    }
  });
});
