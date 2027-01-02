import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { rmdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs as parseFlags } from "node:util";
import { webkit } from "playwright-core";
import { installFocusRingGuard } from "./focus-rings.mjs";
import {
  DEFAULT_STABILITY_SELECTOR,
  formatStabilityCulprits,
  installStabilityObserverInitScript,
} from "./stability-telemetry.mjs";
import {
  formatQaScenarioList,
  getQaScenario,
  QA_SCENARIO_NAMES,
  QA_SCENARIOS,
} from "./qa-scenarios/index.ts";
import { runQaCli } from "./qa-cli.ts";
import { cliArgs, parseChoice, readSandboxOptions, SANDBOX_OPTIONS } from "./sandbox/args.ts";
import { PSEUDO_LOCALE, SUPPORTED_LOCALES } from "../src/lib/i18n/locales.ts";
import { LAZY_I18N_NAMESPACES } from "../src/lib/i18n/namespaces.ts";

const require = createRequire(import.meta.url);
const solidCatalog = path.join(
  path.dirname(require.resolve("solid-js/package.json")),
  "diagnostics.json",
);
const SOLID_DIAGNOSTICS = new Set(
  JSON.parse(readFileSync(solidCatalog, "utf8")).map(({ code }) => code),
);
const FAIL_IMPACTS = new Set(["serious", "critical"]);
const WEBKIT_PLACARD_ERROR_RE =
  /^Button failed to load, iconName = (?:invalid|pip|airplay)-placard, layoutTraits = \[MacOSLayoutTraits Inline\], src = blob:/;
const RUNTIME_LOCALES = [...SUPPORTED_LOCALES, PSEUDO_LOCALE];
const CONTEXT_LOCALES = {
  en: "en-US",
  ja: "ja-JP",
  es: "es-ES",
  "zh-Hans": "zh-CN",
  "zh-Hant": "zh-TW",
  ko: "ko-KR",
  de: "de-DE",
  fr: "fr-FR",
  "pt-BR": "pt-BR",
};
const LOCALE_PATTERN = [...RUNTIME_LOCALES]
  .sort((a, b) => b.length - a.length)
  .map((locale) => locale.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const LAZY_NAMESPACE_PATTERN = [...LAZY_I18N_NAMESPACES]
  .sort((a, b) => b.length - a.length)
  .map((ns) => ns.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const BUILT_NAMESPACE_CHUNK_RE = new RegExp(
  `^/assets/(?:_?i18n-catalog-)?(${LOCALE_PATTERN})-(${LAZY_NAMESPACE_PATTERN})-[A-Za-z0-9_-]{6,12}\\.js$`,
);
const DEV_NAMESPACE_CHUNK_RE = new RegExp(
  `(?:^/@id/__x00__i18n-catalog-(${LOCALE_PATTERN})-(${LAZY_NAMESPACE_PATTERN})\\.js$|virtual:ren-i18n/(${LOCALE_PATTERN})/(${LAZY_NAMESPACE_PATTERN})(?:$|[?#]))`,
);
const BUILT_CATALOG_CHUNK_RE = new RegExp(
  `^/assets/(?:_?i18n-catalog-)?(${LOCALE_PATTERN})-[A-Za-z0-9_-]{6,12}\\.js$`,
);
const DEV_CATALOG_CHUNK_RE = new RegExp(
  `(?:^/src/lib/i18n/generated/catalogs/(${LOCALE_PATTERN})\\.ts$|^/@id/__x00__i18n-catalog-(${LOCALE_PATTERN})\\.js$|virtual:ren-i18n/(${LOCALE_PATTERN})(?:$|[?#]))`,
);
const BUILT_WHATS_NEW_CHUNK_RE = new RegExp(
  `^/assets/_?whats-new-(${LOCALE_PATTERN})-[A-Za-z0-9_-]{6,12}\\.js$`,
);
const DEV_WHATS_NEW_CHUNK_RE = new RegExp(
  `(?:^/@id/__x00__whats-new-(${LOCALE_PATTERN})\\.js$|virtual:ren-whats-new/(${LOCALE_PATTERN})(?:$|[?#]))`,
);

const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 2 },
  ipad: { width: 1024, height: 768, deviceScaleFactor: 2 },
  "ipad-portrait": { width: 820, height: 1180, deviceScaleFactor: 2 },
  phone: { width: 390, height: 844, deviceScaleFactor: 3, hasTouch: true, isMobile: true },
  narrow: { width: 360, height: 800, deviceScaleFactor: 3, hasTouch: true, isMobile: true },
};

