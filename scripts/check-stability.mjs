import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { parseArgs as parseFlags } from "node:util";
import { chromium, webkit } from "playwright-core";
import { runQaCli } from "./qa-cli.ts";
import { cliArgs, parseChoice } from "./sandbox/args.ts";
import { startSandbox } from "./sandbox/runner.ts";
import { checkSettingsStability } from "./qa-scenarios/settingsStability.ts";
import { checkDraftSwitchStability } from "./qa-scenarios/layoutStability.ts";
import {
  BOOT_DELAY_CONFIG,
  DEFAULT_STABILITY_SELECTOR,
  formatStabilityCulprits,
  installDelayedRpcInitScript,
  installDraftRouteInitScript,
  installStabilityObserverInitScript,
} from "./stability-telemetry.mjs";
import { evaluateClsBudget, installQaTelemetryInitScript, roundCls } from "./qa-webkit.mjs";

const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 2 },
  narrow: { width: 360, height: 800, deviceScaleFactor: 3, hasTouch: true, isMobile: true },
};

const BROWSERS = ["chrome", "webkit"];

const STABILITY_SUITES = [
  {
    preset: "default",
    cases: [
      {
        id: "default-new-thread",
        path: "/",
        draft: true,
        viewports: ["desktop", "narrow"],
        requiredSelectors: [
          "main h1",
          '[data-picker-trigger="model"]',
          '[data-picker-trigger="reasoning"]',
          '[data-picker-trigger="permissions"]',
        ],
      },
      {
        id: "default-workflow",
        thread: "workflow",
        viewports: ["desktop"],
        forbiddenText: ["Workflow unavailable"],
        requiredSelectors: [
          'aside section[aria-label="Workflows"]',
          'aside section[aria-label="Same worktree"]',
        ],
      },
      {
        id: "default-orchestrator",
        checkTimer: true,
        thread: "orchestrator",
        viewports: ["desktop"],
        forbiddenText: ["Workflow unavailable"],
        requiredSelectors: [
          'aside section[aria-label="Background"]',
          'aside section[aria-label="Same worktree"]',
        ],
      },
      {
        id: "default-review-findings",
        thread: "review-findings",
        viewports: ["desktop"],
        forbiddenText: ["Workflow unavailable"],
      },
    ],
    settingsStabilityViewports: ["desktop", "narrow"],
    draftSwitch: { thread: "cli", viewports: ["desktop", "narrow"] },
  },
  {
    preset: "empty",
    state: "ready",
    cases: [
      {
        id: "empty-ready",
        path: "/",
        viewports: ["desktop", "narrow"],
      },
    ],
  },
  {
    preset: "swarm",
    cases: [
      {
        id: "swarm-thread",
        thread: "swarm",
        viewports: ["desktop"],
        forbiddenText: ["Board unavailable"],
      },
    ],
  },
  {
    preset: "multi-host",
    cases: [
      {
        id: "multi-host-new-thread",
        path: "/",
        draft: true,
        viewports: ["desktop"],
        requiredSelectors: ["main h1", '[data-picker-trigger="model"]'],
      },
    ],
  },
];

export function parseStabilityArgs(argv) {
  const { values } = parseFlags({
    args: cliArgs(argv),
    options: {
      built: { type: "boolean", default: false },
      browser: { type: "string", default: "chrome" },
      "max-cls": { type: "string", default: "0" },
      "settle-ms": { type: "string", default: "800" },
      preset: { type: "string" },
    },
  });
  const browser = parseChoice("--browser", values.browser, BROWSERS);
  const rawMaxCls = values["max-cls"].trim();
  const maxCls = rawMaxCls === "" ? Number.NaN : Number(rawMaxCls);
  if (!Number.isFinite(maxCls) || maxCls < 0) {
    throw new Error(
      `check-stability: --max-cls must be a non-negative finite number, got "${values["max-cls"]}"`,
    );
  }
  const settleMs = Number(values["settle-ms"]);
  if (!Number.isInteger(settleMs) || settleMs < 0) {
    throw new Error(
      `check-stability: --settle-ms must be a non-negative integer, got "${values["settle-ms"]}"`,
    );
  }
  const presetNames = STABILITY_SUITES.map((suite) => suite.preset);
  const preset = parseChoice("--preset", values.preset, presetNames);
  return {
    built: values.built,
    browser,
    maxCls,
    settleMs,
    ...(preset ? { preset } : {}),
  };
}

export function selectStabilitySuites(preset) {
  return preset ? STABILITY_SUITES.filter((suite) => suite.preset === preset) : STABILITY_SUITES;
}

