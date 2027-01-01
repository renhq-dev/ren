import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { main } from "./cli.ts";
import {
  activateRuntime,
  managedEnvironment,
  RecoveryRequired,
  runtimeHealthy,
  unpackRuntime,
  verifyManifest,
} from "./hostRuntime.ts";
import { checkOwner, resolveLayout, runtimeDirectory, type CliContext } from "./layout.ts";
import { readJsonFileSync } from "./json.ts";
import { claimOwner } from "./installation.ts";
import { runService } from "./service.ts";
import { runUpdate } from "./update.ts";

let home: string;
let state: string;
let dir: string;
let db: string;
let ctx: CliContext;

async function write(root: string, name: string, body: string) {
  const file = path.join(root, name);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, body, { mode: 0o755 });
}

async function fixture(root: string, version: string) {
  const daemon = "node_modules/@renhq/daemon";
  await write(
    root,
    "package.json",
    JSON.stringify({ name: "renhq", hostPlatform: `${process.platform}-${process.arch}`, version }),
  );
  await write(root, "ren", "#!/bin/sh\nexit 0\n");
  await write(root, "libexec/node", "#!/bin/sh\nexit 0\n");
  await write(root, "bin/ren.mjs", "");
  await write(root, daemon + "/package.json", '{"name":"@renhq/daemon"}');
  await write(root, daemon + "/node_modules/@ren/cli/package.json", '{"version":"0.1.0"}');
  await write(root, daemon + "/node_modules/@ren/server/dist/.ren-build", "abcdef012345");
  await write(
    root,
    "dist/manifest.json",
    JSON.stringify({ bundleId: version, builtAt: "today", minNativeApi: 1, appVersion: version }),
  );
  return resolveLayout(path.join(root, "bin/ren.mjs"), { REN_DAEMON_BIN: "unexpected" });
}

beforeEach(async () => {
  home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "ren-host-test-")));
  state = path.join(home, "state");
  const env = {
    HOME: home,
    SHELL: "/bin/sh",
    REN_STATE_DIR: state,
    XDG_DATA_HOME: path.join(home, "user data"),
    SYSTEMCTL_BIN: path.join(home, "systemctl"),
  };
  dir = runtimeDirectory(env, "linux");
  db = path.join(state, "daemon/ren.db");
  ctx = {
    env,
    platform: "linux",
    layout: await fixture(path.join(home, "download"), "1.0.0"),
    uid: 123,
    execPath: process.execPath,
    out: vi.fn(),
    err: vi.fn(),
  };
  await write(home, "systemctl", '#!/bin/sh\necho "$@" >> "$HOME/calls"\n');
});

afterEach(async () => {
  await fsp.rm(home, { recursive: true, force: true });
});

it("validates Tauri minisign data and its trusted comment, failing closed on a missing or changed signature", () => {
  const key =
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDgwNTk0NTI1NDgwMkQ4NUEKUldSYTJBSklKVVZaZ01Lak05aVRzN2grYS9CTnpmWVNSMzNlZXVIMFg3aG9vR2hxYk1pWC81dEYK";
  const signature =
    "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSYTJBSklKVVZaZ0RNeDNRSS9DUVYyQkV6dGZZSEl0ZWUvak1uTFF0eVpkdWRpdjg5L3pacUxsM1g2eC9GbjhObC9yZ3B6VFhyZnVwMTBtM3IvbmJGejBEMU5za1FOZFFrPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4NzgzNzg5CWZpbGU6c2FtcGxlCnIveDF6eitISHFFQlZoOVNmWU5DVWtxRjJTSkpZK2NPV3ozWFFGbkxKS20vRithRjVxUmRNaXdzRFNqZlpBNDhLYXloQmJhRktWdjlzQXFoRnJPZ0FRPT0K";
  const original = Buffer.from("test\n");
  verifyManifest(original, signature, key);
  expect(() => verifyManifest(Buffer.from("wrong"), signature, key)).toThrow(/signature/);
  expect(() => verifyManifest(original, "", key)).toThrow(/signature/);
  const changed = Buffer.from(signature, "base64").toString().replace("sample", "changed");
  expect(() => verifyManifest(original, Buffer.from(changed).toString("base64"), key)).toThrow(
    /signature/,
  );
});

