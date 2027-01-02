import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { installFocusRingGuard } from "./focus-rings.mjs";
import { QA_SCENARIOS } from "./qa-scenarios/index.ts";
import {
  formatStabilityCulprits,
  installStabilityObserverInitScript,
} from "./stability-telemetry.mjs";
import {
  applyTargetLang,
  checkColdBootI18nChunks,
  classifyI18nChunkUrl,
  collectCspErrors,
  consoleErrorKind,
  evaluateClsBudget,
  formatCspViolationError,
  installQaTelemetryInitScript,
  isGalleryUrl,
  parseArgs,
  resolvePresetTargetUrl,
  roundCls,
  shouldIgnoreConsoleError,
  shouldIgnoreRequestFailure,
} from "./qa-webkit.mjs";

describe("qa-webkit parseArgs", () => {
  it("lists every scenario and its source without a QA target", async () => {
    const output = execFileSync(
      process.execPath,
      ["scripts/qa-webkit.mjs", "--", "--list-scenarios"],
      {
        encoding: "utf8",
      },
    );
    const rows: { file: string }[] = JSON.parse(output);
    expect(rows).toEqual(
      QA_SCENARIOS.map(({ name, preset, description }) => ({
        name,
        preset,
        description,
        file: expect.stringMatching(/^scripts\/qa-scenarios\/\w+\.ts$/),
      })),
    );
    for (const [index, { file }] of rows.entries()) {
      const source = await import(path.resolve(file));
      expect(Object.values(source)).toContain(QA_SCENARIOS[index]);
    }
  });

  it("rejects a scenario run combined with --list-scenarios", () => {
    expect(() => parseArgs(["--list-scenarios", "--scenario", "swarm-board"])).toThrow(
      /use --list-scenarios on its own/,
    );
  });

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
    expect(parseArgs(["--preset", "stress", "--built", "--lang", "zh-Hans"])).toMatchObject({
      preset: "stress",
      built: true,
      lang: "zh-Hans",
    });
    expect(parseArgs(["--preset", "default", "--lang", "en-XA"])).toMatchObject({
      preset: "default",
      built: false,
      lang: "en-XA",
    });
    expect(() => parseArgs(["--preset", "default", "--built", "--lang", "en-XA"])).toThrow(
      /can't use --built/,
    );
    expect(() => parseArgs(["--preset", "default", "--lang", "xx"])).toThrow(/unknown --lang/);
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

  it("parses valid --max-cls values and rejects empty, negative, or non-finite values", () => {
    expect(parseArgs(["--url", "http://127.0.0.1:5181", "--max-cls", "0"])).toMatchObject({
      maxCls: 0,
    });
    expect(parseArgs(["--url", "http://127.0.0.1:5181", "--max-cls", "0.1"])).toMatchObject({
      maxCls: 0.1,
    });
    expect(parseArgs(["--preset", "default", "--max-cls", " 0.025 "])).toMatchObject({
      preset: "default",
      maxCls: 0.025,
    });
    expect(Object.hasOwn(parseArgs(["--url", "http://127.0.0.1:5181"]), "maxCls")).toBe(false);

    for (const bad of ["", "   ", "-0.01", "-1", "abc", "NaN", "Infinity", "-Infinity"]) {
      expect(() => parseArgs(["--url", "http://127.0.0.1:5181", `--max-cls=${bad}`]), bad).toThrow(
        /non-negative finite number/,
      );
    }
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
    expect(
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, {
        thread: "primary",
        path: "",
        lang: "ja",
      }),
    ).toBe("http://127.0.0.1:5199/?thread=00010000-0000-4000-8000-000000000001&lang=ja");
    expect(
      resolvePresetTargetUrl("http://127.0.0.1:5199", manifest, {
        entry: "ios-setup",
        lang: "de",
      }),
    ).toBe("http://127.0.0.1:5199/?ren-shell=ios&setup=&lang=de");
    expect(applyTargetLang("http://127.0.0.1:5199/?design", "en-XA")).toBe(
      "http://127.0.0.1:5199/?design=&lang=en-XA",
    );
    expect(applyTargetLang("", "ja")).toBe("");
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

describe("qa-webkit consoleErrorKind", () => {
  it.each(["warning", "error"])("fails known Solid diagnostics at %s level", (type) => {
    expect(consoleErrorKind(type, "[STRICT_READ_UNTRACKED] read\n  in <App>", "", "ready")).toBe(
      "solid-diagnostic",
    );
    expect(consoleErrorKind(type, "[EFFECT_RELAY_TEAR] write", "app.js", "daemon-down")).toBe(
      "solid-diagnostic",
    );
  });

  it("preserves unrelated warnings, logs and ordinary console errors", () => {
    expect(consoleErrorKind("warning", "[OTHER] warning", "", "ready")).toBeNull();
    expect(consoleErrorKind("warning", "See [STRICT_READ_UNTRACKED]", "", "ready")).toBeNull();
    expect(consoleErrorKind("log", "[STRICT_READ_UNTRACKED] read", "", "ready")).toBeNull();
    expect(consoleErrorKind("error", "[OTHER] error", "", "ready")).toBe("console");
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

describe("qa-webkit cold-boot i18n chunk checks", () => {
  const origin = "http://127.0.0.1:5199";

  it("classifies built and dev locale catalogs and whats-new chunks without colliding with highlight grammars", () => {
    expect(classifyI18nChunkUrl(`${origin}/assets/ja-C4WCzT2o.js`, origin)).toEqual({
      kind: "catalog",
      locale: "ja",
    });
    expect(classifyI18nChunkUrl(`${origin}/assets/en-XA-_IaWYniH.js`, origin)).toEqual({
      kind: "catalog",
      locale: "en-XA",
    });
    expect(
      classifyI18nChunkUrl(`${origin}/assets/_i18n-catalog-en-XA-BeT0A49y.js`, origin),
    ).toEqual({
      kind: "catalog",
      locale: "en-XA",
    });
    expect(
      classifyI18nChunkUrl(`${origin}/assets/_i18n-catalog-en-settings-Ab12Cd34.js`, origin),
    ).toEqual({
      kind: "namespace",
      locale: "en",
      namespace: "settings",
    });
    expect(
      classifyI18nChunkUrl(`${origin}/assets/_i18n-catalog-ja-whatsNew-Ab12Cd34.js`, origin),
    ).toEqual({
      kind: "namespace",
      locale: "ja",
      namespace: "whatsNew",
    });
    expect(
      classifyI18nChunkUrl(`${origin}/@id/__x00__i18n-catalog-en-XA-switcher.js`, origin),
    ).toEqual({
      kind: "namespace",
      locale: "en-XA",
      namespace: "switcher",
    });
    expect(classifyI18nChunkUrl(`${origin}/@id/__x00__virtual:ren-i18n/pt-BR/git`, origin)).toEqual(
      {
        kind: "namespace",
        locale: "pt-BR",
        namespace: "git",
      },
    );
    expect(classifyI18nChunkUrl(`${origin}/assets/zh-Hans-CJQO20hK.js`, origin)).toEqual({
      kind: "catalog",
      locale: "zh-Hans",
    });
    expect(classifyI18nChunkUrl(`${origin}/assets/pt-BR-BpJS5QaM.js`, origin)).toEqual({
      kind: "catalog",
      locale: "pt-BR",
    });
    expect(classifyI18nChunkUrl(`${origin}/assets/_whats-new-ja-CSqxZexM.js`, origin)).toEqual({
      kind: "whats-new",
      locale: "ja",
    });
    expect(classifyI18nChunkUrl(`${origin}/@id/__x00__i18n-catalog-de.js`, origin)).toEqual({
      kind: "catalog",
      locale: "de",
    });
    expect(classifyI18nChunkUrl(`${origin}/@id/__x00__i18n-catalog-en-XA.js`, origin)).toEqual({
      kind: "catalog",
      locale: "en-XA",
    });
    expect(classifyI18nChunkUrl(`${origin}/@id/__x00__virtual:ren-i18n/en-XA`, origin)).toEqual({
      kind: "catalog",
      locale: "en-XA",
    });
    expect(classifyI18nChunkUrl(`${origin}/@id/__x00__whats-new-ja.js`, origin)).toEqual({
      kind: "whats-new",
      locale: "ja",
    });
    expect(classifyI18nChunkUrl(`${origin}/@id/__x00__whats-new-en-XA.js`, origin)).toEqual({
      kind: "whats-new",
      locale: "en-XA",
    });
    expect(classifyI18nChunkUrl(`${origin}/@id/__x00__virtual:ren-whats-new/es`, origin)).toEqual({
      kind: "whats-new",
      locale: "es",
    });
    expect(classifyI18nChunkUrl(`${origin}/assets/java-DjwoY9lJ.js`, origin)).toBeNull();
    expect(classifyI18nChunkUrl(`${origin}/assets/javascript-CTHhV-aZ.js`, origin)).toBeNull();
    expect(classifyI18nChunkUrl("https://other.example/assets/ja-C4WCzT2o.js", origin)).toBeNull();
  });

  it("passes when only the expected locale chunk loads and fails on extra locales or eager whats-new", () => {
    expect(
      checkColdBootI18nChunks(
        [`${origin}/assets/index-abc12345.js`, `${origin}/assets/ja-C4WCzT2o.js`],
        origin,
        "ja",
      ),
    ).toEqual({
      catalogLocales: ["ja"],
      whatsNewLocales: [],
      errors: [],
    });

    expect(checkColdBootI18nChunks([], origin, "en").errors).toEqual([]);
    expect(checkColdBootI18nChunks([], origin, "ja").errors).toHaveLength(1);
    expect(
      checkColdBootI18nChunks(
        [origin + "/@id/__x00__i18n-catalog-en.js", origin + "/@id/__x00__i18n-catalog-ja.js"],
        origin,
        "ja",
      ).errors,
    ).toEqual([]);

    const bad = checkColdBootI18nChunks(
      [
        `${origin}/assets/en-Bk-OoPmH.js`,
        `${origin}/assets/ja-C4WCzT2o.js`,
        `${origin}/assets/_whats-new-ja-CSqxZexM.js`,
      ],
      origin,
      "ja",
    );
    expect(bad.catalogLocales).toEqual(["en", "ja"]);
    expect(bad.whatsNewLocales).toEqual(["ja"]);
    expect(bad.errors).toHaveLength(2);

    const devBad = checkColdBootI18nChunks(
      [`${origin}/@id/__x00__i18n-catalog-en-XA.js`, `${origin}/@id/__x00__whats-new-en-XA.js`],
      origin,
      "en-XA",
    );
    expect(devBad.whatsNewLocales).toEqual(["en-XA"]);
    expect(devBad.errors).toEqual(["unexpected whats-new chunks loaded at cold boot: en-XA"]);

    const wrong = checkColdBootI18nChunks([`${origin}/assets/en-Bk-OoPmH.js`], origin, "de");
    expect(wrong.errors).toEqual(['expected locale catalog chunk "de" at cold boot, loaded "en"']);

    const lazyLeak = checkColdBootI18nChunks(
      [
        `${origin}/assets/_i18n-catalog-ja-C4WCzT2o.js`,
        `${origin}/assets/_i18n-catalog-en-settings-Ab12Cd34.js`,
        `${origin}/assets/_i18n-catalog-ja-settings-Ef56Gh78.js`,
      ],
      origin,
      "ja",
    );
    expect(lazyLeak.errors).toEqual([
      "unexpected lazy i18n namespace chunks loaded at cold boot: en/settings, ja/settings",
    ]);

    expect(isGalleryUrl(`${origin}/?design`)).toBe(true);
    expect(isGalleryUrl(`${origin}/?design&lang=ja`)).toBe(true);
    expect(isGalleryUrl(`${origin}/?lang=ja`)).toBe(false);
    expect(isGalleryUrl("")).toBe(false);

    const galleryEnDev = [
      `${origin}/@id/__x00__i18n-catalog-en.js`,
      `${origin}/@id/__x00__i18n-catalog-en-settings.js`,
      `${origin}/@id/__x00__i18n-catalog-en-switcher.js`,
      `${origin}/@id/__x00__i18n-catalog-en-terminals.js`,
      `${origin}/@id/__x00__i18n-catalog-en-git.js`,
      `${origin}/@id/__x00__i18n-catalog-en-whatsNew.js`,
    ];
    expect(checkColdBootI18nChunks(galleryEnDev, origin, undefined, { gallery: true })).toEqual({
      catalogLocales: [],
      whatsNewLocales: [],
      errors: [],
    });
    expect(checkColdBootI18nChunks(galleryEnDev, origin, undefined).errors).toEqual([
      "unexpected lazy i18n namespace chunks loaded at cold boot: en/settings, en/switcher, en/terminals, en/git, en/whatsNew",
    ]);

    const galleryJaBuilt = [
      `${origin}/assets/_i18n-catalog-ja-C4WCzT2o.js`,
      `${origin}/assets/_i18n-catalog-en-settings-Ab12Cd34.js`,
      `${origin}/assets/_i18n-catalog-ja-settings-Ef56Gh78.js`,
      `${origin}/assets/_i18n-catalog-en-whatsNew-Ab12Cd34.js`,
      `${origin}/assets/_i18n-catalog-ja-whatsNew-Ef56Gh78.js`,
    ];
    expect(checkColdBootI18nChunks(galleryJaBuilt, origin, "ja", { gallery: true }).errors).toEqual(
      [],
    );

    const galleryThirdLocaleAndWhatsNew = checkColdBootI18nChunks(
      [
        ...galleryJaBuilt,
        `${origin}/assets/_i18n-catalog-de-settings-Ab12Cd34.js`,
        `${origin}/assets/_whats-new-ja-CSqxZexM.js`,
      ],
      origin,
      "ja",
      { gallery: true },
    );
    expect(galleryThirdLocaleAndWhatsNew.errors).toEqual([
      "unexpected whats-new chunks loaded at cold boot: ja",
      "unexpected lazy i18n namespace chunks loaded at cold boot: de/settings",
    ]);
  });
});

describe("qa-webkit CSP violation formatting and aggregation", () => {
  it("formats directive, blocked URI, and source file into kind: csp errors", () => {
    expect(
      formatCspViolationError("desktop", {
        violatedDirective: "script-src",
        blockedURI: "https://evil.example/x.js",
        sourceFile: "http://127.0.0.1:5181/assets/index.js",
      }),
    ).toEqual({
      viewport: "desktop",
      kind: "csp",
      violatedDirective: "script-src",
      blockedURI: "https://evil.example/x.js",
      sourceFile: "http://127.0.0.1:5181/assets/index.js",
      message:
        'CSP violation (script-src) blocked "https://evil.example/x.js" from http://127.0.0.1:5181/assets/index.js',
    });

    expect(
      formatCspViolationError("phone", {
        effectiveDirective: "style-src",
        blockedURI: "inline",
        sourceFile: "",
      }),
    ).toEqual({
      viewport: "phone",
      kind: "csp",
      violatedDirective: "style-src",
      blockedURI: "inline",
      sourceFile: "",
      message: 'CSP violation (style-src) blocked "inline"',
    });

    expect(formatCspViolationError("ipad", {})).toEqual({
      viewport: "ipad",
      kind: "csp",
      violatedDirective: "unknown",
      blockedURI: "",
      sourceFile: "",
      message: "CSP violation (unknown)",
    });
  });

  it("aggregates multiple CSP violations and returns empty list when none occurred", () => {
    expect(collectCspErrors("desktop", [])).toEqual([]);
    expect(collectCspErrors("desktop", null)).toEqual([]);
    const errors = collectCspErrors("desktop", [
      { violatedDirective: "img-src", blockedURI: "https://cdn.example/a.png", sourceFile: "" },
      {
        violatedDirective: "connect-src",
        blockedURI: "wss://other.example/ws",
        sourceFile: "http://127.0.0.1:5181/app.js",
      },
    ]);
    expect(errors).toHaveLength(2);
    expect(errors.map((entry) => entry.kind)).toEqual(["csp", "csp"]);
    expect(errors.map((entry) => entry.violatedDirective)).toEqual(["img-src", "connect-src"]);
  });
});

describe("qa-webkit CLS rounding and budget evaluation", () => {
  it("rounds finite positive CLS values to 4 decimals and clamps invalid or non-positive values to 0", () => {
    expect(roundCls(0)).toBe(0);
    expect(roundCls(-0)).toBe(0);
    expect(roundCls(-0.25)).toBe(0);
    expect(roundCls(Number.NaN)).toBe(0);
    expect(roundCls(Number.POSITIVE_INFINITY)).toBe(0);
    expect(roundCls(0.01234)).toBe(0.0123);
    expect(roundCls(0.01236)).toBe(0.0124);
    expect(roundCls(0.1 + 0.2)).toBe(0.3);
  });

  it("emits rounded cls with no error when budget is omitted or satisfied, and fails when exceeded", () => {
    expect(evaluateClsBudget("desktop", 0.14567, undefined)).toEqual({
      cls: 0.1457,
      error: null,
    });
    expect(evaluateClsBudget("desktop", 0.05, 0.05)).toEqual({
      cls: 0.05,
      error: null,
    });
    expect(evaluateClsBudget("phone", 0, 0)).toEqual({
      cls: 0,
      error: null,
    });
    expect(evaluateClsBudget("phone", 0.0501, 0.05)).toEqual({
      cls: 0.0501,
      error: {
        viewport: "phone",
        kind: "cls",
        cls: 0.0501,
        maxCls: 0.05,
        message: "CLS 0.0501 exceeded --max-cls budget 0.05",
      },
    });
    expect(evaluateClsBudget("desktop", 0.0004, 0)).toEqual({
      cls: 0.0004,
      error: {
        viewport: "desktop",
        kind: "cls",
        cls: 0.0004,
        maxCls: 0,
        message: "CLS 0.0004 exceeded --max-cls budget 0",
      },
    });
    expect(evaluateClsBudget("desktop", 0.00004, 0)).toEqual({
      cls: 0,
      error: {
        viewport: "desktop",
        kind: "cls",
        cls: 0,
        maxCls: 0,
        message: "CLS 0.00004 exceeded --max-cls budget 0",
      },
    });
    expect(evaluateClsBudget("desktop", 0.123456, 0.123456)).toEqual({
      cls: 0.1235,
      error: null,
    });
    expect(evaluateClsBudget("desktop", 0.05004, 0.05)).toEqual({
      cls: 0.05,
      error: {
        viewport: "desktop",
        kind: "cls",
        cls: 0.05,
        maxCls: 0.05,
        message: "CLS 0.05004 exceeded --max-cls budget 0.05",
      },
    });
    expect(evaluateClsBudget("desktop", 0, undefined, { clsSupported: false })).toEqual({
      cls: 0,
      error: null,
    });
    expect(evaluateClsBudget("desktop", 0, 0.05, { clsSupported: false })).toEqual({
      cls: 0,
      error: {
        viewport: "desktop",
        kind: "cls-unsupported",
        cls: 0,
        maxCls: 0.05,
        message: "--max-cls budget 0.05 requires native or synthetic layout-shift measurements",
      },
    });
    expect(evaluateClsBudget("desktop", 0, 0, { clsSupported: false, syntheticCls: 0 })).toEqual({
      cls: 0,
      error: null,
    });
    expect(
      evaluateClsBudget("desktop", 0, 0, {
        clsSupported: false,
        syntheticCls: 0.0042,
        bootShifts: [
          {
            t: 38,
            kind: "mount",
            desc: 'button[data-picker-trigger="reasoning"]',
            delta: "578,515 66x36",
          },
          {
            t: 38,
            kind: "shift",
            desc: 'button[data-picker-trigger="model"]',
            delta: "dx=0 dy=0 dw=23.2 dh=0",
          },
        ],
      }),
    ).toEqual({
      cls: 0.0042,
      error: {
        viewport: "desktop",
        kind: "cls",
        cls: 0.0042,
        maxCls: 0,
        message:
          'CLS 0.0042 exceeded --max-cls budget 0 (mount button[data-picker-trigger="reasoning"] (578,515 66x36) @38ms; shift button[data-picker-trigger="model"] (dx=0 dy=0 dw=23.2 dh=0) @38ms)',
      },
    });
    expect(
      formatStabilityCulprits([
        { t: 10, kind: "shift", desc: "form", delta: "dy=12" },
        { t: 20, kind: "shift", desc: "form", delta: "dy=12" },
      ]),
    ).toBe("shift form (dy=12) @10ms");
    expect(() => installStabilityObserverInitScript()).not.toThrow();
  });
});

describe("shared browser focus ring guard", () => {
  it.for(["border", "inset"])(
    "reports a focus %s plus a reset outline once",
    (stroke, { onTestFinished }) => {
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const report = vi.fn();
      const listeners = new Map<string, () => void>();
      const ring = "rgb(99, 150, 214)";
      const base = { visibility: "visible", boxShadow: "none", getPropertyValue: () => ring };
      const frame = {
        localName: "div",
        classList: ["field"],
        matches: (selector: string) =>
          selector === ".field:focus-within" || selector === ".field[data-active]",
      };
      const input = {
        localName: "input",
        classList: [],
        parentElement: frame,
        matches: (selector: string) => selector === ":focus-visible",
      };
      const inner = { ...base, outlineWidth: "2px", outlineStyle: "none", outlineColor: ring };
      const outer = {
        ...base,
        borderTopColor: ring,
        borderTopWidth: "1px",
        boxShadow: ring + " 0px 0px 0px 1px inset",
      };
      const rule = {
        selectorText: ".field:focus-within",
        style: ["border-top-color", "box-shadow"],
      };
      vi.stubGlobal("document", {
        activeElement: input,
        styleSheets: [{ cssRules: [{ cssRules: [rule] }] }],
        createElement: () => ({ style: {} }),
        addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      });
      vi.stubGlobal("getComputedStyle", (el: unknown, pseudo: string) =>
        pseudo ? { content: "none" } : el === input ? inner : outer,
      );
      vi.stubGlobal("__renReportDoubleRing", report);
      installFocusRingGuard();
      const focus = listeners.get("focusin")!;
      focus();
      expect(report).not.toHaveBeenCalled();
      inner.outlineStyle = "solid";
      rule.selectorText = ".field[data-active]";
      focus();
      expect(report).not.toHaveBeenCalled();
      rule.selectorText = ".field:focus-within";
      if (stroke === "inset") outer.borderTopWidth = "0px";
      else outer.boxShadow = "none";
      focus();
      focus();
      expect(report).toHaveBeenCalledExactlyOnceWith({
        target: "input",
        summary: "Multiple focus rings on input and div.field",
      });
    },
  );
});

describe("qa-webkit telemetry init script", () => {
  it("captures CSP events and non-input layout shifts including buffered flush", () => {
    const hadDocument = Object.hasOwn(globalThis, "document");
    const prevDocument = Reflect.get(globalThis, "document");
    const hadObserver = Object.hasOwn(globalThis, "PerformanceObserver");
    const prevObserver = Reflect.get(globalThis, "PerformanceObserver");
    const hadTelemetry = Object.hasOwn(globalThis, "__renQaTelemetry");
    const prevTelemetry = Reflect.get(globalThis, "__renQaTelemetry");
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const observerState: {
      callback: ((list: { getEntries: () => unknown[] }) => void) | null;
      observeArg: unknown;
    } = { callback: null, observeArg: null };
    let pendingRecords: unknown[] = [];

    class FakePerformanceObserver {
      static supportedEntryTypes = ["layout-shift", "paint"];
      constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
        observerState.callback = cb;
      }
      observe(options: unknown) {
        observerState.observeArg = options;
      }
      takeRecords() {
        const out = pendingRecords;
        pendingRecords = [];
        return out;
      }
    }

    try {
      Reflect.set(globalThis, "document", {
        addEventListener(type: string, fn: (event: unknown) => void) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
      });
      Reflect.set(globalThis, "PerformanceObserver", FakePerformanceObserver);

      installQaTelemetryInitScript();

      expect(observerState.observeArg).toEqual({ type: "layout-shift", buffered: true });
      const state = Reflect.get(globalThis, "__renQaTelemetry") as {
        cspViolations: Array<Record<string, string>>;
        cls: number;
        clsSupported: boolean;
        flush: () => void;
      };
      expect(state.clsSupported).toBe(true);

      for (const fn of listeners.get("securitypolicyviolation") ?? []) {
        fn({
          violatedDirective: "script-src",
          blockedURI: "inline",
          sourceFile: "http://127.0.0.1:5181/index.html",
        });
      }
      expect(state.cspViolations).toEqual([
        {
          violatedDirective: "script-src",
          blockedURI: "inline",
          sourceFile: "http://127.0.0.1:5181/index.html",
        },
      ]);

      observerState.callback?.({
        getEntries: () => [
          { value: 0.04, hadRecentInput: false },
          { value: 0.25, hadRecentInput: true },
          { value: 0.015, hadRecentInput: false },
        ],
      });
      pendingRecords = [{ value: 0.005, hadRecentInput: false }];
      state.flush();
      expect(roundCls(state.cls)).toBe(0.06);
    } finally {
      if (hadDocument) Reflect.set(globalThis, "document", prevDocument);
      else Reflect.deleteProperty(globalThis, "document");
      if (hadObserver) Reflect.set(globalThis, "PerformanceObserver", prevObserver);
      else Reflect.deleteProperty(globalThis, "PerformanceObserver");
      if (hadTelemetry) Reflect.set(globalThis, "__renQaTelemetry", prevTelemetry);
      else Reflect.deleteProperty(globalThis, "__renQaTelemetry");
    }
  });

  it("forwards CSP events to the live collector when exposed and falls back to local queue if forwarding throws", () => {
    const hadDocument = Object.hasOwn(globalThis, "document");
    const prevDocument = Reflect.get(globalThis, "document");
    const hadObserver = Object.hasOwn(globalThis, "PerformanceObserver");
    const prevObserver = Reflect.get(globalThis, "PerformanceObserver");
    const hadTelemetry = Object.hasOwn(globalThis, "__renQaTelemetry");
    const prevTelemetry = Reflect.get(globalThis, "__renQaTelemetry");
    const hadReporter = Object.hasOwn(globalThis, "__renQaReportCspViolation");
    const prevReporter = Reflect.get(globalThis, "__renQaReportCspViolation");
    const listeners: Array<(event: unknown) => void> = [];
    const forwarded: unknown[] = [];

    try {
      Reflect.set(globalThis, "document", {
        addEventListener(type: string, fn: (event: unknown) => void) {
          if (type === "securitypolicyviolation") listeners.push(fn);
        },
      });
      Reflect.deleteProperty(globalThis, "PerformanceObserver");
      Reflect.set(globalThis, "__renQaReportCspViolation", (violation: unknown) => {
        forwarded.push(violation);
      });

      installQaTelemetryInitScript();
      const state = Reflect.get(globalThis, "__renQaTelemetry") as {
        cspViolations: Array<Record<string, string>>;
      };

      listeners[0]?.({
        violatedDirective: "script-src",
        blockedURI: "inline",
        sourceFile: "http://127.0.0.1:5181/frame.html",
      });
      expect(forwarded).toEqual([
        {
          violatedDirective: "script-src",
          blockedURI: "inline",
          sourceFile: "http://127.0.0.1:5181/frame.html",
        },
      ]);
      expect(state.cspViolations).toEqual([]);

      Reflect.set(globalThis, "__renQaReportCspViolation", () => {
        throw new Error("binding closed");
      });
      listeners[0]?.({
        violatedDirective: "img-src",
        blockedURI: "https://evil.example/x.png",
        sourceFile: "",
      });
      expect(state.cspViolations).toEqual([
        {
          violatedDirective: "img-src",
          blockedURI: "https://evil.example/x.png",
          sourceFile: "",
        },
      ]);
    } finally {
      if (hadDocument) Reflect.set(globalThis, "document", prevDocument);
      else Reflect.deleteProperty(globalThis, "document");
      if (hadObserver) Reflect.set(globalThis, "PerformanceObserver", prevObserver);
      else Reflect.deleteProperty(globalThis, "PerformanceObserver");
      if (hadTelemetry) Reflect.set(globalThis, "__renQaTelemetry", prevTelemetry);
      else Reflect.deleteProperty(globalThis, "__renQaTelemetry");
      if (hadReporter) Reflect.set(globalThis, "__renQaReportCspViolation", prevReporter);
      else Reflect.deleteProperty(globalThis, "__renQaReportCspViolation");
    }
  });

  it("stays safe when layout-shift is unsupported or PerformanceObserver.observe throws", () => {
    const hadDocument = Object.hasOwn(globalThis, "document");
    const prevDocument = Reflect.get(globalThis, "document");
    const hadObserver = Object.hasOwn(globalThis, "PerformanceObserver");
    const prevObserver = Reflect.get(globalThis, "PerformanceObserver");
    const hadTelemetry = Object.hasOwn(globalThis, "__renQaTelemetry");
    const prevTelemetry = Reflect.get(globalThis, "__renQaTelemetry");

    class WebKitLikeObserver {
      static supportedEntryTypes = ["mark", "measure", "paint"];
      observe() {
        throw new TypeError("layout-shift unsupported");
      }
    }

    class ThrowingObserver {
      observe() {
        throw new TypeError("unsupported entry type");
      }
    }

    try {
      Reflect.set(globalThis, "document", { addEventListener() {} });
      Reflect.set(globalThis, "PerformanceObserver", WebKitLikeObserver);
      installQaTelemetryInitScript();
      const webkitState = Reflect.get(globalThis, "__renQaTelemetry") as {
        cls: number;
        clsSupported: boolean;
        flush: () => void;
      };
      expect(webkitState.clsSupported).toBe(false);
      expect(webkitState.cls).toBe(0);
      expect(() => webkitState.flush()).not.toThrow();

      Reflect.set(globalThis, "PerformanceObserver", ThrowingObserver);
      installQaTelemetryInitScript();
      const throwingState = Reflect.get(globalThis, "__renQaTelemetry") as {
        cls: number;
        clsSupported: boolean;
      };
      expect(throwingState.clsSupported).toBe(false);
      expect(throwingState.cls).toBe(0);
    } finally {
      if (hadDocument) Reflect.set(globalThis, "document", prevDocument);
      else Reflect.deleteProperty(globalThis, "document");
      if (hadObserver) Reflect.set(globalThis, "PerformanceObserver", prevObserver);
      else Reflect.deleteProperty(globalThis, "PerformanceObserver");
      if (hadTelemetry) Reflect.set(globalThis, "__renQaTelemetry", prevTelemetry);
      else Reflect.deleteProperty(globalThis, "__renQaTelemetry");
    }
  });
});