function launchStabilityBrowser(browserName) {
  if (browserName === "webkit") {
    return webkit.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false });
  }
  const executablePath = process.env.CHROME_PATH;
  return chromium.launch({
    headless: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    chromiumSandbox: !process.env.CI,
    ...(process.env.CI && process.platform === "linux"
      ? { args: ["--disable-dev-shm-usage", "--disable-gpu"] }
      : {}),
  });
}

async function runBootCase(browser, manifest, entry, viewportName, opts) {
  const viewport = VIEWPORTS[viewportName];
  const url = new URL(entry.path || "/", manifest.url);
  if (entry.thread) {
    const id = manifest.threads[entry.thread];
    if (!id) throw new Error(`check-stability: missing thread alias "${entry.thread}"`);
    url.searchParams.set("thread", id);
  }
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    hasTouch: viewport.hasTouch ?? false,
    isMobile: viewport.isMobile ?? false,
  });
  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message || String(error)));
    if (entry.draft) await page.addInitScript(installDraftRouteInitScript);
    await page.addInitScript(installDelayedRpcInitScript, BOOT_DELAY_CONFIG);
    await page.addInitScript(installQaTelemetryInitScript);
    await page.addInitScript(installStabilityObserverInitScript, {
      selector: DEFAULT_STABILITY_SELECTOR,
      bootWindowMs: Math.max(1200, opts.settleMs + 400),
    });
    await page.goto(url.toString(), { waitUntil: "load" });
    await page.waitForFunction(() => !document.querySelector("#ren-boot-splash"), null, {
      timeout: 15_000,
    });
    if (opts.settleMs > 0) await page.waitForTimeout(opts.settleMs);

    const errors = [];
    for (const msg of pageErrors) errors.push(`pageerror: ${msg}`);
    for (const selector of entry.requiredSelectors ?? []) {
      const visible = await page.locator(selector).first().isVisible();
      if (!visible) errors.push(`missing required element ${selector}`);
    }
    for (const text of entry.forbiddenText ?? []) {
      const count = await page.locator("main").getByText(text).count();
      if (count > 0) errors.push(`unexpected fallback text "${text}"`);
    }

    const telemetry = await page.evaluate(() => {
      const native = globalThis.__renQaTelemetry;
      if (native && typeof native.flush === "function") native.flush();
      const stability = globalThis.__renQaStability?.getReport?.();
      if (!Number.isFinite(stability?.syntheticCls)) {
        throw new Error("Missing boot geometry measurements");
      }
      return {
        nativeCls: typeof native?.cls === "number" && Number.isFinite(native.cls) ? native.cls : 0,
        clsSupported: native?.clsSupported === true,
        syntheticCls: stability.syntheticCls,
        bootShifts: stability.bootShifts,
      };
    });

    if (entry.checkTimer) {
      const row = page.locator("[data-working-status]");
      const action = row.getByRole("button", { name: /#142\b/ });
      const width = () => action.evaluate((el) => el.getBoundingClientRect().width);
      const before = await width();
      const initial = await row.textContent();
      await page.clock.setFixedTime(Date.now() + 3_600_000);
      await page.waitForFunction(
        (text) => document.querySelector("[data-working-status]")?.textContent !== text,
        initial,
        { timeout: 5000 },
      );
      const after = await width();
      if (before !== after)
        errors.push(`Status timer resized its action from ${before}px to ${after}px`);
    }

    const budget = evaluateClsBudget(viewportName, telemetry.nativeCls, opts.maxCls, telemetry);
    if (budget.error) errors.push(budget.error.message);
    if (opts.maxCls === 0 && telemetry.bootShifts.length > 0 && !budget.error) {
      errors.push(
        `${telemetry.bootShifts.length} boot shifts detected (${formatStabilityCulprits(telemetry.bootShifts)})`,
      );
    }

    return {
      id: entry.id,
      viewport: viewportName,
      nativeCls: roundCls(telemetry.nativeCls),
      syntheticCls: roundCls(telemetry.syntheticCls),
      bootShifts: telemetry.bootShifts.length,
      errors,
    };
  } finally {
    await context.close();
  }
}

async function runDraftSwitchCase(browser, manifest, threadAlias, viewportName) {
  const viewport = VIEWPORTS[viewportName];
  const threadId = manifest.threads[threadAlias];
  if (!threadId) throw new Error(`check-stability: missing thread alias "${threadAlias}"`);
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    hasTouch: viewport.hasTouch ?? false,
    isMobile: viewport.isMobile ?? false,
  });
  try {
    await checkDraftSwitchStability(
      context,
      new URL(manifest.url).origin,
      threadId,
      Boolean(viewport.isMobile),
    );
    return {
      id: "default-draft-switch",
      viewport: viewportName,
      nativeCls: 0,
      syntheticCls: 0,
      bootShifts: 0,
      errors: [],
    };
  } catch (error) {
    return {
      id: "default-draft-switch",
      viewport: viewportName,
      nativeCls: 0,
      syntheticCls: 0,
      bootShifts: 0,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  } finally {
    await context.close();
  }
}

