import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { build, createServer, preview } from "vite";
import { installFocusRingGuard } from "./focus-rings.mjs";
import { cliArgs } from "./sandbox/args.ts";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const AXE_SOURCE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

const FAIL_IMPACTS = ["serious", "critical"];
const DEFAULT_CONCURRENCY = 2;

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
];

const SECTIONS = ["foundations", "buttons", "inputs", "overlays", "states", "timeline", "chrome"];
const STATES_SECTIONS = ["buttons", "inputs"];
const OVERLAY_SECTIONS = ["inputs", "overlays", "chrome"];
const INTERACTION_SECTIONS = ["chrome"];

const COPY_MODES = ["Normal", "Stress"];

const INTERACTIONS = [
  {
    name: "Empty draft details",
    steps: ["Empty draft"],
    scope: '[data-design-section="chrome"] [data-specimen="right-sidebar"]',
    ready: '[data-design-section="chrome"] aside [role="status"]',
    reset: ["Thread"],
  },
  {
    name: "Usage menu with the API key off",
    steps: ["Subscription", { target: '[data-tooltip="Usage details"]', block: "end" }],
    scope: '[role="dialog"]',
    ready: '[role="dialog"] [data-usage-api-key="off"]',
    overlay: true,
    reset: ["No key"],
  },
];

const OVERLAYS = [
  { trigger: "Open popover", surface: '[role="menu"][aria-label="Specimen menu"]' },
  { trigger: "Rename thread", surface: '[role="dialog"]' },
  { trigger: "Rewind thread", surface: '[role="dialog"]' },
  { trigger: "Archive worktree", surface: '[role="dialog"]' },
  { trigger: "Open split window", surface: '[role="dialog"]' },
  { trigger: "Open sheet", surface: '[role="dialog"]' },
  { trigger: "Open mention picker", surface: '[role="listbox"][aria-label="Mention thread"]' },
  {
    trigger: '[data-design-section="inputs"] [aria-haspopup="listbox"]',
    surface: '[role="listbox"][id^="select-"]',
  },
  {
    trigger: "[data-media-viewer-gallery] button",
    surface: '[role="dialog"]',
    ready: '[role="dialog"][data-state="open"]',
  },
  {
    trigger: "Open switcher modal",
    surface: '[role="dialog"]',
    ready: '[role="dialog"] [role="listbox"] [role="option"]',
  },
];

const TARGETED_OVERLAYS = [
  { trigger: "Open popover", surface: '[role="menu"][aria-label="Specimen menu"]' },
  { trigger: "Archive worktree", surface: '[role="dialog"]' },
  { trigger: "Open split window", surface: '[role="dialog"]' },
  {
    trigger: '[data-design-section="inputs"] [aria-haspopup="listbox"]',
    surface: '[role="listbox"][id^="select-"]',
  },
  {
    trigger: "Open switcher modal",
    surface: '[role="dialog"]',
    ready: '[role="dialog"] [role="listbox"] [role="option"]',
  },
];

const PREFERENCE_SWEEPS = [
  {
    name: "black",
    surface: "amoled",
    highContrast: false,
    reducedTransparency: false,
    interactive: true,
    overlays: OVERLAYS,
  },
  {
    name: "high-contrast",
    surface: "slate",
    highContrast: true,
    reducedTransparency: false,
    interactive: true,
    overlays: TARGETED_OVERLAYS,
  },
  {
    name: "reduced-transparency",
    surface: "slate",
    highContrast: false,
    reducedTransparency: true,
    interactive: false,
    overlays: TARGETED_OVERLAYS,
  },
  {
    name: "black-high-contrast-reduced-transparency",
    surface: "amoled",
    highContrast: true,
    reducedTransparency: true,
    interactive: false,
    overlays: TARGETED_OVERLAYS,
  },
];

