import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs as parseFlags } from "node:util";
import { runQaCli } from "./qa-cli.ts";
import { cliArgs, parseChoice } from "./sandbox/args.ts";
import { resolveSandboxMaxLifetimeMs, startSandbox } from "./sandbox/runner.ts";
import {
  ONBOARDING_STATES,
  PRESET_NAMES,
  type OnboardingState,
  type PresetName,
  type RunningSandbox,
} from "./sandbox/types.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_SPEC_PATH = path.join(ROOT, "scripts/fuzz/ren.spec.ts");
const BOMBADIL_BIN = path.join(ROOT, "node_modules/.bin/bombadil");
const BOMBADIL_BINARIES_DIR = path.join(ROOT, "node_modules/@antithesishq/bombadil/binaries");

export function resolveBombadilBinary(
  options: {
    platform?: NodeJS.Platform;
    arch?: string;
    existsSync?: (target: string) => boolean;
  } = {},
): string {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const checkExists = options.existsSync ?? existsSync;
  const native = path.join(BOMBADIL_BINARIES_DIR, `bombadil-${platform}-${arch}`);
  return checkExists(native) ? native : BOMBADIL_BIN;
}

const MODES = ["fuzz", "test"] as const;
const VIEWPORT_NAMES = ["desktop", "phone", "narrow"] as const;

type FuzzMode = (typeof MODES)[number];
type ViewportName = (typeof VIEWPORT_NAMES)[number];
type ChromeVariant = "full" | "headless-shell";

const VIEWPORTS: Record<ViewportName, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
  narrow: { width: 360, height: 800 },
};

const DURATION_PATTERN = /^\d+(?:ms|s|m|h|d)$/;
export const FUZZ_SANDBOX_HEADROOM_MS = 3 * 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export function parseDurationMs(raw: string): number {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(raw.trim());
  if (!match) {
    throw new Error(`fuzz-ui: invalid duration "${raw}"`);
  }
  const amount = Number(match[1]);
  const unit = match[2];
  const multiplier =
    unit === "ms"
      ? 1
      : unit === "s"
        ? 1_000
        : unit === "m"
          ? 60_000
          : unit === "h"
            ? 3_600_000
            : 86_400_000;
  return amount * multiplier;
}

export function resolveFuzzSandboxMaxLifetimeMs(
  duration: string,
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  const rawOverride = env.REN_SANDBOX_MAX_LIFETIME_MS?.trim();
  if (rawOverride) {
    return resolveSandboxMaxLifetimeMs(undefined, env);
  }
  const total = parseDurationMs(duration) + FUZZ_SANDBOX_HEADROOM_MS;
  if (!Number.isFinite(total) || total > MAX_TIMEOUT_MS) return MAX_TIMEOUT_MS;
  return total;
}

const HEADLESS_SHELL_CANDIDATES = [
  "chrome-headless-shell-mac-arm64/chrome-headless-shell",
  "chrome-headless-shell-mac-x64/chrome-headless-shell",
  "chrome-headless-shell-linux64/chrome-headless-shell",
  "chrome-headless-shell-linux-arm64/chrome-headless-shell",
  "chrome-linux/headless_shell",
  "chrome-mac/headless_shell",
];

const SYSTEM_CHROME_PATHS: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  linux: ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
};

export interface FuzzUiOptions {
  preset: PresetName;
  built: boolean;
  state?: OnboardingState;
  mode: FuzzMode;
  duration: string;
  runLimit: string;
  width: number;
  height: number;
  outDir?: string;
  specPath: string;
  exitOnViolation: boolean;
  headed: boolean;
  noScreenshots: boolean;
}

export interface ResolvedChrome {
  executablePath: string | null;
  variant: ChromeVariant | null;
}

interface ChromeFs {
  existsSync: (target: string) => boolean;
  readdirSync: (target: string) => string[];
}

function parsePositiveInt(flag: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`fuzz-ui: ${flag} must be a positive integer, got "${raw}"`);
  }
  return value;
}

function parseDuration(flag: string, raw: string): string {
  const value = raw.trim();
  if (!DURATION_PATTERN.test(value)) {
    throw new Error(`fuzz-ui: ${flag} must be a duration like 90s or 5m, got "${raw}"`);
  }
  return value;
}