async function runSettingsCase(browser, manifest, viewportName) {
  const viewport = VIEWPORTS[viewportName];
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    hasTouch: viewport.hasTouch ?? false,
    isMobile: viewport.isMobile ?? false,
  });
  try {
    const page = await context.newPage();
    await page.goto(manifest.url, { waitUntil: "load" });
    await page.waitForFunction(() => !document.querySelector("#ren-boot-splash"), null, {
      timeout: 15_000,
    });
    await checkSettingsStability(page, Boolean(viewport.isMobile));
    return {
      id: "default-settings-stability",
      viewport: viewportName,
      nativeCls: 0,
      syntheticCls: 0,
      bootShifts: 0,
      errors: [],
    };
  } catch (error) {
    return {
      id: "default-settings-stability",
      viewport: viewportName,
      nativeCls: 0,
      syntheticCls: 0,
      bootShifts: 0,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  } finally {
    await context.close();
  }
}

async function runDevDiagnosticsCase(browser, signal) {
  const sandbox = await startSandbox({ preset: "default", built: false }, signal);
  const viewport = VIEWPORTS.desktop;
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
  });
  const errors = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message || String(error)}`));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
    });
    const url = new URL(sandbox.manifest.url);
    url.searchParams.set("thread", sandbox.manifest.threads.primary);
    await page.goto(url.toString(), { waitUntil: "load" });
    await page.waitForFunction(() => !document.querySelector("#ren-boot-splash"), null, {
      timeout: 20_000,
    });
    await page
      .locator("main [data-timeline-scroll]")
      .waitFor({ state: "visible", timeout: 10_000 });
    await page.getByRole("button", { name: "New thread", exact: true }).first().click();
    await page.locator("main h1").waitFor({ state: "visible", timeout: 10_000 });
    await page.goBack();
    await page
      .locator("main [data-timeline-scroll]")
      .waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(300);
    if ((await page.getByRole("button", { name: "Reload ren" }).count()) > 0) {
      errors.push("Dev roundtrip crashed into ErrorBoundary");
    }
    return {
      id: "dev-solid-diagnostics",
      viewport: "desktop",
      nativeCls: 0,
      syntheticCls: 0,
      bootShifts: 0,
      errors,
    };
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    return {
      id: "dev-solid-diagnostics",
      viewport: "desktop",
      nativeCls: 0,
      syntheticCls: 0,
      bootShifts: 0,
      errors,
    };
  } finally {
    await context.close();
    await sandbox.close();
  }
}

async function run(signal) {
  const opts = parseStabilityArgs(process.argv.slice(2));
  const suites = selectStabilitySuites(opts.preset);
  let browser = null;
  const results = [];
  try {
    signal.throwIfAborted();
    browser = await launchStabilityBrowser(opts.browser);
    const interrupted = once(signal, "abort");
    void interrupted.then(() => browser.close()).catch(() => undefined);

    for (const suite of suites) {
      signal.throwIfAborted();
      const sandbox = await startSandbox(
        {
          preset: suite.preset,
          built: opts.built,
          ...(suite.state ? { state: suite.state } : {}),
        },
        signal,
      );
      try {
        for (const entry of suite.cases) {
          for (const viewportName of entry.viewports) {
            signal.throwIfAborted();
            results.push(await runBootCase(browser, sandbox.manifest, entry, viewportName, opts));
          }
        }
        for (const viewportName of suite.settingsStabilityViewports ?? []) {
          signal.throwIfAborted();
          results.push(await runSettingsCase(browser, sandbox.manifest, viewportName));
        }
        if (suite.draftSwitch) {
          for (const viewportName of suite.draftSwitch.viewports) {
            signal.throwIfAborted();
            results.push(
              await runDraftSwitchCase(
                browser,
                sandbox.manifest,
                suite.draftSwitch.thread,
                viewportName,
              ),
            );
          }
        }
      } finally {
        await sandbox.close();
      }
    }
    if (!opts.preset) {
      signal.throwIfAborted();
      results.push(await runDevDiagnosticsCase(browser, signal));
    }
  } finally {
    await browser?.close();
  }

  const failures = results.filter((entry) => entry.errors.length > 0);
  console.log(
    JSON.stringify(
      {
        browser: opts.browser,
        built: opts.built,
        maxCls: opts.maxCls,
        total: results.length,
        failed: failures.length,
        results,
      },
      null,
      2,
    ),
  );
  if (failures.length > 0) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runQaCli(run);
}