const INTERACTIVE_STATES = [
  {
    name: 'Resting tone="accent" ghost button',
    mode: "rest",
    target: '[data-design-section="buttons"] [data-a11y-state="accent-ghost"]',
  },
  {
    name: 'Hovered tone="accent" ghost button',
    mode: "hover",
    target: '[data-design-section="buttons"] [data-a11y-state="accent-ghost"]',
  },
  {
    name: 'Active tone="accent" ghost button',
    mode: "active",
    target: '[data-design-section="buttons"] [data-a11y-state="accent-ghost"]',
  },
  {
    name: 'Resting tone="accent" secondary button',
    mode: "rest",
    target: '[data-design-section="buttons"] [data-a11y-state="accent-secondary"]',
  },
  {
    name: 'Hovered tone="accent" secondary button',
    mode: "hover",
    target: '[data-design-section="buttons"] [data-a11y-state="accent-secondary"]',
  },
  {
    name: 'Active tone="accent" secondary button',
    mode: "active",
    target: '[data-design-section="buttons"] [data-a11y-state="accent-secondary"]',
  },
  {
    name: "Hovered primary button",
    mode: "hover",
    target: '[data-design-section="buttons"] [data-a11y-state="primary"]',
  },
  {
    name: "Active primary button",
    mode: "active",
    target: '[data-design-section="buttons"] [data-a11y-state="primary"]',
  },
  {
    name: "Resting solid destructive primary button",
    mode: "rest",
    target: '[data-design-section="buttons"] [data-a11y-state="primary-danger"]',
  },
  {
    name: "Hovered solid destructive primary button",
    mode: "hover",
    target: '[data-design-section="buttons"] [data-a11y-state="primary-danger"]',
  },
  {
    name: "Active solid destructive primary button",
    mode: "active",
    target: '[data-design-section="buttons"] [data-a11y-state="primary-danger"]',
  },
  {
    name: "Selected choice card",
    mode: "rest",
    target: '[data-design-section="inputs"] [data-a11y-state="choice-card-selected"]',
  },
  {
    name: "Hovered choice card",
    mode: "hover",
    target: '[data-design-section="inputs"] [data-a11y-state="choice-card-unselected"]',
  },
  {
    name: "Active choice card",
    mode: "active",
    target: '[data-design-section="inputs"] [data-a11y-state="choice-card-unselected"]',
  },
  {
    name: "Hovered settings group row",
    mode: "hover",
    target: '[data-design-section="inputs"] [data-a11y-state="settings-group-row"]',
  },
  {
    name: "Active settings group row",
    mode: "active",
    target: '[data-design-section="inputs"] [data-a11y-state="settings-group-row"]',
  },
  {
    name: "Hovered checked switch",
    mode: "hover",
    target:
      '[data-design-section="inputs"] [role="switch"][aria-checked="true"]:not(:disabled, [aria-disabled="true"])',
  },
];

const EXCLUSIONS = [
  {
    rule: "label-content-name-mismatch",
    selector: '[data-tooltip="Usage details"]',
    reason: "The Usage trigger shows bare values, not a label, so its name describes them instead.",
  },
  {
    rule: "scrollable-region-focusable",
    selector: '[role="alert"] [data-selectable]',
    reason:
      "Error text scrolls only past 96px of unbroken text; it stays selectable and fully read by screen readers, and a tab stop on every error costs keyboard users more than the rare overflow.",
  },
];

const DISABLED_RULES = [
  {
    rule: "link-in-text-block",
    reason:
      "Links are marked by --accent alone with no resting underline by design (DESIGN_SYSTEM.md, Prose links).",
  },
];

const INK_CHECKS = [
  {
    name: "Thread status model icons",
    selector:
      '[data-state-glyph]:not([data-state-glyph="finished"]) > :is(svg, [data-lettermark]):first-child',
    kind: "icon",
    min: 3,
  },
  {
    name: "Checked switch thumb",
    selector: '[role="switch"][aria-checked="true"]:not(:disabled, [aria-disabled="true"]) > span',
    kind: "fill",
    min: 3,
  },
  {
    name: "Text on its own fill",
    selector: "*",
    kind: "filled-text",
    min: 4.5,
  },
];

const STATE_INK_CHECKS = [
  {
    name: "Checked switch thumb",
    selector: '[role="switch"][aria-checked="true"]:not(:disabled, [aria-disabled="true"]) > span',
    kind: "fill",
    min: 3,
  },
  {
    name: "Interactive state text",
    selector: "*",
    kind: "state-text",
    min: 4.5,
  },
];

