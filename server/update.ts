import { hostRelease } from "./hostRuntime.ts";
import { existsSync } from "node:fs";
import path from "node:path";
import { isLoopbackHost } from "../src/lib/platform/devServer.ts";
import { EDGE_ROUTES, type HostUpdateAction } from "../src/lib/platform/edgeContract.ts";
import { asRecord } from "../packages/daemon/packages/protocol/src/ren/records.ts";
import {
  bin,
  canonicalPath,
  checkOwner,
  CliError,
  daemonRelease,
  daemonStatus,
  field,
  isDaemonOutdated,
  PACKAGE_NAME,
  probe,
  readJsonFile,
  readVersion,
  release,
  run,
  seconds,
  SERVICE_LABEL,
  stateDirOf,
  type Env,
  type CliContext,
} from "./layout.ts";
import {
  guardInstallation,
  installHint,
  serviceRuns,
  kickstartService,
  restartDaemonKeepingTerminals,
  servicePaths,
  waitFor,
} from "./service.ts";

type UpdateContext = Omit<CliContext, "platform">;

interface UpdateOptions {
  check: boolean;
  force: boolean;
  finish: string | null;
}

const fail = (message: string): never => {
  throw new CliError(`update: ${message}`);
};

function parseUpdateArgs(args: readonly string[]): UpdateOptions {
  const options: UpdateOptions = { check: false, force: false, finish: null };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];
    if (arg === "--check") options.check = true;
    else if (arg === "--force") options.force = true;
    else if (arg === "--finish" && next) {
      options.finish = next;
      i++;
    } else throw new CliError("usage: ren update [--check] [--force]", 2);
  }
  return options;
}

async function npmRoot({ layout, env }: Pick<UpdateContext, "layout" | "env">): Promise<string> {
  const npm = bin(env, "NPM_BIN", "npm");
  const globalRoot = await run([npm, "root", "-g"], { env });
  if (globalRoot.code !== 0) fail(`npm root -g failed: ${globalRoot.stderr.trim()}`);
  const prefixRoot = globalRoot.stdout.trim();
  if (canonicalPath(layout.root) !== canonicalPath(path.join(prefixRoot, PACKAGE_NAME))) {
    fail(
      `${layout.root} isn't npm's global ${PACKAGE_NAME} (${path.join(prefixRoot, PACKAGE_NAME)}); update it with the package manager that installed it`,
    );
  }
  return prefixRoot;
}

async function updatePackage(ctx: UpdateContext, options: UpdateOptions): Promise<void> {
  const { layout, env, out } = ctx;
  const prefixRoot = await npmRoot(ctx);
  const npm = bin(env, "NPM_BIN", "npm");
  const view = await run([npm, "view", PACKAGE_NAME, "version"], { env });
  const latest = view.stdout.trim().split("\n").at(-1)?.trim() ?? "";
  if (view.code !== 0 || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(latest))
    fail(`couldn't read the latest ${PACKAGE_NAME} version from npm`);
  const current = layout.version;
  if (options.check) {
    out(
      latest === current
        ? `${PACKAGE_NAME} ${current} is up to date`
        : `${PACKAGE_NAME} ${latest} is available (installed: ${current}); run ren update`,
    );
    return;
  }
  if (latest === current && !options.force) {
    out(`${PACKAGE_NAME} ${current} is up to date`);
    return;
  }
  await guardInstallation(ctx);
  await installPackage(ctx, latest, prefixRoot);
  const finished = await run([ctx.execPath, layout.entry, "update", "--finish", current], {
    env,
    inherit: true,
  });
  if (finished.code !== 0) throw new CliError("", finished.code);
}

export async function installPackage(
  ctx: Pick<UpdateContext, "layout" | "env" | "out">,
  latest: string,
  root?: string,
): Promise<void> {
  const { layout, env, out } = ctx;
  const prefixRoot = root ?? (await npmRoot(ctx));
  const npm = bin(env, "NPM_BIN", "npm");
  if (!checkOwner(stateDirOf(env), layout)) fail("missing installation owner");
  out(`update: installing ${PACKAGE_NAME}@${latest} into ${path.dirname(prefixRoot)}`);
  const installed = await run(
    [npm, "install", "--global", "--no-fund", "--no-audit", `${PACKAGE_NAME}@${latest}`],
    {
      env,
      echoStderr: true,
    },
  );
  if (installed.code !== 0) {
    if (/EACCES|EPERM/.test(installed.stderr)) {
      fail(
        `npm can't write to ${prefixRoot}. Don't use sudo: give your user that directory, or move npm's prefix (npm config set prefix ~/.local), then reinstall ${PACKAGE_NAME}`,
      );
    }
    fail(`npm install --global ${PACKAGE_NAME}@${latest} failed`);
  }
  const now = readVersion(path.join(layout.root, "package.json"));
  if (now !== latest)
    fail(
      `npm reported success, but ${layout.root} still holds ${PACKAGE_NAME} ${now || "nothing"}`,
    );
}

