export const DEFAULT_STABILITY_SELECTOR = [
  "main",
  "aside",
  "header",
  "nav",
  "form",
  "h1",
  "h2",
  "h3",
  "section",
  "button",
  "textarea",
  "input",
  "[role='alert']",
  "[role='status']",
  "[role='tablist']",
  "[data-picker-trigger]",
  "[data-composer-slot]",
  "[data-folder-chip]",
  "[data-fork-meta]",
  "[data-timeline-key]",
  "[data-timeline-scroll]",
  "[data-swarm-id]",
  "[data-thread-row]",
  "[data-notice-dismiss]",
].join(",");

export const BOOT_DELAY_CONFIG = {
  fetchRules: [
    { match: "/api/voice-config", delayMs: 220 },
    { match: "/api/remote-access", delayMs: 240 },
    { match: "/api/system", delayMs: 260 },
  ],
  wsRules: [
    { match: "controls", delayMs: 240 },
    { match: "instructions", delayMs: 260 },
    { match: "providers", delayMs: 180 },
    { match: "profiles", delayMs: 220 },
    { match: "config", delayMs: 290 },
    { match: '"watches"', delayMs: 260 },
    { match: '"runs"', delayMs: 260 },
    { match: "ren-workflows", delayMs: 260 },
    { match: "ren-swarm", delayMs: 260 },
    { match: "ren-pr-watch", delayMs: 260 },
  ],
};

export function installDraftRouteInitScript() {
  if (typeof history !== "undefined" && typeof history.replaceState === "function") {
    history.replaceState({ renView: "draft" }, "", location.href);
  }
}