it("installs from a tarball directory once, tracks current across versions and keeps data on uninstall", async () => {
  await runService("install", ctx);
  const unit = path.join(home, ".config/systemd/user/ren-host.service");
  expect(await fsp.readFile(unit, "utf8")).toContain(`"${dir}/current/ren" up`);
  expect(await fsp.readlink(path.join(dir, "current"))).toBe("1.0.0");
  const owner = path.join(state, "owner.json");
  expect((await fsp.stat(owner)).mode & 0o777).toBe(0o600);
  expect(readJsonFileSync(owner)).toMatchObject({
    kind: "managed",
    root: dir,
  });
  await write(ctx.layout.root, "bin/ren.mjs", "different");
  await runService("install", ctx);
  expect(await fsp.readFile(path.join(dir, "current/bin/ren.mjs"), "utf8")).toBe("");
  await runService("status", ctx);
  await runService("restart", ctx);
  await runService("uninstall", ctx);
  const calls = await fsp.readFile(path.join(home, "calls"), "utf8");
  for (const cmd of ["enable --now", "show", "restart", "disable --now"])
    expect(calls).toContain(`--user ${cmd} ren-host.service`);
  await expect(fsp.stat(unit)).rejects.toMatchObject({ code: "ENOENT" });
  expect(checkOwner(state, await fixture(path.join(dir, "2.0.0"), "2.0.0"))).toBe(true);
});

it.each(["restart", "service restart"])(
  "ren %s restarts the active Linux daemon after the edge and keeps terminals",
  async (command) => {
    await runService("install", ctx);
    const active = await fixture(path.join(dir, "2.0.0"), "2.0.0");
    await fsp.unlink(path.join(dir, "current"));
    await fsp.symlink(active.version, path.join(dir, "current"));
    await write(home, "login", '#!/bin/sh\necho "/tools/bin:$PATH"\n');
    await write(
      active.root,
      "libexec/node",
      `#!/bin/sh
case "$PATH" in /tools/bin:*) ;; *) exit 1 ;; esac
shift 2
echo "$@" >> "$HOME/calls"
if [ "$2" = status ]; then echo '{"localDaemon":"running"}'; fi
`,
    );
    const code = await main(command.split(" "), {
      entry: ctx.layout.entry,
      platform: "linux",
      io: ctx,
      env: { ...ctx.env, SHELL: path.join(home, "login"), PATH: "/usr/bin:/bin" },
    });
    expect(code).toBe(0);
    const daemonHome = path.join(state, "daemon");
    expect(
      (await fsp.readFile(path.join(home, "calls"), "utf8")).trim().split("\n").slice(-4),
    ).toEqual([
      `daemon status --json --home ${daemonHome}`,
      "--user restart ren-host.service",
      `daemon stop --keep-terminals --home ${daemonHome}`,
      `daemon start --home ${daemonHome}`,
    ]);
  },
);

it("keeps the managed Linux daemon running if the edge fails to come back", async () => {
  await write(
    ctx.layout.root,
    "libexec/node",
    `#!/bin/sh
echo "$@" >> "$HOME/calls"
echo '{"localDaemon":"running"}'
`,
  );
  await runService("install", ctx);
  const offline = vi.fn(async () => new Response(null, { status: 503 }));
  await expect(
    runService("restart", {
      ...ctx,
      env: { ...ctx.env, REN_SERVICE_URL: "http://127.0.0.1:12345", SERVICE_READY_SECONDS: "0" },
      fetch: offline,
    }),
  ).rejects.toThrow(/skipped daemon restart/);
  expect(offline).toHaveBeenCalledOnce();
  const calls = await fsp.readFile(path.join(home, "calls"), "utf8");
  expect(calls).toContain("--user restart ren-host.service");
  expect(calls).not.toContain("daemon stop");
});