export function parseFuzzArgs(argv: readonly string[]): FuzzUiOptions {
  const { values } = parseFlags({
    args: cliArgs(argv),
    options: {
      preset: { type: "string", default: "default" },
      built: { type: "boolean", default: false },
      state: { type: "string" },
      mode: { type: "string", default: "fuzz" },
      duration: { type: "string", default: "90s" },
      "run-limit": { type: "string", default: "25s" },
      viewport: { type: "string", default: "desktop" },
      width: { type: "string" },
      height: { type: "string" },
      out: { type: "string" },
      spec: { type: "string" },
      "exit-on-violation": { type: "boolean", default: false },
      headed: { type: "boolean", default: false },
      "no-screenshots": { type: "boolean", default: false },
    },
  });
  const preset = parseChoice("--preset", values.preset, PRESET_NAMES) ?? "default";
  const state = parseChoice("--state", values.state, ONBOARDING_STATES);
  const mode = parseChoice("--mode", values.mode, MODES) ?? "fuzz";
  const viewportName = parseChoice("--viewport", values.viewport, VIEWPORT_NAMES) ?? "desktop";
  const viewport = VIEWPORTS[viewportName];
  const width = values.width ? parsePositiveInt("--width", values.width) : viewport.width;
  const height = values.height ? parsePositiveInt("--height", values.height) : viewport.height;
  const duration = parseDuration("--duration", values.duration);
  const runLimit = parseDuration("--run-limit", values["run-limit"]);
  const specPath = values.spec ? path.resolve(values.spec) : DEFAULT_SPEC_PATH;
  const outDir = values.out ? path.resolve(values.out) : undefined;

  return {
    preset,
    built: values.built,
    ...(state ? { state } : {}),
    mode,
    duration,
    runLimit,
    width,
    height,
    ...(outDir ? { outDir } : {}),
    specPath,
    exitOnViolation: values["exit-on-violation"],
    headed: values.headed,
    noScreenshots: values["no-screenshots"],
  };
}

function playwrightCacheDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  homeDir: string,
): string {
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0") {
    return env.PLAYWRIGHT_BROWSERS_PATH;
  }
  if (platform === "darwin") return path.join(homeDir, "Library", "Caches", "ms-playwright");
  return path.join(homeDir, ".cache", "ms-playwright");
}

function findPlaywrightHeadlessShell(cacheDir: string, fsApi: ChromeFs): string | null {
  if (!fsApi.existsSync(cacheDir)) return null;
  let entries: string[];
  try {
    entries = fsApi.readdirSync(cacheDir);
  } catch {
    return null;
  }
  const revisions = entries
    .filter((entry) => entry.startsWith("chromium_headless_shell-"))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const rev of revisions) {
    for (const rel of HEADLESS_SHELL_CANDIDATES) {
      const candidate = path.join(cacheDir, rev, rel);
      if (fsApi.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveChromeBinary(
  options: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    homeDir?: string;
    headed?: boolean;
    fs?: ChromeFs;
  } = {},
): ResolvedChrome {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();
  const headed = options.headed ?? false;
  const fsApi: ChromeFs = options.fs ?? {
    existsSync,
    readdirSync: (target) => readdirSync(target),
  };

  const explicit = env.CHROME?.trim() || env.CHROME_PATH?.trim();
  if (explicit) {
    const base = path.basename(explicit).toLowerCase();
    const isHeadlessShell = base.includes("headless-shell") || base.includes("headless_shell");
    if (headed && isHeadlessShell) {
      throw new Error("fuzz-ui: --headed cannot be used with a headless-shell binary");
    }
    return {
      executablePath: explicit,
      variant: isHeadlessShell ? "headless-shell" : "full",
    };
  }

  if (!headed) {
    const shell = findPlaywrightHeadlessShell(playwrightCacheDir(env, platform, homeDir), fsApi);
    if (shell) return { executablePath: shell, variant: "headless-shell" };
  }

  for (const candidate of SYSTEM_CHROME_PATHS[platform] ?? []) {
    if (fsApi.existsSync(candidate)) return { executablePath: candidate, variant: "full" };
  }

  return { executablePath: null, variant: headed ? "full" : null };
}

export function buildBombadilArgs(
  opts: FuzzUiOptions,
  url: string,
  outputPath: string,
  chrome: ResolvedChrome,
  runtime: { ci?: boolean; platform?: NodeJS.Platform } = {},
): string[] {
  const ci = runtime.ci ?? Boolean(process.env.CI);
  const platform = runtime.platform ?? process.platform;
  const args = ["browser", opts.mode];
  if (!opts.headed) args.push("--headless");
  if (chrome.variant) args.push("--chrome-variant", chrome.variant);
  if (ci && platform === "linux") args.push("--no-sandbox");
  args.push("--width", String(opts.width), "--height", String(opts.height));
  if (opts.mode === "fuzz") {
    args.push("--time-limit-fuzz", opts.duration, "--time-limit-run", opts.runLimit);
  } else {
    args.push("--time-limit", opts.duration);
  }
  args.push("--output-path", outputPath, "--output-path-overwrite");
  if (!opts.built) args.push("--instrument-javascript", "");
  if (opts.exitOnViolation) args.push("--exit-on-violation");
  if (opts.noScreenshots) args.push("--no-screenshots");
  args.push(url, opts.specPath);
  return args;
}

function signalChildTree(child: ReturnType<typeof spawn>, sig: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== "win32" && child.pid !== undefined) {
    try {
      process.kill(-child.pid, sig);
      return;
    } catch {
      try {
        child.kill(sig);
      } catch {
        return;
      }
      return;
    }
  }
  try {
    child.kill(sig);
  } catch {
    return;
  }
}

function runBombadil(
  args: readonly string[],
  executablePath: string | null,
  signal: AbortSignal,
): Promise<number> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      resolve(1);
      return;
    }
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (executablePath) env.CHROME = executablePath;
    const child = spawn(resolveBombadilBinary(), args, {
      cwd: ROOT,
      stdio: "inherit",
      detached: process.platform !== "win32",
      env,
    });
    let killTimer: NodeJS.Timeout | null = null;
    const clearTimer = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };
    const onAbort = () => {
      const sig: NodeJS.Signals = signal.reason === "SIGINT" ? "SIGINT" : "SIGTERM";
      signalChildTree(child, sig);
      if (!killTimer) {
        killTimer = setTimeout(() => signalChildTree(child, "SIGKILL"), 3000);
        killTimer.unref();
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error) => {
      clearTimer();
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.once("exit", (code, sig) => {
      clearTimer();
      signal.removeEventListener("abort", onAbort);
      resolve(code ?? (sig ? 1 : 0));
    });
  });
}

