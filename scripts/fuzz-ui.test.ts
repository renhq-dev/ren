import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildBombadilArgs,
  parseFuzzArgs,
  resolveBombadilBinary,
  resolveChromeBinary,
} from "./fuzz-ui.ts";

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
});