const PAGE_HELPERS = String.raw`
window.__a11y = (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const until = async (test, label, ms = 15000) => {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      if (test()) return;
      await sleep(10);
    }
    throw new Error("timed out waiting for " + label);
  };
  const stage = () => document.querySelector("[data-design-section]")?.closest("main");
  const button = (target) =>
    /^[[.#]/.test(target)
      ? document.querySelector(target)
      : [...document.querySelectorAll("button, [role=radio]")].find((el) => el.textContent.trim() === target);
  let parseCtx;
  const parseChannel = (token, scale) =>
    token.endsWith("%") ? (Number.parseFloat(token) / 100) * scale : Number(token);
  const parse = (value) => {
    if (!value || value === "transparent") return null;
    const rgb = value.match(/^rgba?\(([^)]+)\)$/);
    if (rgb) {
      const p = rgb[1].split(/[ ,/]+/).filter(Boolean);
      if (p.length < 3) return null;
      return [
        parseChannel(p[0], 255),
        parseChannel(p[1], 255),
        parseChannel(p[2], 255),
        p[3] !== undefined ? parseChannel(p[3], 1) : 1,
      ];
    }
    const srgb = value.match(/^color\(srgb\s+([^)]+)\)$/);
    if (srgb) {
      const p = srgb[1].split(/[ ,/]+/).filter(Boolean);
      if (p.length < 3) return null;
      return [
        parseChannel(p[0], 1) * 255,
        parseChannel(p[1], 1) * 255,
        parseChannel(p[2], 1) * 255,
        p[3] !== undefined ? parseChannel(p[3], 1) : 1,
      ];
    }
    if (!parseCtx) {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      parseCtx = canvas.getContext("2d", { willReadFrequently: true });
    }
    if (!parseCtx) return null;
    parseCtx.clearRect(0, 0, 1, 1);
    parseCtx.fillStyle = value;
    parseCtx.fillRect(0, 0, 1, 1);
    const d = parseCtx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
  const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
  const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => {
    const x = lum(a);
    const y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const backdrop = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c && c[3] > 0) {
        layers.push(c);
        if (c[3] >= 1) break;
      }
    }
    let bg = parse(getComputedStyle(document.documentElement).backgroundColor) || [0, 0, 0, 1];
    if (bg[3] < 1) bg = over(bg, [255, 255, 255, 1]);
    for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    return bg;
  };
  const opacity = (el) => {
    let o = 1;
    for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
    return o;
  };
  const describe = (el) => {
    const parts = [];
    for (let e = el; e && parts.length < 4; e = e.parentElement) {
      const cls = typeof e.className === "string" ? e.className : e.className?.baseVal || "";
      parts.unshift(e.tagName.toLowerCase() + (cls ? "." + cls.split(" ")[0] : ""));
    }
    return parts.join(" > ");
  };
  const finishAnimations = () => {
    for (const anim of document.getAnimations?.() ?? []) {
      if (anim.playState !== "running") continue;
      const timing = anim.effect?.getComputedTiming?.();
      if (Number.isFinite(timing?.endTime)) {
        try {
          anim.finish();
        } catch {}
      }
    }
  };
  return {
    frame,
    async ready(expectedSections = ${SECTIONS.length}) {
      await until(() => document.querySelectorAll("[data-design-section]").length === expectedSections, "design sections");
      await document.fonts.ready;
      await frames();
    },
    stageHeight() {
      const s = stage();
      return Math.ceil(s.getBoundingClientRect().top + s.scrollHeight + 1);
    },
    scopeHeight(selector) {
      const el = document.querySelector(selector);
      const s = stage();
      if (!el || !s) return innerHeight;
      return Math.ceil(innerHeight - s.clientHeight + el.getBoundingClientRect().height + 32);
    },
    scrollScope(selector) {
      document.querySelector(selector)?.scrollIntoView({ block: "start", behavior: "instant" });
    },
    async click(label, block = "center") {
      const el = button(label);
      if (!el) throw new Error("no control matching " + label);
      const s = stage();
      const before = s?.scrollTop ?? 0;
      el.scrollIntoView({ block, behavior: "instant" });
      if ((s?.scrollTop ?? 0) !== before) await frame();
      el.click();
      await frame();
    },
    point(selector) {
      const el = document.querySelector(selector);
      if (!el) return null;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 12) };
    },
    settleState(selector) {
      const el = document.querySelector(selector);
      if (el) void getComputedStyle(el).backgroundColor;
      finishAnimations();
    },
    async settle() {
      await frame();
      finishAnimations();
      await frame();
    },
    async waitFor(selector) {
      await until(() => {
        const target = document.querySelector(selector);
        return target && !target.closest('[data-state="closed"]');
      }, selector + " to open");
      await this.settle();
    },
    async dismiss(selector) {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await until(() => !document.querySelector(selector), selector + " to close");
      await frame();
    },
    async axe(context, exclusions, impacts) {
      const result = await axe.run(context, {
        resultTypes: ["violations", "passes", "incomplete"],
        elementRef: true,
        rules: ${JSON.stringify(Object.fromEntries(DISABLED_RULES.map((r) => [r.rule, { enabled: false }])))},
      });
      const count = (kind) =>
        result[kind].filter((r) => r.id === "color-contrast").reduce((n, r) => n + r.nodes.length, 0);
      const contrastChecked = count("violations") + count("passes");
      const contrastIncomplete = count("incomplete");
      const violations = result.violations
        .filter((v) => impacts.includes(v.impact))
        .map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          nodes: v.nodes
            .filter((n) => !exclusions.some((x) => x.rule === v.id && n.element?.closest(x.selector)))
            .map((n) => ({
              target: n.target.join(" "),
              summary: (n.any[0] || n.all[0] || n.none[0])?.message ?? n.failureSummary,
              html: n.html.slice(0, 200),
            })),
        }))
        .filter((v) => v.nodes.length);
      return { violations, contrastChecked, contrastIncomplete };
    },
    async axeFullPage(sections, exclusions, impacts) {
      const result = await axe.run(document, {
        resultTypes: ["violations", "passes", "incomplete"],
        elementRef: true,
        rules: ${JSON.stringify(Object.fromEntries(DISABLED_RULES.map((r) => [r.rule, { enabled: false }])))},
      });
      const sectionOf = (el, target) => {
        let node = el;
        const firstTarget = Array.isArray(target?.[0]) ? target[0][0] : target?.[0];
        if (!node && typeof firstTarget === "string") {
          try {
            node = document.querySelector(firstTarget);
          } catch {}
        }
        while (node) {
          const sec = node.closest?.("[data-design-section]")?.getAttribute("data-design-section");
          if (sec) return sec;
          const root = node.getRootNode?.();
          if (root && root !== node && root.host) {
            node = root.host;
          } else {
            node = node.ownerDocument?.defaultView?.frameElement ?? null;
          }
        }
        return "page";
      };
      const counts = Object.fromEntries(
        ["page", ...sections].map((section) => [
          section,
          { contrastChecked: 0, contrastIncomplete: 0 },
        ]),
      );
      for (const kind of ["violations", "passes", "incomplete"]) {
        for (const rule of result[kind]) {
          if (rule.id !== "color-contrast") continue;
          for (const node of rule.nodes) {
            const section = sectionOf(node.element, node.target);
            const bucket =
              counts[section] ?? (counts[section] = { contrastChecked: 0, contrastIncomplete: 0 });
            if (kind === "incomplete") bucket.contrastIncomplete++;
            else bucket.contrastChecked++;
          }
        }
      }
      const violations = [];
      for (const v of result.violations) {
        if (!impacts.includes(v.impact)) continue;
        for (const n of v.nodes) {
          if (exclusions.some((x) => x.rule === v.id && n.element?.closest(x.selector))) continue;
          violations.push({
            scope: sectionOf(n.element, n.target),
            rule: v.id,
            impact: v.impact,
            target: n.target.join(" "),
            summary: (n.any[0] || n.all[0] || n.none[0])?.message ?? n.failureSummary,
            html: n.html.slice(0, 200),
          });
        }
      }
      return { violations, counts };
    },
    inks(checks, scope) {
      const failures = [];
      let checked = 0;
      for (const check of checks) {
        const nodes = [];
        for (const root of document.querySelectorAll(scope)) {
          if (check.selector === "*") {
            nodes.push(root, ...root.querySelectorAll("*"));
          } else {
            if (root.matches(check.selector)) nodes.push(root);
            nodes.push(...root.querySelectorAll(check.selector));
          }
        }
        for (const el of nodes) {
          const cs = getComputedStyle(el);
          const box =
            cs.display === "contents"
              ? el.parentElement?.getBoundingClientRect()
              : el.getBoundingClientRect();
          if (!box || !box.width || !box.height || cs.visibility === "hidden") continue;
          const op = opacity(el);
          if (op === 0) continue;
          let min = check.min;
          if (check.kind === "filled-text" || check.kind === "state-text") {
            const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
            if (!text || op < 1) continue;
            if (el.closest(":disabled, [aria-disabled='true'], [aria-hidden='true']")) continue;
            if (check.kind === "filled-text") {
              const own = parse(cs.backgroundColor);
              if (!own || own[3] === 0) continue;
            }
            const size = parseFloat(cs.fontSize);
            if (size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700)) min = 3;
          }
          const paint =
            check.kind === "fill"
              ? cs.backgroundColor
              : check.kind === "icon" && cs.stroke !== "none"
                ? cs.stroke
                : check.kind === "icon"
                  ? cs.fill
                  : cs.color;
          const color = parse(paint) || parse(cs.color);
          if (!color) continue;
          checked++;
          const bg = check.kind === "fill" ? backdrop(el.parentElement) : backdrop(el);
          const fg = over([color[0], color[1], color[2], color[3] * op], bg);
          const cr = ratio(fg, bg);
          if (cr < min)
            failures.push({ check: check.name, target: describe(el), text: el.textContent.trim().slice(0, 40), ratio: Number(cr.toFixed(2)), min, opacity: Number(op.toFixed(2)) });
        }
      }
      return { failures, checked };
    },
  };
})();
`;