const DAEMON_SOCKET_ERROR_RE = /^WebSocket connection to 'ws:\/\/127\.0\.0\.1:\d+\/ws' failed: /;
const UNREACHABLE_HOST_URL = "https://ren-qa-offline.tail0a1b2c.ts.net:5173";

const ENTRIES = {
  "ios-setup": { path: "/?ren-shell=ios&setup" },
  "ios-setup-failed": { path: "/?ren-shell=ios&setup", failProbe: true },
  "macos-setup": { path: "/?ren-shell=macos&setup", splashError: true },
};

export function shouldIgnoreRequestFailure(failure) {
  return failure?.errorText === "cancelled";
}

export function shouldIgnoreConsoleError(text, state) {
  return state === "daemon-down" && DAEMON_SOCKET_ERROR_RE.test(text);
}

export function consoleErrorKind(type, text, url, state) {
  if (type !== "warning" && type !== "error") return null;
  const code = /^\[([A-Z0-9_]+)\]/.exec(text)?.[1];
  if (code && SOLID_DIAGNOSTICS.has(code)) return "solid-diagnostic";
  if (type !== "error" || shouldIgnoreConsoleError(text, state)) return null;
  if (!url && WEBKIT_PLACARD_ERROR_RE.test(text)) return null;
  return "console";
}

function normalizeRawCls(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return value;
}

export function roundCls(value) {
  const normalized = normalizeRawCls(value);
  if (normalized === 0) return 0;
  return Math.round(normalized * 10_000) / 10_000;
}

export function formatCspViolationError(viewport, violation) {
  const violatedDirective =
    violation?.violatedDirective || violation?.effectiveDirective || "unknown";
  const blockedURI = violation?.blockedURI || "";
  const sourceFile = violation?.sourceFile || "";
  const parts = [`CSP violation (${violatedDirective})`];
  if (blockedURI) parts.push(`blocked "${blockedURI}"`);
  if (sourceFile) parts.push(`from ${sourceFile}`);
  return {
    viewport,
    kind: "csp",
    violatedDirective,
    blockedURI,
    sourceFile,
    message: parts.join(" "),
  };
}

export function collectCspErrors(viewport, violations) {
  if (!Array.isArray(violations) || violations.length === 0) return [];
  return violations.map((violation) => formatCspViolationError(viewport, violation));
}

export function evaluateClsBudget(viewport, rawCls, maxCls, stability) {
  const nativeActual = normalizeRawCls(rawCls);
  const syntheticActual = normalizeRawCls(stability?.syntheticCls);
  const actual = Math.max(nativeActual, syntheticActual);
  const cls = roundCls(actual);
  if (
    maxCls !== undefined &&
    stability?.clsSupported === false &&
    !Number.isFinite(stability.syntheticCls)
  ) {
    return {
      cls,
      error: {
        viewport,
        kind: "cls-unsupported",
        cls,
        maxCls,
        message: `--max-cls budget ${maxCls} requires native or synthetic layout-shift measurements`,
      },
    };
  }
  if (maxCls === undefined || actual <= maxCls) {
    return { cls, error: null };
  }
  const reported = cls > maxCls ? cls : actual;
  const culprits = formatStabilityCulprits(stability?.bootShifts);
  const detail = culprits ? ` (${culprits})` : "";
  return {
    cls,
    error: {
      viewport,
      kind: "cls",
      cls,
      maxCls,
      message: `CLS ${reported} exceeded --max-cls budget ${maxCls}${detail}`,
    },
  };
}