async function finishPackage(ctx: UpdateContext, from: string): Promise<void> {
  const { layout, env, out } = ctx;
  const paths = servicePaths(env);
  out(`update: ${PACKAGE_NAME} ${from} → ${layout.version}`);
  const childEnv: Env = { ...env, REN_STATE_DIR: paths.stateDir };
  if (serviceRuns(paths, layout.entry)) {
    const bundleId = layout.appSource
      ? field(readJsonFile(path.join(layout.appSource, "manifest.json")), "bundleId")
      : "";
    const serving = async () => {
      const result = await probe(
        `${paths.server}${EDGE_ROUTES.bundleManifest.path}`,
        "application/json",
        {
          fetcher: ctx.fetch,
        },
      );
      if (result === null) return false;
      try {
        const parsed: unknown = JSON.parse(result.body);
        return asRecord(parsed)?.bundleId === bundleId;
      } catch {
        return false;
      }
    };
    if (await waitFor(serving, seconds(env, "UPDATE_RELAUNCH_SECONDS", 15))) {
      out(`update: ${SERVICE_LABEL} relaunched on ${PACKAGE_NAME} ${layout.version}`);
      return;
    }
    await kickstartService(ctx, childEnv, "update");
    if (!(await waitFor(serving, seconds(env, "SERVICE_READY_SECONDS", 30)))) {
      fail(
        `${SERVICE_LABEL} isn't serving ${PACKAGE_NAME} ${layout.version} at ${paths.server}; check ${paths.log}`,
      );
    }
    out(`update: restarted ${SERVICE_LABEL} on ${PACKAGE_NAME} ${layout.version}`);
    return;
  }
  await upgradeDaemon(ctx, childEnv, paths.daemonHome);
  out(`update: restart any running ren up to serve ${PACKAGE_NAME} ${layout.version}`);
}

async function upgradeDaemon(ctx: UpdateContext, env: Env, home: string): Promise<void> {
  const { layout, out } = ctx;
  const status = await daemonStatus(layout, env, home);
  if (status.state !== "running") return;
  const want = daemonRelease(layout);
  if (!isDaemonOutdated(status, want)) return;
  out(
    `update: upgrading ren server from ${release(status.version, status.build)} to ${release(want.version, want.build)}`,
  );
  await restartDaemonKeepingTerminals(ctx, env, home, "update", { inherit: true });
}

async function updateCheckout(ctx: UpdateContext, options: UpdateOptions): Promise<void> {
  const { layout, env, out } = ctx;
  const git = bin(env, "GIT_BIN", "git");
  const pnpm = bin(env, "PNPM_BIN", "pnpm");
  const inRoot = { env, cwd: layout.root };
  const text = async (...args: string[]) => {
    const result = await run([git, ...args], inRoot);
    return result.code === 0 ? result.stdout.trim() : null;
  };
  const branch = await text("rev-parse", "--abbrev-ref", "HEAD");
  const upstream = await text("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}");
  const dirty = await text("status", "--porcelain");
  if (branch !== "main" || upstream !== "origin/main" || dirty !== "") {
    fail(`${layout.root} must be a clean main checkout tracking origin/main`);
  }
  const paths = servicePaths(env);
  const ownsService = serviceRuns(paths, layout.entry);
  if (existsSync(paths.plist) && !ownsService) {
    fail(
      `${SERVICE_LABEL} runs another ren install (${paths.plist}); update that install, or run ${installHint(layout)} here first`,
    );
  }
  if ((await run([git, "fetch", "--quiet", "origin", "main"], inRoot)).code !== 0)
    fail("git fetch origin main failed");
  const behindRaw = await text("rev-list", "--count", "HEAD..origin/main");
  if (behindRaw === null || !/^\d+$/.test(behindRaw))
    fail("couldn't count commits behind origin/main");
  const behind = Number(behindRaw);
  if (options.check) {
    out(
      behind > 0
        ? `${behind} new commit${behind === 1 ? "" : "s"} on origin/main; run ren update`
        : "ren is up to date with origin/main",
    );
    return;
  }
  if (behind === 0 && !options.force) {
    out("ren is up to date with origin/main");
    return;
  }
  await guardInstallation(ctx);
  const commands: readonly [string, ...string[]][] = [
    [git, "pull", "--ff-only"],
    [pnpm, "install", "--frozen-lockfile"],
    [pnpm, "run", "deploy"],
  ];
  for (const command of commands) {
    if ((await run(command, { ...inRoot, inherit: true })).code !== 0)
      fail(`${path.basename(command[0])} ${command.slice(1).join(" ")} failed`);
  }
  if (ownsService) {
    await kickstartService(ctx, env, "update");
    out(`update: restarted ${SERVICE_LABEL}`);
    return;
  }
  out("update: deployed; restart pnpm run up to load the updated ren");
}