async function applyEmulatedMedia(cdp, options = {}) {
  const { highContrast = false, reducedTransparency = false } = options;
  const features = [{ name: "prefers-reduced-motion", value: "reduce" }];
  if (highContrast) features.push({ name: "prefers-contrast", value: "more" });
  if (reducedTransparency) {
    features.push({ name: "prefers-reduced-transparency", value: "reduce" });
  }
  await cdp.send("Emulation.setEmulatedMedia", { features });
}

async function verifyEnvironment(page, options = {}) {
  const { surface = "slate", highContrast = false, reducedTransparency = false } = options;
  const env = await page.evaluate(() => ({
    surface: document.documentElement.dataset.surface ?? "slate",
    highContrast: window.matchMedia("(prefers-contrast: more)").matches,
    reducedTransparency: window.matchMedia("(prefers-reduced-transparency: reduce)").matches,
  }));
  if (env.surface !== surface) {
    throw new Error(`check-a11y: expected surface "${surface}", got "${env.surface}"`);
  }
  if (env.highContrast !== highContrast) {
    throw new Error(
      `check-a11y: expected prefers-contrast=${highContrast}, got ${env.highContrast}`,
    );
  }
  if (env.reducedTransparency !== reducedTransparency) {
    throw new Error(
      `check-a11y: expected prefers-reduced-transparency=${reducedTransparency}, got ${env.reducedTransparency}`,
    );
  }
}