export function installQaTelemetryInitScript() {
  let splashExitAt = 0;
  const isSplashCovering = () => {
    if (typeof document === "undefined" || typeof document.getElementById !== "function") {
      return false;
    }
    const splash = document.getElementById("ren-boot-splash");
    if (!splash) return false;
    if (splash.hasAttribute("data-exit")) {
      if (splashExitAt === 0 && typeof performance !== "undefined") {
        splashExitAt = performance.now();
      }
      return false;
    }
    return true;
  };
  const recordShifts = (entries) => {
    const covering = isSplashCovering();
    for (const entry of entries) {
      if (
        entry &&
        !entry.hadRecentInput &&
        typeof entry.value === "number" &&
        Number.isFinite(entry.value) &&
        entry.value > 0
      ) {
        if (covering) continue;
        if (
          splashExitAt > 0 &&
          typeof entry.startTime === "number" &&
          entry.startTime < splashExitAt
        ) {
          continue;
        }
        state.cls += entry.value;
      }
    }
  };
  let observer = null;
  const state = {
    cspViolations: [],
    cls: 0,
    clsSupported: false,
    flush() {
      if (observer && typeof observer.takeRecords === "function") {
        try {
          recordShifts(observer.takeRecords());
        } catch {
          observer = null;
        }
      }
    },
  };
  globalThis.__renQaTelemetry = state;
  if (typeof MutationObserver === "function" && typeof document !== "undefined") {
    try {
      const watchSplash = () => {
        if (typeof document.getElementById !== "function") return;
        const splash = document.getElementById("ren-boot-splash");
        if (!splash) return;
        const mo = new MutationObserver(() => {
          if (!document.getElementById("ren-boot-splash") || splash.hasAttribute("data-exit")) {
            if (splashExitAt === 0 && typeof performance !== "undefined") {
              splashExitAt = performance.now();
            }
            mo.disconnect();
          }
        });
        mo.observe(splash, { attributes: true, attributeFilter: ["data-exit"] });
      };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", watchSplash, { once: true });
      } else {
        watchSplash();
      }
    } catch {
      void 0;
    }
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener(
      "securitypolicyviolation",
      (event) => {
        const violation = {
          violatedDirective: event?.violatedDirective || event?.effectiveDirective || "unknown",
          blockedURI: event?.blockedURI || "",
          sourceFile: event?.sourceFile || "",
        };
        let reported = false;
        if (typeof globalThis.__renQaReportCspViolation === "function") {
          try {
            globalThis.__renQaReportCspViolation(violation);
            reported = true;
          } catch {
            reported = false;
          }
        }
        if (!reported) {
          state.cspViolations.push(violation);
        }
      },
      true,
    );
  }
  if (typeof PerformanceObserver === "function") {
    try {
      const supported = Array.isArray(PerformanceObserver.supportedEntryTypes)
        ? PerformanceObserver.supportedEntryTypes.includes("layout-shift")
        : true;
      if (supported) {
        observer = new PerformanceObserver((list) => {
          recordShifts(list.getEntries());
        });
        observer.observe({ type: "layout-shift", buffered: true });
        state.clsSupported = true;
      }
    } catch {
      observer = null;
      state.clsSupported = false;
    }
  }
}

export function classifyI18nChunkUrl(rawUrl, origin) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.origin !== origin) return null;
  const pathname = parsed.pathname;
  const builtWhatsNew = BUILT_WHATS_NEW_CHUNK_RE.exec(pathname);
  if (builtWhatsNew?.[1]) return { kind: "whats-new", locale: builtWhatsNew[1] };
  const devWhatsNew = DEV_WHATS_NEW_CHUNK_RE.exec(pathname);
  const devWhatsNewLocale = devWhatsNew?.[1] ?? devWhatsNew?.[2];
  if (devWhatsNewLocale) return { kind: "whats-new", locale: devWhatsNewLocale };
  const builtNamespace = BUILT_NAMESPACE_CHUNK_RE.exec(pathname);
  if (builtNamespace?.[1] && builtNamespace[2]) {
    return { kind: "namespace", locale: builtNamespace[1], namespace: builtNamespace[2] };
  }
  const devNamespace = DEV_NAMESPACE_CHUNK_RE.exec(pathname);
  const devNamespaceLocale = devNamespace?.[1] ?? devNamespace?.[3];
  const devNamespaceName = devNamespace?.[2] ?? devNamespace?.[4];
  if (devNamespaceLocale && devNamespaceName) {
    return { kind: "namespace", locale: devNamespaceLocale, namespace: devNamespaceName };
  }
  const builtCatalog = BUILT_CATALOG_CHUNK_RE.exec(pathname);
  if (builtCatalog?.[1]) return { kind: "catalog", locale: builtCatalog[1] };
  const devCatalog = DEV_CATALOG_CHUNK_RE.exec(pathname);
  const devCatalogLocale = devCatalog?.[1] ?? devCatalog?.[2] ?? devCatalog?.[3];
  if (devCatalogLocale) return { kind: "catalog", locale: devCatalogLocale };
  return null;
}

