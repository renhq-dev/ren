import { describe, expect, it } from "vitest";
import {
  parseArgs,
  resolvePresetTargetUrl,
  shouldIgnoreConsoleError,
  shouldIgnoreRequestFailure,
} from "./qa-webkit.mjs";

describe("qa-webkit parseArgs", () => {
  it("parses defaults with required --url and ignores a leading -- separator", () => {
    expect(parseArgs(["--", "--url", "http://127.0.0.1:5181/?design"])).toEqual({
      url: "http://127.0.0.1:5181/?design",
      thread: "",
      path: "",
      built: false,
      out: "",
      viewports: ["desktop", "phone"],
      axe: false,
      waitMs: 400,
      script: "",
      fullPage: false,
    });
  });

  it("parses all flags and deduplicates viewports", () => {
    expect(
      parseArgs([
        "--url",
        "https://example.com/",
        "--out",
        "tmp/shots",
        "--viewports",
        "desktop, ipad, phone, desktop, narrow, ipad-portrait",
        "--wait-ms",
        "0",
        "--script",
        "hook.mjs",
        "--axe",
        "--full-page",
      ]),
    ).toEqual({
      url: "https://example.com/",
      thread: "",
      path: "",
      built: false,
      out: "tmp/shots",
      viewports: ["desktop", "ipad", "phone", "narrow", "ipad-portrait"],
      axe: true,
      waitMs: 0,
      script: "hook.mjs",
      fullPage: true,
    });
  });

  it("parses preset mode flags", () => {
    expect(
      parseArgs([
        "--preset",
        "stress",
        "--thread",
        "heavy",
        "--built",
        "--viewports",
        "desktop,narrow",
        "--axe",
      ]),
    ).toEqual({
      url: "",
      preset: "stress",
      thread: "heavy",
      path: "",
      built: true,
      out: "",
      viewports: ["desktop", "narrow"],
      axe: true,
      waitMs: 400,
      script: "",
      fullPage: false,
    });
  });

  it("parses onboarding, host, and entry flags", () => {
    const args = [
      "--preset",
      "empty",
      "--state",
      "cli-off",
      "--tailscale",
      "no-https",
      "--server-mode",
      "service",
    ];
    expect(parseArgs([...args, "--entry", "ios-setup-failed"])).toMatchObject({
      preset: "empty",
      state: "cli-off",
      tailscale: "no-https",
      serverMode: "service",
      entry: "ios-setup-failed",
    });
    const url = ["--url", "http://127.0.0.1:5181"];
    for (const flag of [
      ["--state", "ready"],
      ["--tailscale", "ready"],
      ["--server-mode", "service"],
      ["--entry", "ios-setup"],
    ]) {
      expect(() => parseArgs([...url, ...flag]), flag[0]).toThrow(/require --preset/);
      expect(() => parseArgs(["--preset", "empty", flag[0], "bogus"]), flag[0]).toThrow(
        /unknown --/,
      );
    }
    expect(() => parseArgs(["--preset", "empty", "--entry", "ios-setup", "--path", "/"])).toThrow(
      /mutually exclusive/,
    );
    expect(() => parseArgs(["--preset", "empty", "--entry", "ios-setup", "--built"])).toThrow(
      /can't use --built/,
    );
  });

  it("rejects missing, conflicting, non-http, or malformed flags", () => {
    expect(() => parseArgs([])).toThrow(/--url or --preset is required/);
    expect(() => parseArgs(["--url", "http://127.0.0.1:5181", "--preset", "default"])).toThrow(
      /mutually exclusive/,
    );
    expect(() => parseArgs(["--preset", "bogus"])).toThrow(/unknown --preset/);
    expect(() => parseArgs(["--url", "http://127.0.0.1:5181", "--thread", "primary"])).toThrow(
      /require --preset/,
    );
    expect(() => parseArgs(["--url", "http://127.0.0.1:5181", "--built"])).toThrow(
      /require --preset/,
    );
    expect(() =>
      parseArgs(["--preset", "default", "--thread", "primary", "--path", "/?design"]),
    ).toThrow(/mutually exclusive/);
    expect(() => parseArgs(["--url", "file:///etc/passwd"])).toThrow(/http or https/);
    expect(() => parseArgs(["--url", "not-a-url"])).toThrow(/invalid URL/);
    expect(() => parseArgs(["--url", "http://127.0.0.1:5181", "--viewports", "watch"])).toThrow(
      /unknown --viewports/,
    );
    expect(() => parseArgs(["--url", "http://127.0.0.1:5181", "--wait-ms=-1"])).toThrow(
      /non-negative integer/,
    );
    expect(() => parseArgs(["--url", "http://127.0.0.1:5181", "--bogus"])).toThrow(
      /Unknown option/,
    );
  });

  it("parses --scenario, auto-selects its default preset, allows preset override, and supports list", () => {
    expect(parseArgs(["--scenario", "multi-host-provenance", "--built", "--axe"])).toEqual({
      url: "",
      preset: "multi-host",
      scenario: "multi-host-provenance",
      thread: "",
      path: "",
      built: true,
      out: "",
      viewports: ["desktop", "phone"],
      axe: true,
      waitMs: 400,
      script: "",
      fullPage: false,
    });

    expect(
      parseArgs(["--scenario", "sidebar-and-keyboard-flow", "--preset", "stress"]),
    ).toMatchObject({
      scenario: "sidebar-and-keyboard-flow",
      preset: "stress",
    });

    expect(parseArgs(["--scenario", "list"])).toMatchObject({
      scenario: "list",
    });
  });

  it("rejects unknown, empty, or conflicting --scenario combinations", () => {
    expect(() => parseArgs(["--scenario", "nonexistent"])).toThrow(
      /unknown --scenario "nonexistent".*multi-host-provenance/,
    );
    expect(() => parseArgs(["--scenario", "   "])).toThrow(/--scenario requires a scenario name/);
    expect(() =>
      parseArgs(["--scenario", "multi-host-provenance", "--url", "http://127.0.0.1:5181"]),
    ).toThrow(/--scenario and --url are mutually exclusive/);
    expect(() =>
      parseArgs(["--scenario", "multi-host-provenance", "--script", "hook.mjs"]),
    ).toThrow(/--scenario and --script are mutually exclusive/);
    expect(() => parseArgs(["--scenario", "list", "--url", "http://127.0.0.1:5181"])).toThrow(
      /--scenario and --url are mutually exclusive/,
    );
    expect(() => parseArgs(["--scenario", "list", "--script", "hook.mjs"])).toThrow(
      /--scenario and --script are mutually exclusive/,
    );
  });
});