async function openGallery(
  browser,
  origin,
  viewport,
  reportRing,
  options = {},
  sections = null,
  mode = null,
) {
  const { surface = "slate" } = options;
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.mobile,
    hasTouch: viewport.mobile,
    reducedMotion: "reduce",
  });
  try {
    if (viewport.mobile) {
      await context.addInitScript(() =>
        Object.defineProperty(navigator, "maxTouchPoints", { get: () => 5 }),
      );
    }
    const page = await context.newPage();
    await page.exposeFunction("__renReportDoubleRing", reportRing);
    await page.addInitScript(installFocusRingGuard);
    const cdp = await context.newCDPSession(page);
    await applyEmulatedMedia(cdp, options);
    const params = new URLSearchParams();
    if (surface === "amoled") params.set("surface", "amoled");
    if (mode === "Stress") params.set("copy", "stress");
    if (sections?.length) params.set("only", sections.join(","));
    const extra = params.toString();
    await page.goto(`${origin}/?design${extra ? `&${extra}` : ""}`);
    await page.waitForSelector("[data-design-section]", { state: "attached" });
    await verifyEnvironment(page, options);
    await page.evaluate(AXE_SOURCE);
    await page.evaluate(PAGE_HELPERS);
    return { page, cdp };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function switchSweep(page, cdp, call, options = {}) {
  const { surface = "slate" } = options;
  const currentSurface = await page.evaluate(
    () => document.documentElement.dataset.surface ?? "slate",
  );
  if (currentSurface !== surface) {
    await call("click", surface === "amoled" ? "Black" : "Slate");
    await page.waitForFunction(
      (expected) => (document.documentElement.dataset.surface ?? "slate") === expected,
      surface,
    );
  }
  await applyEmulatedMedia(cdp, options);
  await call("frame");
  await verifyEnvironment(page, options);
}

async function runSweep(browser, origin, task) {
  const { viewport, sections, entries } = task;
  const expectedSections = sections?.length ?? SECTIONS.length;
  const runs = [];
  const violations = [];
  const inkFailures = [];
  const coverage = [];
  let activeMeta = { viewport: entries[0].label, state: task.name };
  const { page, cdp } = await openGallery(
    browser,
    origin,
    viewport,
    (failure) => {
      violations.push({
        viewport: activeMeta.viewport,
        state: activeMeta.state,
        rule: "double-focus-ring",
        impact: "serious",
        ...failure,
      });
    },
    entries[0].sweep,
    sections,
    entries[0].mode ?? null,
  );
  const call = (method, ...args) =>
    page.evaluate(([name, params]) => window.__a11y[name](...params), [method, args]);
  let currentHeight = viewport.height;
  const resize = async (height) => {
    if (height === currentHeight) return;
    currentHeight = height;
    await page.setViewportSize({ width: viewport.width, height });
  };

  const runAxe = async (label, state, scope, context) => {
    const { violations: found, ...counts } = await call("axe", context, EXCLUSIONS, FAIL_IMPACTS);
    for (const v of found)
      for (const node of v.nodes)
        violations.push({
          viewport: label,
          state,
          scope,
          rule: v.id,
          impact: v.impact,
          ...node,
        });
    return counts;
  };

  const runInks = async (label, state, scope, checks = INK_CHECKS) => {
    const { failures, checked } = await call("inks", checks, scope);
    for (const failure of failures) inkFailures.push({ viewport: label, state, ...failure });
    return checked;
  };

  const runSurface = async (label, state, section, selector) => {
    const counts = await runAxe(label, state, section, { include: [[selector]] });
    const inks = await runInks(label, state, selector);
    coverage.push({ viewport: label, state, section, ...counts, inks, overlay: true });
    runs.push({ viewport: label, state });
  };

  const runFullPage = async (label, state) => {
    for (let i = 0; i < 4; i++) {
      const next = Math.max(viewport.height, await call("stageHeight"));
      if (next <= currentHeight) break;
      await resize(next);
      await call("ready", expectedSections);
    }
    const full = await call("axeFullPage", SECTIONS, EXCLUSIONS, FAIL_IMPACTS);
    for (const v of full.violations) violations.push({ viewport: label, state, ...v });
    for (const section of SECTIONS) {
      coverage.push({ viewport: label, state, section, ...full.counts[section] });
    }
    coverage.push({
      viewport: label,
      state,
      section: "inks",
      contrastChecked: await runInks(label, state, "body"),
    });
    const focused = await page.evaluate(() => {
      let count = 0;
      for (const el of document.querySelectorAll(
        "[data-design-section] :is(input, textarea, select):enabled",
      )) {
        el.focus({ preventScroll: true });
        if (el.matches(":focus-visible")) count++;
      }
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      return count;
    });
    if (!focused) throw new Error(`check-a11y: no focus-visible fields in ${label}`);
    runs.push({ viewport: label, state, height: currentHeight, focused });
  };

  const runInteractiveStates = async (label, checks) => {
    for (const item of checks) {
      activeMeta = { viewport: label, state: item.name };
      const point = await call("point", item.target);
      let counts = { contrastChecked: 0, contrastIncomplete: 0 };
      let inks = 0;
      if (point) {
        if (item.mode === "hover" || item.mode === "active") {
          await page.mouse.move(point.x, point.y);
          if (item.mode === "active") {
            await page.mouse.down();
          }
          await call("settleState", item.target);
        }
        counts = await runAxe(label, item.name, item.mode, { include: [[item.target]] });
        inks = await runInks(label, item.name, item.target, STATE_INK_CHECKS);
        if (item.mode === "active") {
          await page.mouse.move(0, 0);
          await page.mouse.up();
        } else if (item.mode === "hover") {
          await page.mouse.move(0, 0);
        }
      }
      coverage.push({
        viewport: label,
        state: item.name,
        section: `state:${item.mode}`,
        ...counts,
        inks,
        stateCheck: true,
      });
      runs.push({ viewport: label, state: item.name });
    }
  };

  try {
    await call("ready", expectedSections);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      activeMeta = { viewport: entry.label, state: entry.mode?.toLowerCase() ?? task.kind };
      if (i > 0) await switchSweep(page, cdp, call, entry.sweep);
      if (task.kind === "page") {
        const wantStress = entry.mode === "Stress";
        const isStress = await page.evaluate(
          () => document.querySelector("[data-stress]") !== null,
        );
        if (isStress !== wantStress) {
          throw new Error(`check-a11y: expected stress=${wantStress}, got ${isStress}`);
        }
        await runFullPage(entry.label, entry.mode.toLowerCase());
      } else if (task.kind === "states") {
        await runInteractiveStates(entry.label, entry.checks);
      } else if (task.kind === "interactions") {
        for (const interaction of entry.checks) {
          activeMeta = { viewport: entry.label, state: interaction.name };
          for (const step of interaction.steps) {
            if (typeof step === "string") await call("click", step);
            else await call("click", step.target, step.block);
          }
          await call("waitFor", interaction.ready);
          if (!interaction.overlay) {
            const needed = Math.max(viewport.height, await call("scopeHeight", interaction.scope));
            await resize(needed);
            await call("scrollScope", interaction.scope);
            await call("frame");
          }
          await runSurface(entry.label, interaction.name, "interaction", interaction.scope);
          await resize(viewport.height);
          if (interaction.overlay) await call("dismiss", interaction.scope);
          for (const step of interaction.reset) await call("click", step);
        }
      } else {
        for (const overlay of entry.checks) {
          activeMeta = { viewport: entry.label, state: overlay.trigger };
          await call("click", overlay.trigger);
          await call("waitFor", overlay.ready ?? overlay.surface);
          await runSurface(entry.label, overlay.trigger, "overlay", overlay.surface);
          await call("dismiss", overlay.surface);
        }
      }
    }
    return { runs, violations, inkFailures, coverage };
  } finally {
    await page.context().close();
  }
}