export function isGalleryUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    return new URL(rawUrl).searchParams.has("design");
  } catch {
    return false;
  }
}

function readTargetLang(rawUrl) {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).searchParams.get("lang") || undefined;
  } catch {
    return undefined;
  }
}

export function checkColdBootI18nChunks(urls, origin, expectedLocale, options = {}) {
  const gallery = options.gallery === true;
  const allowedNamespaceLocales = gallery
    ? new Set(expectedLocale ? ["en", expectedLocale] : ["en"])
    : null;
  const catalogLocales = [];
  const whatsNewLocales = [];
  const lazyNamespaces = [];
  for (const rawUrl of urls) {
    const match = classifyI18nChunkUrl(rawUrl, origin);
    if (!match) continue;
    if (
      match.kind === "catalog" &&
      match.locale === "en" &&
      DEV_CATALOG_CHUNK_RE.test(new URL(rawUrl).pathname)
    )
      continue;
    if (match.kind === "catalog" && !catalogLocales.includes(match.locale)) {
      catalogLocales.push(match.locale);
    } else if (match.kind === "whats-new" && !whatsNewLocales.includes(match.locale)) {
      whatsNewLocales.push(match.locale);
    } else if (match.kind === "namespace") {
      if (allowedNamespaceLocales?.has(match.locale)) continue;
      const label = `${match.locale}/${match.namespace}`;
      if (!lazyNamespaces.includes(label)) lazyNamespaces.push(label);
    }
  }
  const errors = [];
  if (whatsNewLocales.length > 0) {
    errors.push(`unexpected whats-new chunks loaded at cold boot: ${whatsNewLocales.join(", ")}`);
  }
  if (lazyNamespaces.length > 0) {
    errors.push(
      `unexpected lazy i18n namespace chunks loaded at cold boot: ${lazyNamespaces.join(", ")}`,
    );
  }
  if (catalogLocales.length > 1) {
    errors.push(
      `expected at most 1 locale catalog chunk at cold boot, loaded ${catalogLocales.length}: ${catalogLocales.join(", ")}`,
    );
  }
  if (expectedLocale) {
    if (catalogLocales.length === 0 && expectedLocale !== "en") {
      errors.push(`expected locale catalog chunk "${expectedLocale}" at cold boot, loaded none`);
    } else if (catalogLocales.length === 1 && catalogLocales[0] !== expectedLocale) {
      errors.push(
        `expected locale catalog chunk "${expectedLocale}" at cold boot, loaded "${catalogLocales[0]}"`,
      );
    }
  }
  return { catalogLocales, whatsNewLocales, errors };
}

export function applyTargetLang(rawUrl, lang) {
  if (!rawUrl || !lang) return rawUrl;
  const url = new URL(rawUrl);
  url.searchParams.set("lang", lang);
  return url.toString();
}

export function resolvePresetTargetUrl(baseUrl, manifest, opts) {
  const base = new URL(baseUrl);
  let resolvedUrl = baseUrl;
  if (opts.thread) {
    const resolvedId = manifest.threads[opts.thread];
    if (!resolvedId) {
      const available = Object.keys(manifest.threads);
      const hint = available.length ? available.join(", ") : "(none in this preset)";
      throw new Error(
        `qa-webkit: unknown --thread "${opts.thread}" for preset "${manifest.preset}" (available: ${hint})`,
      );
    }
    const url = new URL(baseUrl);
    url.searchParams.set("thread", resolvedId);
    resolvedUrl = url.toString();
  } else if (opts.entry) {
    resolvedUrl = new URL(ENTRIES[opts.entry].path, base).toString();
  } else if (opts.path) {
    const resolved = new URL(opts.path, base);
    if (resolved.origin !== base.origin) {
      throw new Error(
        `qa-webkit: --path "${opts.path}" must stay on the sandbox origin (${base.origin})`,
      );
    }
    resolvedUrl = resolved.toString();
  }
  return applyTargetLang(resolvedUrl, opts.lang);
}

