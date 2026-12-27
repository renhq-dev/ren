import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { EDGE_ROUTES } from "../src/lib/platform/edgeContract.ts";
import { readRecord } from "../src/lib/records.ts";
import {
  bin,
  canonicalPath,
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
  xmlEscape,
  type Env,
  type Io,
  type Layout,
} from "./layout.ts";
import {
  installHint,
  kickstartService,
  restartDaemonKeepingTerminals,
  servicePaths,
  waitFor,
} from "./service.ts";

interface UpdateContext extends Io {
  layout: Layout;
  env: Env;
  uid: number;
  execPath: string;
  fetch?: typeof fetch;
}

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

function serviceRuns(plist: string, entry: string): boolean {
  try {
    return readFileSync(plist, "utf8").includes(`<string>${xmlEscape(entry)}</string>`);
  } catch {
    return false;
  }
}

async function updatePackage(ctx: UpdateContext, options: UpdateOptions): Promise<void> {
  const { layout, env, out } = ctx;
  const npm = bin(env, "NPM_BIN", "npm");
  const globalRoot = await run([npm, "root", "-g"], { env });
  if (globalRoot.code !== 0) fail(`npm root -g failed: ${globalRoot.stderr.trim()}`);
  const prefixRoot = globalRoot.stdout.trim();
  if (canonicalPath(layout.root) !== canonicalPath(path.join(prefixRoot, PACKAGE_NAME))) {
    fail(
      `${layout.root} isn't npm's global ${PACKAGE_NAME} (${path.join(prefixRoot, PACKAGE_NAME)}); update it with the package manager that installed it`,
    );
  }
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
  const finished = await run([ctx.execPath, layout.entry, "update", "--finish", current], {
    env,
    inherit: true,
  });
  if (finished.code !== 0) throw new CliError("", finished.code);
}

async function finishPackage(ctx: UpdateContext, from: string): Promise<void> {
  const { layout, env, out } = ctx;
  const paths = servicePaths(env);
  out(`update: ${PACKAGE_NAME} ${from} → ${layout.version}`);
  const childEnv: Env = { ...env, REN_STATE_DIR: paths.stateDir };
  if (serviceRuns(paths.plist, layout.entry)) {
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
        return readRecord(parsed)?.bundleId === bundleId;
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
  const ownsService = serviceRuns(paths.plist, layout.entry);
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

export async function runUpdate(args: readonly string[], ctx: UpdateContext): Promise<void> {
  const options = parseUpdateArgs(args);
  if (ctx.layout.mode === "checkout") {
    if (options.finish !== null) throw new CliError("usage: ren update [--check] [--force]", 2);
    return updateCheckout(ctx, options);
  }
  if (options.finish !== null) return finishPackage(ctx, options.finish);
  return updatePackage(ctx, options);
}