async function serveGallery({ built, galleryDir }) {
  const shared = { root, configFile: path.join(root, "vite.config.ts"), logLevel: "error" };
  if (!built && !galleryDir) {
    const server = await createServer({
      ...shared,
      server: { host: "127.0.0.1", port: 0, hmr: false },
    });
    await server.listen();
    return { origin: new URL(server.resolvedUrls.local[0]).origin, close: () => server.close() };
  }
  const outDir = galleryDir ?? mkdtempSync(path.join(tmpdir(), "ren-gallery-"));
  const removeBuild = () => {
    if (!galleryDir) rmSync(outDir, { recursive: true, force: true });
  };
  try {
    if (!galleryDir) await build({ ...shared, mode: "gallery", build: { outDir } });
    const server = await preview({
      ...shared,
      build: { outDir },
      preview: { host: "127.0.0.1", port: 0, proxy: {} },
    });
    return {
      origin: new URL(server.resolvedUrls.local[0]).origin,
      close: () => server.close().finally(removeBuild),
    };
  } catch (error) {
    removeBuild();
    throw error;
  }
}

function selectViewports(raw) {
  if (!raw) return VIEWPORTS;
  const names = raw
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (!names.length) return VIEWPORTS;
  const byName = new Map(VIEWPORTS.map((viewport) => [viewport.name, viewport]));
  const unknown = names.filter((name) => !byName.has(name));
  if (unknown.length) {
    throw new Error(
      `check-a11y: unknown --viewport "${unknown.join(", ")}" (expected: ${VIEWPORTS.map((v) => v.name).join(", ")})`,
    );
  }
  const selected = [];
  for (const name of new Set(names)) {
    const viewport = byName.get(name);
    if (viewport) selected.push(viewport);
  }
  return selected;
}

export function parseShard(raw) {
  if (raw === undefined) return null;
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(raw.trim());
  if (!match) {
    throw new Error(
      `check-a11y: invalid --shard "${raw}" (expected "<index>/<total>", e.g. "1/3")`,
    );
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index > total) {
    throw new Error(`check-a11y: invalid --shard "${raw}" (index ${index} exceeds total ${total})`);
  }
  return { index, total };
}

export function parseConcurrency(raw) {
  if (raw === undefined) return DEFAULT_CONCURRENCY;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new Error(`check-a11y: invalid --concurrency "${raw}" (expected a positive integer)`);
  }
  return Number(trimmed);
}