export function parseArgs(argv) {
  const args = cliArgs(argv);
  const { values } = parseFlags({
    args,
    options: {
      ...SANDBOX_OPTIONS,
      url: { type: "string", default: "" },
      thread: { type: "string", default: "" },
      path: { type: "string", default: "" },
      entry: { type: "string" },
      lang: { type: "string" },
      out: { type: "string", default: "" },
      viewports: { type: "string", default: "desktop,phone" },
      axe: { type: "boolean", default: false },
      "wait-ms": { type: "string", default: "400" },
      "max-cls": { type: "string" },
      script: { type: "string", default: "" },
      scenario: { type: "string" },
      "list-scenarios": { type: "boolean" },
      "full-page": { type: "boolean", default: false },
    },
  });
  if (values["list-scenarios"]) {
    if (args.length !== 1) throw new Error("qa-webkit: use --list-scenarios on its own");
    return { listScenarios: true };
  }
  const names = values.viewports
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (!names.length) throw new Error("qa-webkit: --viewports must list at least one preset");
  const scenarioArg = values.scenario;
  let maxCls;
  if (values["max-cls"] !== undefined) {
    const trimmed = values["max-cls"].trim();
    const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(
        `qa-webkit: --max-cls must be a non-negative finite number, got "${values["max-cls"]}"`,
      );
    }
    maxCls = parsed;
  }
  const opts = {
    ...readSandboxOptions(values),
    url: values.url,
    thread: values.thread,
    path: values.path,
    entry: parseChoice("--entry", values.entry, Object.keys(ENTRIES)),
    ...(values.lang !== undefined
      ? { lang: parseChoice("--lang", values.lang, RUNTIME_LOCALES) }
      : {}),
    out: values.out,
    viewports: [
      ...new Set(names.map((name) => parseChoice("--viewports", name, Object.keys(VIEWPORTS)))),
    ],
    axe: values.axe,
    waitMs: Number(values["wait-ms"]),
    ...(maxCls !== undefined ? { maxCls } : {}),
    script: values.script,
    ...(scenarioArg !== undefined ? { scenario: scenarioArg.trim() } : {}),
    fullPage: values["full-page"],
  };
  if (!Number.isInteger(opts.waitMs) || opts.waitMs < 0) {
    throw new Error(
      `qa-webkit: --wait-ms must be a non-negative integer, got "${values["wait-ms"]}"`,
    );
  }
  if (opts.scenario !== undefined) {
    if (opts.url) {
      throw new Error("qa-webkit: --scenario and --url are mutually exclusive");
    }
    if (opts.script) {
      throw new Error("qa-webkit: --scenario and --script are mutually exclusive");
    }
    if (!opts.scenario) {
      throw new Error(
        `qa-webkit: --scenario requires a scenario name (available: ${QA_SCENARIO_NAMES.join(", ")})`,
      );
    }
    if (opts.scenario === "list") return opts;
    const scenario = getQaScenario(opts.scenario);
    if (!scenario) {
      throw new Error(
        `qa-webkit: unknown --scenario "${opts.scenario}" (available: ${QA_SCENARIO_NAMES.join(", ")})`,
      );
    }
    opts.preset = opts.preset ?? scenario.preset;
  }
  if (opts.url && opts.preset) {
    throw new Error("qa-webkit: --url and --preset are mutually exclusive");
  }
  if (!opts.url && !opts.preset) {
    throw new Error("qa-webkit: --url or --preset is required (or pass --scenario <name>)");
  }
  if (
    !opts.preset &&
    (opts.thread ||
      opts.path ||
      opts.built ||
      opts.state ||
      opts.tailscale ||
      opts.serverMode ||
      opts.entry)
  ) {
    throw new Error(
      "qa-webkit: --thread, --path, --built, --state, --tailscale, --server-mode, and --entry require --preset",
    );
  }
  if ([opts.thread, opts.path, opts.entry].filter(Boolean).length > 1) {
    throw new Error("qa-webkit: --thread, --path, and --entry are mutually exclusive");
  }
  if (opts.entry && opts.built) {
    throw new Error("qa-webkit: --entry needs the dev-only shell preview, so it can't use --built");
  }
  if (opts.lang === PSEUDO_LOCALE && opts.built) {
    throw new Error(
      `qa-webkit: --lang ${PSEUDO_LOCALE} needs the dev server, so it can't use --built`,
    );
  }
  if (opts.url) {
    let parsed;
    try {
      parsed = new URL(opts.url);
    } catch {
      throw new Error(`qa-webkit: invalid URL "${opts.url}"`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`qa-webkit: --url must use http or https, got "${parsed.protocol}"`);
    }
  }
  return opts;
}

