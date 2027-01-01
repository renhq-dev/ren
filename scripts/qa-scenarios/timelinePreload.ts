import { writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator } from "playwright-core";
import {
  assertScenario,
  isMobileViewport,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";
import type { QaScenario } from "./types.ts";

function observeReveal(scroll: Locator, local: boolean, broken: boolean) {
  return scroll.evaluateHandle(
    (el, { local, broken }) => {
      const column = el.firstElementChild!;
      const win = el.ownerDocument.defaultView!;
      const frames: { top: number; max: number; visual: number; workflow: number }[] = [];
      const height = (selector: string) =>
        column.querySelector(selector)?.getBoundingClientRect().height ?? 0;
      const marker = local ? "Local worktree changes" : "Remote visual hosted";
      let raf = 0;
      const sample = () => {
        if (!column.textContent.includes(marker) || win.getComputedStyle(column).opacity === "0")
          return;
        frames.push({
          top: el.scrollTop,
          max: el.scrollHeight - el.clientHeight,
          visual: height(broken ? '[role="status"]:has(button)' : '[role="figure"]'),
          workflow: height("[data-workflow-launch]"),
        });
      };
      const tick = () => {
        sample();
        raf = win.requestAnimationFrame(tick);
      };
      const observer = new win.ResizeObserver(sample);
      observer.observe(column);
      tick();
      return () => {
        win.cancelAnimationFrame(raf);
        observer.disconnect();
        return frames;
      };
    },
    { local, broken },
  );
}

export const timelinePreloadScenario: QaScenario = {
  name: "timeline-preload",
  description:
    "Sample first paint, revisit and late peer reads for broken visuals, workflow rows and remote figures",
  preset: "multi-host",
  async run({ page, viewport, name, outDir, sandbox }) {
    assertScenario(sandbox?.hosts.buildbox, "expected an isolated online peer");
    await page.emulateMedia({ reducedMotion: "reduce" });
    const scroll = page.locator("main [data-timeline-scroll]").first();
    const select = (title: string) => selectSidebarThread(page, isMobileViewport(viewport), title);
    const away = async () => {
      await select("Buildbox queue jitter fix");
      await waitForVisible(scroll.getByText("Added jitter support"));
    };
    let reads = 0;
    let workflowLoads = 0;
    let slow = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.routeWebSocket(/\/ws(?:\?.*)?$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage(async (message) => {
        if (message.includes("file_explorer_request") && message.includes("remote-queue-")) {
          reads++;
          if (slow) await gate;
          else await delay(100);
        }
        server.send(message);
      });
    });
    await page.route(/\/WorkflowRow(?:-.*\.js|\.tsx.*)$/, async (route) => {
      workflowLoads++;
      await delay(150);
      await route.continue();
    });
    const cold = async () => {
      await away();
      await page.reload({ waitUntil: "load" });
      await waitForHidden(page.locator("#ren-boot-splash"));
      await waitForVisible(scroll.getByText("Added jitter support"));
    };
    await cold();
    const count = await scroll.evaluateHandle((el) => {
      const win = el.ownerDocument.defaultView!;
      const original = globalThis.fetch;
      let requests = 0;
      globalThis.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, win.location.href);
        if (url.pathname === "/local-visual") {
          requests++;
          if (requests === 1) {
            return new Promise((resolve) => {
              win.setTimeout(() => resolve(new Response(null, { status: 404 })), 100);
            });
          }
          if (requests === 2) {
            return original(input, init).then(async (res) => {
              const text = await res.text();
              const cacheChars = (12 * 1024 * 1024) / 2;
              const padded = text.replace(
                "</body>",
                `<div hidden>${"x".repeat(cacheChars - text.length - 1024)}</div></body>`,
              );
              return new Response(padded, { status: res.status, headers: res.headers });
            });
          }
          if (requests >= 3) {
            return new Promise((resolve, reject) => {
              win.setTimeout(() => {
                void original(input, init).then(resolve, reject);
              }, 160);
            });
          }
        }
        return original(input, init);
      };
      return () => requests;
    });
    const retry = scroll.getByRole("button", { name: "Retry", exact: true });
    const figure = scroll.getByRole("figure", { name: "Buildbox queue telemetry" });
    const check = async (phase: "broken" | "revisit" | "warm" | "evicted" | "peer" | "late") => {
      const local = phase !== "peer" && phase !== "late";
      const probe = await observeReveal(scroll, local, phase === "broken" || phase === "revisit");
      await select(local ? "Local host coordination" : "Buildbox telemetry figure");
      if (phase === "late") {
        await waitForVisible(scroll.getByText("Remote visual hosted"));
        await delay(550);
        assertScenario(
          reads === 2 && !(await figure.count()),
          "expected a single pending peer read after the deadline",
        );
        release();
      }
      const target =
        phase === "warm" || phase === "evicted"
          ? scroll.getByRole("figure", { name: "Local frame latency" })
          : local
            ? retry
            : figure;
      await waitForVisible(target);
      await delay(200);
      const frames = await probe.evaluate((stop) => stop());
      await probe.dispose();
      await writeFile(
        path.join(outDir, `timeline-preload-${name}-${phase}.json`),
        JSON.stringify(frames, null, 2),
      );
      const first = frames.at(0);
      const last = frames.at(-1);
      assertScenario(
        first && last && frames.length > 1 && last.max > 0 && last.visual > 0,
        `missing ${phase} frames`,
      );
      if (local) assertScenario(last.workflow > 0, "missing workflow launch");
      if (phase === "late") assertScenario(first.visual === 0, "slow read blocked reveal");
      let pending = phase === "late";
      for (const [i, frame] of frames.entries()) {
        const detail = `${phase} frame ${i} ${JSON.stringify(frame)}`;
        assertScenario(Math.abs(frame.max - frame.top) <= 1, `off bottom at ${detail}`);
        pending &&= frame.visual === 0;
        const expected = pending ? first : last;
        assertScenario(
          frame.visual === expected.visual &&
            frame.workflow === expected.workflow &&
            frame.max === expected.max,
          `row shifted at ${detail}`,
        );
      }
    };
    await check("broken");
    assertScenario(workflowLoads > 0, "expected a delayed workflow chunk");
    await page.screenshot({ path: path.join(outDir, `timeline-preload-${name}-broken.png`) });
    await away();
    await check("revisit");
    assertScenario(
      (await count.evaluate((get) => get())) === 1,
      "visual fetched again before retry",
    );
    await retry.click();
    await waitForVisible(scroll.getByRole("figure", { name: "Local frame latency" }));
    assertScenario((await count.evaluate((get) => get())) === 2, "expected one explicit retry");
    await away();
    await check("warm");
    assertScenario((await count.evaluate((get) => get())) === 2, "retry result was not cached");
    await check("peer");
    assertScenario(
      reads === 1 && (await count.evaluate((get) => get())) === 2,
      "expected one routed peer read",
    );
    await check("evicted");
    assertScenario(
      (await count.evaluate((get) => get())) === 3,
      "expected evicted visual to refetch before reveal",
    );
    await count.dispose();
    await cold();
    slow = true;
    try {
      await check("late");
    } finally {
      release();
    }
  },
};