it.each(["checkout", "npm"])("refuses to claim %s state during bootstrap", async (kind) => {
  await write(state, "owner.json", JSON.stringify({ kind, root: home }));
  await expect(runService("install", ctx)).rejects.toThrow(/belongs to/);
  await expect(fsp.stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
});

it("requires the running managed host to serve the installed bundle and app version", async () => {
  const { layout, env } = ctx;
  await write(
    layout.root,
    "libexec/node",
    `#!/bin/sh
echo '{"localDaemon":"running","daemonVersion":"0.1.0","renBuild":"abcdef012345"}'
`,
  );
  const local = "http://127.0.0.1:12345";
  const bundle = {
    bundleId: layout.version,
    appVersion: layout.version,
    builtAt: "today",
    minNativeApi: 1,
  };
  const check = (manifest: unknown) => {
    vi.stubGlobal("fetch", async (url: string) =>
      Response.json(url === local + "/api/daemon" ? { address: "127.0.0.1:12346" } : manifest),
    );
    return runtimeHealthy(layout, env, local);
  };
  try {
    expect(await check({ bundleId: layout.version })).toBe(false);
    expect(await check({ ...bundle, appVersion: "2.0.0" })).toBe(false);
    expect(await check({ ...bundle, bundleId: "stale" })).toBe(false);
    expect(await check(bundle)).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("routes even a forced managed update through the local service and never npm", async () => {
  await claimOwner(state, ctx.layout);
  const post = vi.fn(async () => Response.json({ canSelfUpdate: true, pending: null }));
  await runUpdate(["--force"], {
    ...ctx,
    fetch: post,
    env: { ...ctx.env, REN_SERVICE_URL: "http://127.0.0.1:12345" },
  });
  expect(post).toHaveBeenCalledWith(
    new URL("http://127.0.0.1:12345/api/host-update"),
    expect.objectContaining({ method: "POST", body: JSON.stringify({ action: "apply-now" }) }),
  );
});

it("resolves login tools and filters the private node directory even via a symlink", async () => {
  const privateBin = path.join(ctx.layout.root, "libexec");
  expect(ctx.layout.daemon[0]).toBe(path.join(privateBin, "node"));
  const link = path.join(home, "link");
  await fsp.symlink(privateBin, link);
  await write(home, "login", '#!/bin/sh\necho banner\necho "/tools/bin:$PATH"\n');
  const { PATH } = await managedEnvironment({
    ...ctx,
    env: { ...ctx.env, PATH: link + ":" + privateBin, SHELL: path.join(home, "login") },
  });
  const dirs = PATH.split(":");
  expect(dirs[0]).toBe("/tools/bin");
  expect(dirs).toContain(path.join(home, ".local/share/mise/shims"));
  expect(dirs).not.toContain(link);
  expect(dirs).not.toContain(privateBin);
});

it("rolls back a failed boot before the daemon creates its database", async () => {
  await runService("install", ctx);
  const previous = resolveLayout(path.join(dir, "1.0.0/bin/ren.mjs"), ctx.env);
  const next = await fixture(path.join(dir, "2.0.0"), "2.0.0");
  await expect(
    activateRuntime(previous, next.version, ctx.env, "", async () => {
      throw new Error("bad boot");
    }),
  ).rejects.toThrow("bad boot");
  expect(await fsp.readlink(path.join(dir, "current"))).toBe("1.0.0");
  await expect(fsp.stat(db)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["healthy", "failed", "breaking"] as const)(
  "stages verified bytes and handles %s activation",
  async (outcome) => {
    await runService("install", ctx);
    const current = path.join(dir, "current");
    const previous = resolveLayout(path.join(dir, "1.0.0/bin/ren.mjs"), ctx.env);
    const next = await fixture(path.join(home, "new"), "2.0.0");
    const bytes = execFileSync("tar", ["-czf", "-", "-C", next.root, "."]);
    const release = {
      version: next.version,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      url: "",
      terminalWorker: { protocolVersion: 1, renProtocolVersion: 1 },
    };
    await expect(unpackRuntime(dir, release, Buffer.from("bad"))).rejects.toThrow(/SHA256/);
    await unpackRuntime(dir, release, bytes);
    expect(await fsp.readlink(current)).toBe("1.0.0");
    await fsp.mkdir(path.dirname(db), { recursive: true });
    const sql = new DatabaseSync(db);
    sql.exec(
      "CREATE TABLE schema_versions(module TEXT, min_reader_version INTEGER); INSERT INTO schema_versions VALUES ('agents',1)",
    );
    sql.close();
    const activation = activateRuntime(previous, next.version, ctx.env, "", async () => {
      expect(await fsp.readlink(current)).toBe("2.0.0");
      if (outcome === "healthy") return;
      if (outcome === "breaking") {
        const migration = new DatabaseSync(db);
        migration.exec("UPDATE schema_versions SET min_reader_version=2");
        migration.close();
      }
      throw new Error("bad boot");
    });
    const result = await activation.catch((error: unknown) => error);
    const expected = {
      healthy: undefined,
      failed: new Error("bad boot"),
      breaking: expect.any(RecoveryRequired),
    };
    expect(result).toEqual(expected[outcome]);
    expect(await fsp.readlink(current)).toBe(outcome === "failed" ? "1.0.0" : "2.0.0");
    expect(checkOwner(state, previous)).toBe(true);
  },
);