async function loadHook(scriptPath) {
  const resolved = path.resolve(scriptPath);
  const mod = await import(pathToFileURL(resolved).href);
  const hook = mod.default ?? mod.run;
  if (typeof hook !== "function") {
    throw new Error(
      `qa-webkit: --script "${scriptPath}" must export a default or named "run" function`,
    );
  }
  return hook;
}

async function waitForAppReady(page) {
  await page.waitForSelector("main, [data-host-id], textarea", { timeout: 15_000 });
  await page.waitForFunction(() => !document.querySelector("#ren-boot-splash"), null, {
    timeout: 15_000,
  });
}

async function waitForSplashError(page) {
  await page.waitForSelector('#ren-boot-splash[data-phase="error"]', { timeout: 20_000 });
}

async function waitForDaemonDown(page) {
  await page.waitForFunction(
    () => {
      const splash = document.querySelector("#ren-boot-splash");
      return !splash || splash.dataset.phase === "error";
    },
    null,
    { timeout: 20_000 },
  );
}

async function failHostProbe(page, lang) {
  await page.route(`${UNREACHABLE_HOST_URL}/**`, (route) => route.abort("connectionrefused"));
  const input =
    !lang || lang === "en" ? page.getByLabel("Host address") : page.locator('input[type="url"]');
  const submit =
    !lang || lang === "en"
      ? page.getByRole("button", { name: "Connect" })
      : page.locator('button[type="submit"]');
  await input.fill(UNREACHABLE_HOST_URL);
  await submit.click();
  await page.waitForSelector('input[aria-invalid="true"]', { timeout: 15_000 });
}

async function drainQaTelemetry(page) {
  const cspViolations = [];
  let mainCls = 0;
  let mainClsSupported = false;
  let syntheticCls;
  let bootShifts = [];
  const mainFrame = page.mainFrame();
  for (const frame of page.frames()) {
    try {
      const frameTelemetry = await frame.evaluate(() => {
        const state = globalThis.__renQaTelemetry;
        const stability = globalThis.__renQaStability?.getReport?.();
        if (state && typeof state.flush === "function") state.flush();
        const nextCsp = Array.isArray(state?.cspViolations) ? state.cspViolations.splice(0) : [];
        const cls = typeof state?.cls === "number" && Number.isFinite(state.cls) ? state.cls : 0;
        const nextSynthetic =
          typeof stability?.syntheticCls === "number" && Number.isFinite(stability.syntheticCls)
            ? stability.syntheticCls
            : undefined;
        const nextShifts = Array.isArray(stability?.bootShifts) ? stability.bootShifts : [];
        return {
          cspViolations: nextCsp,
          cls,
          clsSupported: state?.clsSupported === true,
          syntheticCls: nextSynthetic,
          bootShifts: nextShifts,
        };
      });
      cspViolations.push(...frameTelemetry.cspViolations);
      if (frame === mainFrame) {
        mainCls = frameTelemetry.cls;
        mainClsSupported = frameTelemetry.clsSupported;
        syntheticCls = frameTelemetry.syntheticCls;
        bootShifts = frameTelemetry.bootShifts;
      }
    } catch {
      continue;
    }
  }
  return { cspViolations, cls: mainCls, clsSupported: mainClsSupported, syntheticCls, bootShifts };
}