export function parseA11yArgs(argv) {
  const { values } = parseArgs({
    args: cliArgs(argv),
    options: {
      json: { type: "string" },
      built: { type: "boolean", default: false },
      "gallery-dir": { type: "string" },
      viewport: { type: "string" },
      shard: { type: "string" },
      concurrency: { type: "string" },
    },
  });
  return {
    json: values.json,
    built: values.built,
    galleryDir: values["gallery-dir"] ? path.resolve(values["gallery-dir"]) : undefined,
    viewports: selectViewports(values.viewport),
    shard: parseShard(values.shard),
    concurrency: parseConcurrency(values.concurrency),
  };
}

export function buildTaskPlan(viewports) {
  const tasks = [];
  const [blackSweep, ...otherSweeps] = PREFERENCE_SWEEPS;
  for (const viewport of viewports) {
    if (viewport.mobile) {
      tasks.push(
        ...COPY_MODES.map((mode) => ({
          name: `${viewport.name}:${mode}`,
          kind: "page",
          viewport,
          sections: null,
          entries: [{ label: viewport.name, mode }],
          weight: mode === "Normal" ? 5 : 4,
        })),
        {
          name: `${viewport.name}:interactions`,
          kind: "interactions",
          viewport,
          sections: INTERACTION_SECTIONS,
          entries: [{ label: viewport.name, checks: INTERACTIONS }],
          weight: 3,
        },
        {
          name: `${viewport.name}:overlays`,
          kind: "overlays",
          viewport,
          sections: OVERLAY_SECTIONS,
          entries: [{ label: viewport.name, checks: OVERLAYS }],
          weight: 6,
        },
      );
      continue;
    }

    const sweepEntry = (sweep, extra) => ({
      label: `${viewport.name}:${sweep.name}`,
      sweep,
      ...extra,
    });
    const interactiveEntries = [
      { label: viewport.name, checks: INTERACTIVE_STATES },
      ...PREFERENCE_SWEEPS.filter((sweep) => sweep.interactive).map((sweep) =>
        sweepEntry(sweep, { checks: INTERACTIVE_STATES }),
      ),
    ];

    tasks.push(
      ...COPY_MODES.map((mode) => ({
        name: `${viewport.name}:${mode}`,
        kind: "page",
        viewport,
        sections: null,
        entries: [{ label: viewport.name, mode }],
        weight: 5,
      })),
      ...PREFERENCE_SWEEPS.map((sweep) => ({
        name: `${viewport.name}:${sweep.name}:${COPY_MODES[0]}`,
        kind: "page",
        viewport,
        sections: null,
        entries: [sweepEntry(sweep, { mode: COPY_MODES[0] })],
        weight: sweep.name === "black" ? 5 : 4,
      })),
      {
        name: `${viewport.name}:states`,
        kind: "states",
        viewport,
        sections: STATES_SECTIONS,
        entries: interactiveEntries,
        weight: 7,
      },
      {
        name: `${viewport.name}:overlays:default`,
        kind: "overlays",
        viewport,
        sections: OVERLAY_SECTIONS,
        entries: [
          { label: viewport.name, checks: OVERLAYS },
          sweepEntry(blackSweep, { checks: blackSweep.overlays }),
        ],
        weight: 11,
      },
      {
        name: `${viewport.name}:overlays:prefs`,
        kind: "overlays",
        viewport,
        sections: OVERLAY_SECTIONS,
        entries: otherSweeps.map((sweep) => sweepEntry(sweep, { checks: sweep.overlays })),
        weight: 11,
      },
      {
        name: `${viewport.name}:interactions`,
        kind: "interactions",
        viewport,
        sections: INTERACTION_SECTIONS,
        entries: [{ label: viewport.name, checks: INTERACTIONS }],
        weight: 3,
      },
    );
  }
  return tasks;
}

export function selectShardTasks(tasks, shard) {
  if (!shard) return tasks;
  if (shard.total > tasks.length) {
    throw new Error(
      `check-a11y: --shard ${shard.index}/${shard.total} exceeds available task count (${tasks.length})`,
    );
  }
  const buckets = Array.from({ length: shard.total }, () => ({ weight: 0, entries: [] }));
  const ranked = tasks
    .map((task, order) => ({ task, order }))
    .sort((a, b) => {
      if (b.task.weight !== a.task.weight) return b.task.weight - a.task.weight;
      return a.order - b.order;
    });
  for (const entry of ranked) {
    let lightest = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].weight < lightest.weight) lightest = buckets[i];
    }
    lightest.weight += entry.task.weight;
    lightest.entries.push(entry);
  }
  return buckets[shard.index - 1].entries
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.task);
}

