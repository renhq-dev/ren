import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildBombadilArgs,
  FUZZ_SANDBOX_HEADROOM_MS,
  parseDurationMs,
  parseFuzzArgs,
  resolveBombadilBinary,
  resolveChromeBinary,
  resolveFuzzSandboxMaxLifetimeMs,
  runFuzzUi,
} from "./fuzz-ui.ts";
import type { RunningSandbox, StartSandboxOptions } from "./sandbox/types.ts";

describe("fuzz-ui", () => {
  it("parses default options and viewport presets", () => {
    const defaults = parseFuzzArgs([]);
    expect(defaults).toMatchObject({
      preset: "default",
      built: false,
      mode: "fuzz",
      duration: "90s",
      runLimit: "25s",
      width: 1440,
      height: 900,
      exitOnViolation: false,
      headed: false,
      noScreenshots: false,
    });
    expect(defaults.specPath.endsWith(path.join("scripts", "fuzz", "ren.spec.ts"))).toBe(true);

    const phone = parseFuzzArgs([
      "--",
      "--preset",
      "empty",
      "--state",
      "ready",
      "--built",
      "--viewport",
      "phone",
      "--duration",
      "2m",
      "--run-limit",
      "20s",
      "--exit-on-violation",
    ]);
    expect(phone).toMatchObject({
      preset: "empty",
      state: "ready",
      built: true,
      width: 390,
      height: 844,
      duration: "2m",
      runLimit: "20s",
      exitOnViolation: true,
    });
  });

  it("rejects invalid durations and dimensions", () => {
    expect(() => parseFuzzArgs(["--duration", "soon"])).toThrow("must be a duration");
    expect(() => parseFuzzArgs(["--width", "0"])).toThrow("must be a positive integer");
  });

  it("prefers Playwright headless-shell when headless and system Chrome when headed", () => {
    const shellPath =
      "/home/dev/.cache/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell";
    const files = new Set(["/home/dev/.cache/ms-playwright", shellPath, "/usr/bin/google-chrome"]);
    const fsStub = {
      existsSync: (target: string) => files.has(target),
      readdirSync: () => ["chromium_headless_shell-1200", "chromium_headless_shell-1259"],
    };

    expect(
      resolveChromeBinary({
        env: {},
        platform: "linux",
        homeDir: "/home/dev",
        headed: false,
        fs: fsStub,
      }),
    ).toEqual({ executablePath: shellPath, variant: "headless-shell" });

    expect(
      resolveChromeBinary({
        env: {},
        platform: "linux",
        homeDir: "/home/dev",
        headed: true,
        fs: fsStub,
      }),
    ).toEqual({ executablePath: "/usr/bin/google-chrome", variant: "full" });
  });

  it("honors CHROME_PATH and rejects headed mode with headless-shell", () => {
    expect(
      resolveChromeBinary({
        env: { CHROME_PATH: "/custom/google-chrome" },
        platform: "linux",
        homeDir: "/home/dev",
      }),
    ).toEqual({ executablePath: "/custom/google-chrome", variant: "full" });

    expect(() =>
      resolveChromeBinary({
        env: { CHROME: "/custom/chrome-headless-shell" },
        headed: true,
      }),
    ).toThrow("--headed cannot be used with a headless-shell binary");
  });

  it("disables JS instrumentation in dev mode and enables --no-sandbox on Linux CI", () => {
    const devArgs = buildBombadilArgs(
      parseFuzzArgs(["--preset", "live", "--duration", "45s"]),
      "http://127.0.0.1:41234",
      "/tmp/trace.bin",
      { executablePath: "/bin/chrome-headless-shell", variant: "headless-shell" },
      { ci: true, platform: "linux" },
    );
    expect(devArgs).toContain("--no-sandbox");
    expect(devArgs).toContain("--headless");
    expect(devArgs).toContain("--chrome-variant");
    expect(devArgs).toContain("headless-shell");
    const idx = devArgs.indexOf("--instrument-javascript");
    expect(idx).toBeGreaterThan(-1);
    expect(devArgs[idx + 1]).toBe("");

    const builtArgs = buildBombadilArgs(
      parseFuzzArgs(["--preset", "default", "--built", "--mode", "test", "--headed"]),
      "http://127.0.0.1:41234",
      "/tmp/trace.bin",
      { executablePath: "/Applications/Google Chrome", variant: "full" },
      { ci: false, platform: "darwin" },
    );
    expect(builtArgs).not.toContain("--instrument-javascript");
    expect(builtArgs).not.toContain("--no-sandbox");
    expect(builtArgs).not.toContain("--headless");
    expect(builtArgs).toContain("--time-limit");
  });

  it("prefers the native Bombadil binary directly and falls back to .bin/bombadil", () => {
    expect(
      resolveBombadilBinary({
        platform: "linux",
        arch: "x64",
        existsSync: (target) => target.endsWith("bombadil-linux-x64"),
      }).endsWith(path.join("binaries", "bombadil-linux-x64")),
    ).toBe(true);

    expect(
      resolveBombadilBinary({
        platform: "darwin",
        arch: "arm64",
        existsSync: () => false,
      }).endsWith(path.join(".bin", "bombadil")),
    ).toBe(true);
  });

  it("derives sandbox maxLifetimeMs from --duration plus headroom and honors env overrides", () => {
    expect(parseDurationMs("500ms")).toBe(500);
    expect(parseDurationMs("90s")).toBe(90_000);
    expect(parseDurationMs("12m")).toBe(12 * 60_000);
    expect(parseDurationMs("2h")).toBe(2 * 3_600_000);
    expect(parseDurationMs("1d")).toBe(86_400_000);

    expect(resolveFuzzSandboxMaxLifetimeMs("12m", {})).toBe(12 * 60_000 + FUZZ_SANDBOX_HEADROOM_MS);
    expect(resolveFuzzSandboxMaxLifetimeMs("90s", {})).toBe(90_000 + FUZZ_SANDBOX_HEADROOM_MS);
    expect(resolveFuzzSandboxMaxLifetimeMs("12m", { REN_SANDBOX_MAX_LIFETIME_MS: "45000" })).toBe(
      45_000,
    );
    expect(
      resolveFuzzSandboxMaxLifetimeMs("12m", { REN_SANDBOX_MAX_LIFETIME_MS: "off" }),
    ).toBeNull();
    expect(resolveFuzzSandboxMaxLifetimeMs("12m", { REN_SANDBOX_MAX_LIFETIME_MS: "0" })).toBeNull();
    expect(() =>
      resolveFuzzSandboxMaxLifetimeMs("12m", { REN_SANDBOX_MAX_LIFETIME_MS: "nope" }),
    ).toThrow("REN_SANDBOX_MAX_LIFETIME_MS");
  });

  it("routes sandbox maxLifetime expiry through Bombadil abort and awaits child cleanup before exiting 124", async () => {
    let sandboxClosed = false;
    let bombadilAborted = false;
    let bombadilFinished = false;
    let exitCode: number | null = null;
    let expiryResolvedAfterChild = false;

    const fakeSandbox: RunningSandbox = {
      manifest: {
        preset: "default",
        state: null,
        tailscale: "missing",
        serverMode: "dev",
        url: "http://127.0.0.1:41234",
        daemonUrl: "ws://127.0.0.1:41235",
        stateDir: "/tmp/state",
        rootDir: "/tmp/root",
        threads: {},
        workspaces: {},
        hosts: {},
      },
      close: async () => {
        sandboxClosed = true;
      },
    };

    const captured: {
      options: StartSandboxOptions | null;
      expiryPromise: Promise<void>;
    } = {
      options: null,
      expiryPromise: Promise.resolve(),
    };
    const controller = new AbortController();
    await runFuzzUi(controller.signal, ["--duration", "12m"], {
      env: {},
      resolveChromeBinary: () => ({ executablePath: "/bin/chrome", variant: "headless-shell" }),
      startSandbox: async (opts) => {
        captured.options = opts;
        return fakeSandbox;
      },
      runBombadil: (_args, _exec, runSignal) => {
        const childDone = new Promise<number>((resolve) => {
          runSignal.addEventListener(
            "abort",
            () => {
              bombadilAborted = true;
              setTimeout(() => {
                bombadilFinished = true;
                resolve(1);
              }, 30);
            },
            { once: true },
          );
        });
        captured.expiryPromise = new Promise<void>((resolve) => {
          setTimeout(() => {
            void Promise.resolve(captured.options?.onMaxLifetime?.()).then(() => {
              expiryResolvedAfterChild = bombadilFinished;
              resolve();
            });
          }, 5);
        });
        return childDone;
      },
      exit: (code) => {
        exitCode = code;
      },
    });
    await captured.expiryPromise;

    expect(captured.options).not.toBeNull();
    expect(captured.options?.maxLifetimeMs).toBe(12 * 60_000 + FUZZ_SANDBOX_HEADROOM_MS);
    expect(captured.options?.exitOnMaxLifetime).toBe(false);
    expect(bombadilAborted).toBe(true);
    expect(bombadilFinished).toBe(true);
    expect(expiryResolvedAfterChild).toBe(true);
    expect(sandboxClosed).toBe(true);
    expect(exitCode).toBe(124);
  });
});