export function installStabilityObserverInitScript(config) {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof requestAnimationFrame !== "function"
  ) {
    return;
  }

  const opts = config && typeof config === "object" ? config : {};
  const selector =
    typeof opts.selector === "string" && opts.selector ? opts.selector : "main, aside, button";
  const thresholdPx =
    typeof opts.thresholdPx === "number" && opts.thresholdPx > 0 ? opts.thresholdPx : 1;
  const inputGraceMs =
    typeof opts.inputGraceMs === "number" && opts.inputGraceMs >= 0 ? opts.inputGraceMs : 500;
  const bootWindowMs =
    typeof opts.bootWindowMs === "number" && opts.bootWindowMs > 0 ? opts.bootWindowMs : 2500;

  const ids = new WeakMap();
  let nextId = 1;
  const getId = (el) => {
    let id = ids.get(el);
    if (!id) {
      id = nextId++;
      ids.set(el, id);
    }
    return id;
  };

  const describeEl = (el) => {
    const tag = el.tagName ? el.tagName.toLowerCase() : "el";
    const aria = el.getAttribute?.("aria-label") || "";
    const picker = el.getAttribute?.("data-picker-trigger") || "";
    const key = el.getAttribute?.("data-timeline-key") || "";
    const txt = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    const parts = [tag];
    if (picker) parts.push(`[data-picker-trigger="${picker}"]`);
    else if (key) parts.push(`[data-timeline-key="${key}"]`);
    if (aria) parts.push(`[aria-label="${aria.slice(0, 40)}"]`);
    else if (txt) parts.push(`("${txt}")`);
    return parts.join("");
  };

  const isIgnored = (el) => {
    if (!el || typeof el.closest !== "function") return true;
    if (el.closest("#ren-boot-splash")) return true;
    if (el.closest("[data-arrive]")) return true;
    if (el.closest("[data-glide]")) return true;
    if (el.closest("[data-glide-divider]")) return true;
    if (el.closest('[data-state="closed"]')) return true;
    if (el.closest('[aria-hidden="true"]')) return true;
    if (el.closest("[inert]")) return true;
    if (el.closest("[data-tooltip-host]")) return true;
    return false;
  };

  const isVisible = (el, rect) => {
    if (rect.width < 0.5 || rect.height < 0.5) return false;
    const vw = window.innerWidth || document.documentElement?.clientWidth || 1;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 1;
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    if (Number.parseFloat(cs.opacity) <= 0.01) return false;
    return true;
  };

  const snapshot = (root) => {
    const map = new Map();
    const scope = root && typeof root.querySelectorAll === "function" ? root : document;
    const nodes = scope.querySelectorAll(selector);
    for (const el of nodes) {
      if (isIgnored(el)) continue;
      const rect = el.getBoundingClientRect();
      if (!isVisible(el, rect)) continue;
      const id = getId(el);
      map.set(id, {
        desc: describeEl(el),
        x: Math.round(rect.left * 10) / 10,
        y: Math.round(rect.top * 10) / 10,
        w: Math.round(rect.width * 10) / 10,
        h: Math.round(rect.height * 10) / 10,
      });
    }
    return map;
  };

  const scoreMove = (prev, cur) => {
    const vw = Math.max(1, window.innerWidth || document.documentElement?.clientWidth || 1);
    const vh = Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 1);
    const dx = Math.abs(cur.x - prev.x);
    const dy = Math.abs(cur.y - prev.y);
    const dw = Math.abs(cur.w - prev.w);
    const dh = Math.abs(cur.h - prev.h);
    const maxDelta = Math.max(dx, dy, dw, dh);
    const distanceFraction = Math.min(1, maxDelta / Math.max(vw, vh));
    const minX = Math.max(0, Math.min(prev.x, cur.x));
    const minY = Math.max(0, Math.min(prev.y, cur.y));
    const maxX = Math.min(vw, Math.max(prev.x + prev.w, cur.x + cur.w));
    const maxY = Math.min(vh, Math.max(prev.y + prev.h, cur.y + cur.h));
    const area = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
    const impactFraction = Math.min(1, area / (vw * vh));
    return impactFraction * distanceFraction;
  };

  const scoreMount = (rect) => {
    const vw = Math.max(1, window.innerWidth || document.documentElement?.clientWidth || 1);
    const vh = Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 1);
    const area = Math.max(0, rect.w) * Math.max(0, rect.h);
    const impactFraction = Math.min(1, area / (vw * vh));
    return Math.max(0.0005, impactFraction * 0.15);
  };

  let lastInputAt = -Infinity;
  const markInput = () => {
    lastInputAt = performance.now();
  };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    document.addEventListener(type, markInput, { capture: true, passive: true });
  }

  const state = {
    bootSyntheticCls: null,
    bootShifts: [],
    bootStartedAt: null,
    splashGoneAt: null,
    hadSplash: false,
    bootComplete: false,
    activeWindow: null,
  };

  let bootPrev = null;
  let rafId = 0;

  const diffSnapshots = (prev, cur, elapsed, postSplash, targetEvents, addScore) => {
    for (const [id, c] of cur) {
      const p = prev.get(id);
      if (!p) {
        const score = scoreMount(c);
        addScore(score);
        if (targetEvents.length < 100) {
          targetEvents.push({
            t: elapsed,
            postSplash,
            kind: "mount",
            desc: c.desc,
            delta: `${c.x},${c.y} ${c.w}x${c.h}`,
            score: Math.round(score * 100_000) / 100_000,
          });
        }
        continue;
      }
      const dx = Math.round((c.x - p.x) * 10) / 10;
      const dy = Math.round((c.y - p.y) * 10) / 10;
      const dw = Math.round((c.w - p.w) * 10) / 10;
      const dh = Math.round((c.h - p.h) * 10) / 10;
      if (
        Math.abs(dx) >= thresholdPx ||
        Math.abs(dy) >= thresholdPx ||
        Math.abs(dw) >= thresholdPx ||
        Math.abs(dh) >= thresholdPx
      ) {
        const score = Math.max(0.0005, scoreMove(p, c));
        addScore(score);
        if (targetEvents.length < 100) {
          targetEvents.push({
            t: elapsed,
            postSplash,
            kind: "shift",
            desc: c.desc,
            delta: `dx=${dx} dy=${dy} dw=${dw} dh=${dh}`,
            score: Math.round(score * 100_000) / 100_000,
          });
        }
      }
    }
    for (const [id, p] of prev) {
      if (cur.has(id)) continue;
      const score = scoreMount(p);
      addScore(score);
      if (targetEvents.length < 100) {
        targetEvents.push({
          t: elapsed,
          postSplash,
          kind: "unmount",
          desc: p.desc,
          delta: `${p.x},${p.y} ${p.w}x${p.h}`,
          score: Math.round(score * 100_000) / 100_000,
        });
      }
    }
  };

  const sampleBoot = () => {
    const now = performance.now();
    const splash = document.querySelector("#ren-boot-splash");
    if (splash) state.hadSplash = true;
    const splashExiting = !splash || splash.hasAttribute("data-exit");
    if (state.hadSplash && !splash && state.splashGoneAt === null) {
      state.splashGoneAt = now;
    }
    if (!splashExiting) {
      return;
    }
    if (state.bootStartedAt === null) {
      if (!state.hadSplash && !document.querySelector("main, aside, [data-design-section]")) {
        return;
      }
      state.bootStartedAt = now;
      bootPrev = snapshot(document);
      return;
    }
    const elapsed = Math.round(now - state.bootStartedAt);
    const cur = snapshot(document);
    if (now - lastInputAt > inputGraceMs && bootPrev) {
      state.bootSyntheticCls ??= 0;
      diffSnapshots(bootPrev, cur, elapsed, !splash, state.bootShifts, (score) => {
        state.bootSyntheticCls += score;
      });
    }
    bootPrev = cur;
    if (elapsed >= bootWindowMs && !splash) {
      state.bootComplete = true;
    }
  };

  const sampleWindow = () => {
    const win = state.activeWindow;
    if (!win) return;
    const now = performance.now();
    const elapsed = Math.round(now - win.startedAt);
    const cur = snapshot(win.root);
    if (win.prev) {
      diffSnapshots(win.prev, cur, elapsed, true, win.events, (score) => {
        win.syntheticCls += score;
      });
    }
    win.prev = cur;
  };

  const tick = () => {
    if (!state.bootComplete) sampleBoot();
    if (state.activeWindow) sampleWindow();
    if (!state.bootComplete || state.activeWindow) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = 0;
    }
  };

  const ensureLoop = () => {
    if (!rafId) rafId = requestAnimationFrame(tick);
  };

  ensureLoop();

  globalThis.__renQaStability = {
    sampleNow() {
      if (!state.bootComplete) sampleBoot();
      if (state.activeWindow) sampleWindow();
    },
    beginWindow(label, windowOpts) {
      const rootSelector = windowOpts && typeof windowOpts.root === "string" ? windowOpts.root : "";
      const root = rootSelector ? document.querySelector(rootSelector) : document;
      state.activeWindow = {
        label: String(label || "window"),
        root: root || document,
        startedAt: performance.now(),
        prev: snapshot(root || document),
        events: [],
        syntheticCls: 0,
      };
      ensureLoop();
    },
    endWindow() {
      const win = state.activeWindow;
      if (!win) return { label: "", syntheticCls: 0, events: [] };
      sampleWindow();
      state.activeWindow = null;
      return {
        label: win.label,
        syntheticCls: win.syntheticCls,
        events: win.events.slice(),
      };
    },
    getReport() {
      if (!state.bootComplete) sampleBoot();
      return {
        syntheticCls: state.bootSyntheticCls,
        bootShifts: state.bootShifts.slice(),
        hadSplash: state.hadSplash,
        bootComplete: state.bootComplete,
      };
    },
  };
}