export async function runWithConcurrency(items, concurrency, workerFn, options = {}) {
  const { isExclusive } = options;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = Array.from({ length: items.length });
  const pending = items.map((item, index) => ({
    item,
    index,
    exclusive: isExclusive ? Boolean(isExclusive(item)) : false,
  }));
  let exclusiveInFlight = false;
  let aborted = false;
  const takeNext = () => {
    const pos = pending.findIndex((entry) => !entry.exclusive || !exclusiveInFlight);
    if (pos === -1) return null;
    const [entry] = pending.splice(pos, 1);
    if (entry.exclusive) exclusiveInFlight = true;
    return entry;
  };
  const worker = async (workerIndex) => {
    while (!aborted) {
      const next = takeNext();
      if (!next) return;
      try {
        results[next.index] = await workerFn(next.item, next.index, workerIndex);
      } catch (error) {
        aborted = true;
        throw error;
      } finally {
        if (next.exclusive) exclusiveInFlight = false;
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, (_unused, workerIndex) => worker(workerIndex)));
  return results;
}

async function main() {
  const args = parseA11yArgs(process.argv.slice(2));
  const tasks = selectShardTasks(buildTaskPlan(args.viewports), args.shard);
  const workerCount = Math.max(1, Math.min(args.concurrency, tasks.length));
  const executablePath = process.env.CHROME_PATH;
  const launchBrowser = () =>
    chromium.launch({
      ...(executablePath ? { executablePath } : { channel: "chrome" }),
      chromiumSandbox: !process.env.CI,
      ...(process.env.CI && process.platform === "linux"
        ? { args: ["--disable-dev-shm-usage", "--disable-gpu"] }
        : {}),
    });
  const report = { runs: [], violations: [], inkFailures: [], coverage: [] };
  const browsers = [];
  let gallery;
  try {
    const [launched, served] = await Promise.all([
      Promise.allSettled(Array.from({ length: workerCount }, launchBrowser)),
      serveGallery(args),
    ]);
    gallery = served;
    for (const outcome of launched) {
      if (outcome.status === "fulfilled") browsers.push(outcome.value);
    }
    const failedLaunch = launched.find((outcome) => outcome.status === "rejected");
    if (failedLaunch) throw failedLaunch.reason;
    const { origin } = gallery;
    const results = await runWithConcurrency(
      tasks,
      workerCount,
      async (task, _index, workerIndex) => {
        console.time(task.name);
        const result = await runSweep(browsers[workerIndex], origin, task);
        console.timeEnd(task.name);
        return result;
      },
      { isExclusive: (task) => task.kind === "page" },
    );
    for (const key of Object.keys(report)) report[key] = results.flatMap((result) => result[key]);
  } finally {
    await Promise.allSettled(browsers.map((browser) => browser.close()));
    await gallery?.close();
  }

  const blind = report.coverage.filter((c) =>
    c.stateCheck
      ? c.inks === 0
      : c.overlay
        ? c.contrastChecked + c.contrastIncomplete + c.inks === 0
        : c.contrastChecked === 0,
  );
  if (args.json) writeFileSync(args.json, `${JSON.stringify(report, null, 2)}\n`);

  const groups = new Map();
  for (const v of report.violations) {
    const key = `${v.rule}|${v.target}|${v.summary}`;
    const group = groups.get(key) ?? { ...v, seen: [] };
    group.seen.push(`${v.viewport}/${v.state}`);
    groups.set(key, group);
  }
  for (const g of groups.values())
    console.error(
      `✗ ${g.rule} (${g.impact}) ${g.target}\n    ${g.summary}\n    in ${[...new Set(g.seen)].join(", ")}`,
    );
  const inkGroups = new Map();
  for (const f of report.inkFailures) {
    const key = `${f.check}|${f.target}|${f.ratio}`;
    const group = inkGroups.get(key) ?? { ...f, seen: new Set() };
    group.seen.add(`${f.viewport}/${f.state}`);
    inkGroups.set(key, group);
  }
  for (const f of inkGroups.values())
    console.error(
      `✗ ink-contrast ${f.check} ${f.target}: ${f.ratio}:1 < ${f.min}:1 at opacity ${f.opacity}\n    in ${[...f.seen].join(", ")}`,
    );
  for (const b of blind)
    console.error(`✗ coverage: no contrast checks ran in ${b.section} (${b.viewport}/${b.state})`);

  const byRule = {};
  for (const g of groups.values()) byRule[g.rule] = (byRule[g.rule] ?? 0) + 1;
  if (inkGroups.size) byRule["ink-contrast"] = inkGroups.size;
  const failed = groups.size + inkGroups.size + blind.length;
  const checked = report.coverage.reduce((n, c) => n + c.contrastChecked, 0);
  const incomplete = report.coverage.reduce((n, c) => n + (c.contrastIncomplete ?? 0), 0);
  const shardSuffix = args.shard ? ` (shard ${args.shard.index}/${args.shard.total})` : "";
  if (failed) {
    console.error(
      `check-a11y: ${failed} failure(s) ${JSON.stringify(byRule)} across ${report.runs.length} runs${shardSuffix}`,
    );
    process.exit(1);
  }
  console.log(
    `check-a11y: no serious or critical violations across ${report.runs.length} runs${shardSuffix} (${checked} contrast checks, ${incomplete} left incomplete by axe)`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