export interface FuzzUiRuntimeDeps {
  env?: NodeJS.ProcessEnv;
  startSandbox?: typeof startSandbox;
  runBombadil?: typeof runBombadil;
  resolveChromeBinary?: typeof resolveChromeBinary;
  exit?: (code: number) => void;
}

export async function runFuzzUi(
  signal: AbortSignal,
  argv: readonly string[] = process.argv.slice(2),
  deps: FuzzUiRuntimeDeps = {},
): Promise<void> {
  const opts = parseFuzzArgs(argv);
  if (!existsSync(opts.specPath)) {
    throw new Error(`fuzz-ui: spec file not found: ${opts.specPath}`);
  }
  const env = deps.env ?? process.env;
  const start = deps.startSandbox ?? startSandbox;
  const runChild = deps.runBombadil ?? runBombadil;
  const resolveChrome = deps.resolveChromeBinary ?? resolveChromeBinary;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const chrome = resolveChrome({ headed: opts.headed, env });
  let tempTraceDir: string | null = null;
  const traceDir =
    opts.outDir ?? (tempTraceDir = mkdtempSync(path.join(os.tmpdir(), "ren-fuzz-ui-")));
  mkdirSync(traceDir, { recursive: true });
  const outputPath = path.join(traceDir, "trace.bin");

  const runController = new AbortController();
  const forwardAbort = () => {
    if (!runController.signal.aborted) runController.abort(signal.reason);
  };
  if (signal.aborted) {
    forwardAbort();
  } else {
    signal.addEventListener("abort", forwardAbort, { once: true });
  }

  let sandbox: RunningSandbox | null = null;
  let activeRun: Promise<number> | null = null;
  const expiryState: {
    timedOut: boolean;
    forceExitTimer: ReturnType<typeof setTimeout> | null;
  } = {
    timedOut: false,
    forceExitTimer: null,
  };
  let exitCode = 1;
  try {
    sandbox = await start(
      {
        preset: opts.preset,
        built: opts.built,
        ...(opts.state ? { state: opts.state } : {}),
        maxLifetimeMs: resolveFuzzSandboxMaxLifetimeMs(opts.duration, env),
        exitOnMaxLifetime: false,
        onMaxLifetime: async () => {
          expiryState.timedOut = true;
          if (!expiryState.forceExitTimer) {
            expiryState.forceExitTimer = setTimeout(() => {
              exit(124);
            }, 10_000);
            expiryState.forceExitTimer.unref();
          }
          if (!runController.signal.aborted) {
            runController.abort("TIMEOUT");
          }
          if (activeRun) {
            await activeRun.catch(() => undefined);
          }
        },
      },
      runController.signal,
    );
    runController.signal.throwIfAborted();
    const args = buildBombadilArgs(opts, sandbox.manifest.url, outputPath, chrome);
    console.error(
      `[fuzz-ui] preset=${opts.preset} built=${String(opts.built)} viewport=${opts.width}x${opts.height} chrome=${chrome.variant ?? "auto"} url=${sandbox.manifest.url}`,
    );
    activeRun = runChild(args, chrome.executablePath, runController.signal);
    exitCode = await activeRun;
  } catch (error) {
    if (!expiryState.timedOut) throw error;
  } finally {
    signal.removeEventListener("abort", forwardAbort);
    await sandbox?.close();
    if (tempTraceDir) {
      if (exitCode === 0 || runController.signal.aborted) {
        rmSync(tempTraceDir, { recursive: true, force: true });
      } else {
        console.error(`[fuzz-ui] traces preserved at ${tempTraceDir}`);
      }
    }
    if (expiryState.forceExitTimer) {
      clearTimeout(expiryState.forceExitTimer);
      expiryState.forceExitTimer = null;
    }
  }
  if (expiryState.timedOut) {
    exit(124);
    return;
  }
  if (signal.aborted) return;
  if (exitCode !== 0) exit(exitCode);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runQaCli((signal) => runFuzzUi(signal));
}