describe("qa-webkit resolvePresetTargetUrl", () => {
  const manifest = {
    preset: "default",
    threads: { primary: "00010000-0000-4000-8000-000000000001" },
  };

  it("resolves bare base url, named thread alias, or custom relative path", () => {
    expect(
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, { thread: "", path: "" }),
    ).toBe("http://127.0.0.1:5199");
    expect(
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, { thread: "primary", path: "" }),
    ).toBe("http://127.0.0.1:5199/?thread=00010000-0000-4000-8000-000000000001");
    expect(
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, {
        thread: "",
        path: "/?ren-shell=macos",
      }),
    ).toBe("http://127.0.0.1:5199/?ren-shell=macos");
  });

  it("opens entry screens through the dev shell preview", () => {
    const open = (entry: string) =>
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, { entry });
    expect(open("ios-setup")).toBe("http://127.0.0.1:5199/?ren-shell=ios&setup");
    expect(open("macos-setup")).toBe("http://127.0.0.1:5199/?ren-shell=macos&setup");
  });

  it("throws when --thread alias does not exist in the preset", () => {
    expect(() =>
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, { thread: "missing", path: "" }),
    ).toThrow(/unknown --thread "missing"/);
  });

  it("rejects --path values that escape the sandbox origin", () => {
    expect(() =>
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, {
        thread: "",
        path: "//127.0.0.1:5173/",
      }),
    ).toThrow(/sandbox origin/);
    expect(() =>
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, {
        thread: "",
        path: "http://127.0.0.1:5173/",
      }),
    ).toThrow(/sandbox origin/);
  });
});

describe("qa-webkit shouldIgnoreConsoleError", () => {
  it("expects only daemon socket failures, and only while the daemon is down", () => {
    const socket =
      "WebSocket connection to 'ws://127.0.0.1:5199/ws' failed: The network connection was lost.";
    expect(shouldIgnoreConsoleError(socket, "daemon-down")).toBe(true);
    expect(shouldIgnoreConsoleError(socket, "ready")).toBe(false);
    expect(shouldIgnoreConsoleError("TypeError: undefined is not a function", "daemon-down")).toBe(
      false,
    );
  });
});

describe("qa-webkit shouldIgnoreRequestFailure", () => {
  it("ignores only cancelled requests", () => {
    expect(shouldIgnoreRequestFailure({ errorText: "cancelled" })).toBe(true);
    expect(shouldIgnoreRequestFailure({ errorText: "The network connection was lost." })).toBe(
      false,
    );
    expect(shouldIgnoreRequestFailure(null)).toBe(false);
  });
});