async function run(signal) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.listScenarios) {
    const scenarios = QA_SCENARIOS.map(({ name, preset, description }) => ({
      name,
      preset,
      description,
      file: `scripts/qa-scenarios/${name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())}.ts`,
    }));
    console.log(JSON.stringify(scenarios, null, 2));
    return;
  }
  if (opts.scenario === "list") {
    console.log(formatQaScenarioList());
    return;
  }
  const scenario = opts.scenario ? getQaScenario(opts.scenario) : null;
  const hook = scenario ? scenario.run : opts.script ? await loadHook(opts.script) : null;
  const axeSource = opts.axe ? readFileSync(require.resolve("axe-core/axe.min.js"), "utf8") : null;

  const outDir = opts.out
    ? path.resolve(opts.out)
    : mkdtempSync(path.join(tmpdir(), "ren-webkit-qa-"));
  mkdirSync(outDir, { recursive: true });
  let sandbox = null;
  let browser = null;
  let summary = null;
  try {
    let targetUrl = applyTargetLang(opts.url, opts.lang);
    if (opts.preset) {
      const { startSandbox } = await import("./sandbox/runner.ts");
      signal.throwIfAborted();
      sandbox = await startSandbox(
        {
          preset: opts.preset,
          built: opts.built,
          state: opts.state,
          tailscale: opts.tailscale,
          serverMode: opts.serverMode,
        },
        signal,
      );
      targetUrl = resolvePresetTargetUrl(sandbox.manifest.url, sandbox.manifest, opts);
    }

    const targetOrigin = new URL(targetUrl).origin;
    summary = {
      url: targetUrl,
      ...(opts.lang ? { lang: opts.lang } : {}),
      ...(opts.maxCls !== undefined ? { maxCls: opts.maxCls } : {}),
      ...(scenario ? { scenario: scenario.name } : {}),
      ...(sandbox ? { preset: sandbox.manifest.preset, sandbox: sandbox.manifest } : {}),
      out: outDir,
      viewports: opts.viewports,
      shots: [],
      i18nBoot: {},
      errors: [],
      violations: [],
    };

    const contextLocale =
      opts.lang && opts.lang !== PSEUDO_LOCALE ? CONTEXT_LOCALES[opts.lang] : undefined;
    signal.throwIfAborted();
    browser = await webkit.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false });
    signal.throwIfAborted();
    const interrupted = once(signal, "abort");
    void interrupted.then(() => browser.close()).catch(() => undefined);
    for (const name of opts.viewports) {
      const viewport = VIEWPORTS[name];
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.deviceScaleFactor,
        hasTouch: viewport.hasTouch ?? false,
        isMobile: viewport.isMobile ?? false,
        ...(contextLocale ? { locale: contextLocale } : {}),
      });
      try {
        const page = await context.newPage();
        const cspViolations = [];
        await page.exposeFunction("__renQaReportCspViolation", (violation) => {
          cspViolations.push(violation);
        });
        await page.exposeFunction("__renReportDoubleRing", ({ target, summary: message }) => {
          summary.errors.push({ viewport: name, kind: "double-focus-ring", target, message });
        });
        await page.addInitScript(installFocusRingGuard);
        await page.addInitScript(installQaTelemetryInitScript);
        await page.addInitScript(installStabilityObserverInitScript, {
          selector: DEFAULT_STABILITY_SELECTOR,
        });
        let maxObservedCls = 0;
        let clsSupported = false;
        let maxObservedSyntheticCls;
        let latestBootShifts = [];
        const bootRequests = [];
        let capturingBoot = true;
        const isSameOrigin = (raw) => {
          try {
            return new URL(raw).origin === targetOrigin;
          } catch {
            return false;
          }
        };
        page.on("request", (req) => {
          const url = req.url();
          if (capturingBoot && isSameOrigin(url)) bootRequests.push(url);
        });
        page.on("pageerror", (error) => {
          summary.errors.push({
            viewport: name,
            kind: "pageerror",
            message: error.message || String(error),
          });
        });
        page.on("console", (msg) => {
          const message = msg.text();
          const kind = consoleErrorKind(msg.type(), message, msg.location()?.url, opts.state);
          if (kind) summary.errors.push({ viewport: name, kind, message });
        });
        page.on("requestfailed", (req) => {
          const url = req.url();
          if (!isSameOrigin(url)) return;
          const failure = req.failure();
          if (shouldIgnoreRequestFailure(failure)) return;
          summary.errors.push({
            viewport: name,
            kind: "requestfailed",
            url,
            message: failure?.errorText ?? "failed",
          });
        });
        page.on("response", (res) => {
          const url = res.url();
          if (res.status() < 400 || !isSameOrigin(url)) return;
          summary.errors.push({
            viewport: name,
            kind: "http",
            url,
            status: res.status(),
            message: `${res.status()} ${res.statusText()}`.trim(),
          });
        });

        await page.goto(targetUrl, { waitUntil: "load" });
        const entry = ENTRIES[opts.entry];
        if (entry?.splashError) await waitForSplashError(page);
        else if (opts.state === "daemon-down") await waitForDaemonDown(page);
        else if (sandbox) await waitForAppReady(page);
        capturingBoot = false;
        const gallery = isGalleryUrl(targetUrl);
        const expectedBootLocale =
          !entry?.splashError && opts.state !== "daemon-down"
            ? (opts.lang ?? (gallery ? readTargetLang(targetUrl) : undefined))
            : undefined;
        const bootCheck = checkColdBootI18nChunks(bootRequests, targetOrigin, expectedBootLocale, {
          gallery,
        });
        summary.i18nBoot[name] = {
          catalogLocales: bootCheck.catalogLocales,
          whatsNewLocales: bootCheck.whatsNewLocales,
        };
        for (const message of bootCheck.errors) {
          summary.errors.push({ viewport: name, kind: "i18n-boot", message });
        }
        if (entry?.failProbe) await failHostProbe(page, opts.lang);
        if (hook) {
          const preHookTelemetry = await drainQaTelemetry(page);
          cspViolations.push(...preHookTelemetry.cspViolations);
          maxObservedCls = Math.max(maxObservedCls, preHookTelemetry.cls);
          clsSupported ||= preHookTelemetry.clsSupported;
          maxObservedSyntheticCls = preHookTelemetry.syntheticCls;
          if (preHookTelemetry.bootShifts.length > latestBootShifts.length) {
            latestBootShifts = preHookTelemetry.bootShifts;
          }
          await Promise.race([
            interrupted,
            hook({
              page,
              context,
              viewport,
              name,
              sandbox: sandbox?.manifest ?? null,
              outDir,
              targetUrl,
              bootRequests,
            }),
          ]);
          signal.throwIfAborted();
        }
        await page.evaluate(async () => {
          await document.fonts?.ready;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        });
        if (opts.waitMs > 0) await page.waitForTimeout(opts.waitMs);

        if (axeSource) {
          await page.evaluate(axeSource);
          const result = await page.evaluate(() => window.axe.run());
          for (const violation of result.violations) {
            if (!FAIL_IMPACTS.has(violation.impact)) continue;
            summary.violations.push({
              viewport: name,
              id: violation.id,
              impact: violation.impact,
              help: violation.help,
              nodes: violation.nodes.length,
              targets: violation.nodes.slice(0, 5).map((n) => n.target.join(" ")),
            });
          }
        }

        const shotName = scenario ? `${scenario.name}-${name}.png` : `${name}.png`;
        const shotPath = path.join(outDir, shotName);
        await page.screenshot({ path: shotPath, fullPage: opts.fullPage });
        const finalTelemetry = await drainQaTelemetry(page);
        cspViolations.push(...finalTelemetry.cspViolations);
        maxObservedCls = Math.max(maxObservedCls, finalTelemetry.cls);
        clsSupported ||= finalTelemetry.clsSupported;
        if (finalTelemetry.syntheticCls !== undefined) {
          maxObservedSyntheticCls = Math.max(
            maxObservedSyntheticCls ?? 0,
            finalTelemetry.syntheticCls,
          );
        }
        if (finalTelemetry.bootShifts.length > latestBootShifts.length) {
          latestBootShifts = finalTelemetry.bootShifts;
        }
        summary.errors.push(...collectCspErrors(name, cspViolations));
        const clsResult = evaluateClsBudget(name, maxObservedCls, opts.maxCls, {
          clsSupported,
          syntheticCls: maxObservedSyntheticCls,
          bootShifts: latestBootShifts,
        });
        if (clsResult.error) summary.errors.push(clsResult.error);
        summary.shots.push({
          viewport: name,
          path: shotPath,
          width: viewport.width,
          height: viewport.height,
          dpr: viewport.deviceScaleFactor,
          cls: clsResult.cls,
          clsSupported,
          nativeCls: roundCls(maxObservedCls),
          syntheticCls:
            maxObservedSyntheticCls === undefined ? null : roundCls(maxObservedSyntheticCls),
          bootShifts: latestBootShifts.length,
        });
      } finally {
        await context.close();
      }
    }
  } finally {
    try {
      await browser?.close();
    } finally {
      await sandbox?.close();
      if (!opts.out && !summary?.shots.length) {
        await rmdir(outDir).catch((error) => {
          if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT") throw error;
        });
      }
    }
  }

  console.log(JSON.stringify(summary, null, 2));
  if (summary.errors.length || summary.violations.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runQaCli(run);
}