async function serviceUpdate(
  ctx: UpdateContext,
  action: HostUpdateAction | "status",
): Promise<void> {
  const paths = servicePaths(ctx.env);
  if (
    (ctx.layout.mode !== "managed" &&
      (ctx.layout.mode !== "package" || !serviceRuns(paths, ctx.layout.entry))) ||
    !checkOwner(paths.stateDir, ctx.layout)
  ) {
    if (action === "status") {
      ctx.out(JSON.stringify({ canSelfUpdate: false, pending: null, work: null }));
      return;
    }
    fail(
      ctx.layout.mode === "managed"
        ? "Start the managed host service first."
        : "This command requires the local npm background service.",
    );
  }
  const server =
    ctx.layout.mode === "managed"
      ? ctx.env.REN_SERVICE_URL ||
        field(readJsonFile(path.join(paths.stateDir, "owner.json")), "serviceUrl") ||
        fail("Start the managed host service first.")
      : paths.server;
  const url = new URL(EDGE_ROUTES.hostUpdateStatus.path, server);
  if (url.protocol !== "http:" || !isLoopbackHost(url.hostname))
    fail("Expected a loopback service URL.");
  const response = await (ctx.fetch ?? fetch)(url, {
    method: action === "status" ? "GET" : "POST",
    headers: { Origin: url.origin, "Content-Type": "application/json" },
    ...(action !== "status" && { body: JSON.stringify({ action }) }),
    redirect: "error",
    signal: AbortSignal.timeout(ctx.layout.mode === "managed" ? 15000 : 10000),
  }).catch(() => null);
  if (!response) throw new CliError("update: Could not reach the local service.");
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok || typeof asRecord(result)?.canSelfUpdate !== "boolean")
    fail(field(result, "error") || "This service does not support host updates.");
  if (action === "apply-now" && asRecord(result)?.pending === null) {
    ctx.out(`${PACKAGE_NAME} ${ctx.layout.version} is up to date`);
    return;
  }
  ctx.out(JSON.stringify(result));
}

export async function runUpdate(args: readonly string[], ctx: UpdateContext): Promise<void> {
  const paths = servicePaths(ctx.env);
  const known = checkOwner(paths.stateDir, ctx.layout);
  if (args.length === 1) {
    if (args[0] === "--status") return serviceUpdate(ctx, "status");
    if (args[0] === "--when-idle") return serviceUpdate(ctx, "when-idle");
    if (args[0] === "--cancel") return serviceUpdate(ctx, "cancel");
  }
  const options = parseUpdateArgs(args);
  if (ctx.layout.mode === "managed") {
    if (!known || options.finish !== null) fail("Expected an installed managed host.");
    if (options.check) {
      const { version } = await hostRelease(undefined, ctx.fetch);
      ctx.out(
        version === ctx.layout.version
          ? `ren host ${version} is up to date`
          : `ren host ${version} is available (installed: ${ctx.layout.version})`,
      );
      return;
    }
    return serviceUpdate(ctx, "apply-now");
  }
  if (
    args.length === 0 &&
    known &&
    ctx.layout.mode === "package" &&
    serviceRuns(paths, ctx.layout.entry)
  )
    return serviceUpdate(ctx, "apply-now");
  if (
    options.force &&
    !options.check &&
    existsSync(path.join(paths.stateDir, "pending-update.json"))
  )
    fail("Cancel the pending update before forcing a reinstall.");
  if (ctx.layout.mode === "checkout") {
    if (options.finish !== null) throw new CliError("usage: ren update [--check] [--force]", 2);
    return updateCheckout(ctx, options);
  }
  if (options.finish !== null) {
    await guardInstallation(ctx);
    return finishPackage(ctx, options.finish);
  }
  return updatePackage(ctx, options);
}