export function installDelayedRpcInitScript(config) {
  const opts = config && typeof config === "object" ? config : {};
  const wsRules = Array.isArray(opts.wsRules) ? opts.wsRules : [];
  const fetchRules = Array.isArray(opts.fetchRules) ? opts.fetchRules : [];
  const defaultWsDelay = typeof opts.defaultWsDelay === "number" ? opts.defaultWsDelay : 0;

  if (
    fetchRules.length > 0 &&
    typeof window !== "undefined" &&
    typeof window.fetch === "function"
  ) {
    const origFetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const rawUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      let delayMs = 0;
      for (const rule of fetchRules) {
        if (rule && typeof rule.match === "string" && rawUrl.includes(rule.match)) {
          delayMs = Math.max(delayMs, Number(rule.delayMs) || 0);
        }
      }
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return origFetch(...args);
    };
  }

  if (
    (wsRules.length > 0 || defaultWsDelay > 0) &&
    typeof window !== "undefined" &&
    typeof window.WebSocket === "function"
  ) {
    const OrigWS = window.WebSocket;
    window.WebSocket = class DelayedWebSocket extends OrigWS {
      constructor(...args) {
        super(...args);
        const origAdd = this.addEventListener.bind(this);
        const delayFor = (ev) => {
          if (typeof ev.data !== "string") return 0;
          let ms = defaultWsDelay;
          for (const rule of wsRules) {
            if (rule && typeof rule.match === "string" && ev.data.includes(rule.match)) {
              ms = Math.max(ms, Number(rule.delayMs) || 0);
            }
          }
          return ms;
        };
        const wrap = (fn) => (ev) => {
          const ms = delayFor(ev);
          if (ms > 0) setTimeout(() => fn.call(this, ev), ms);
          else fn.call(this, ev);
        };
        this.addEventListener = (type, listener, listenerOpts) => {
          if (type === "message" && typeof listener === "function") {
            return origAdd(type, wrap(listener), listenerOpts);
          }
          return origAdd(type, listener, listenerOpts);
        };
        let userOnMessage = null;
        let wrappedOnMessage = null;
        Object.defineProperty(this, "onmessage", {
          get: () => userOnMessage,
          set: (fn) => {
            if (wrappedOnMessage) {
              this.removeEventListener("message", wrappedOnMessage);
              wrappedOnMessage = null;
            }
            userOnMessage = fn;
            if (typeof fn === "function") {
              wrappedOnMessage = wrap((ev) => fn.call(this, ev));
              origAdd("message", wrappedOnMessage);
            }
          },
        });
      }
    };
  }
}

export function formatStabilityCulprits(events, limit = 5) {
  if (!Array.isArray(events) || events.length === 0) return "";
  const seen = new Set();
  const lines = [];
  for (const ev of events) {
    if (!ev || typeof ev.desc !== "string") continue;
    const key = `${ev.kind}:${ev.desc}:${ev.delta ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`${ev.kind} ${ev.desc} (${ev.delta ?? ""}) @${ev.t ?? 0}ms`);
    if (lines.length >= limit) break;
  }
  return lines.join("; ");
}
