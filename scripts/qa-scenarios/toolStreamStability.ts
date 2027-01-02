import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "playwright-core";
import { toolStreamGate, type ToolStreamFrame } from "../sandbox/tool-stream.ts";
import type { QaScenario } from "./types.ts";
import {
  assertScenario,
  isMobileViewport,
  SCENARIO_TIMEOUT,
  selectSidebarThread,
  waitForHidden,
  waitForVisible,
} from "./helpers.ts";

const HEADER = "button[data-disclosure]:not([data-step-key])";

function observeStream(group: Locator) {
  return group.evaluateHandle((root, headerSelector) => {
    const doc = root.ownerDocument;
    const win = doc.defaultView;
    if (!win) throw new Error("Missing defaultView");
    type Target = NonNullable<typeof root.firstElementChild>;
    const seen = new Map<string, Target>();
    const times = new Map<string, number>();
    const failures = new Set<string>();
    let frame = 0;
    const samples = {
      single: 0,
      expanded: 0,
      collapsed: 0,
      liveDot: 0,
      stepTimeAdvances: 0,
      headerTimeAdvances: 0,
    };
    let phase = "single";
    const fail = (reason: string) => {
      failures.add(`${phase}: ${reason}`);
    };
    const track = (key: string, el: Target | null) => {
      if (!el) {
        fail(`missing ${key}`);
        return;
      }
      if (seen.has(key) && seen.get(key) !== el) fail(`replaced ${key}`);
      seen.set(key, el);
    };
    const opaque = (key: string, text: Target | null, button: Target) => {
      if (!text?.textContent) {
        fail(`missing ${key} text`);
        return;
      }
      for (let el: Target | null = text; el; el = el.parentElement) {
        const opacity = Number(win.getComputedStyle(el).opacity);
        if (opacity < 1) fail(`${key} opacity ${opacity}`);
        if (el === button) break;
      }
    };
    const shimmer = (key: string, button: Target) => {
      const window = button.querySelector("[data-shimmer] > [data-shimmer-window]");
      track(`${key} shimmer`, window);
      const time = window?.getAnimations()[0]?.currentTime;
      if (typeof time !== "number") {
        fail(`inactive ${key} shimmer`);
        return;
      }
      const last = times.get(key);
      if (last !== undefined && time < last) fail(`${key} shimmer reset from ${last} to ${time}`);
      if (last !== undefined && time > last) {
        if (key === "header") samples.headerTimeAdvances++;
        else samples.stepTimeAdvances++;
      }
      times.set(key, time);
    };
    const sample = () => {
      if (!root.isConnected) fail("steps group detached");
      if (phase !== "finish") {
        track("live dot", doc.querySelector("[data-thread-row-active] [data-live-dot]"));
        samples.liveDot++;
      }
      const header = root.querySelector(headerSelector);
      const collapsed = header?.getAttribute("aria-expanded") === "false";
      if (header) {
        const body = header.firstElementChild?.firstElementChild ?? null;
        track("header body", body);
        opaque("header", body, header);
        if (body) {
          for (const label of body.querySelectorAll(
            ":scope > span:first-child, [data-shimmer] > span:first-child",
          ))
            opaque("header label", label, header);
        }
        if (collapsed || root.querySelector('[data-slot-status="running"]'))
          shimmer("header", header);
      } else if (seen.has("header body")) fail("header disappeared");

      if (collapsed) {
        samples.collapsed++;
        for (const key of seen.keys()) if (key.startsWith("step ")) seen.delete(key);
        for (const key of times.keys()) if (key.startsWith("step ")) times.delete(key);
      } else {
        if (header) samples.expanded++;
        else samples.single++;
        for (const button of root.querySelectorAll("button[data-step-key]")) {
          const key = `step ${button.getAttribute("data-step-key")}`;
          track(key, button);
          opaque(
            key,
            button.querySelector("[data-slot-status] + span > span:first-child > span"),
            button,
          );
          if (button.querySelector('[data-slot-status="running"]')) shimmer(key, button);
          else seen.delete(`${key} shimmer`);
        }
        for (const [key, node] of seen)
          if (key.startsWith("step ") && !node.isConnected) fail(`detached ${key}`);
      }
      frame = win.requestAnimationFrame(sample);
    };
    sample();
    return {
      async checkpoint(next?: string) {
        await new Promise<void>((resolve) =>
          win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
        );
        if (failures.size) throw new Error([...failures].join("\n"));
        if (next) phase = next;
      },
      stop() {
        win.cancelAnimationFrame(frame);
        if (phase === "finish") {
          for (const [metric, count] of Object.entries(samples))
            if (!count) fail(`no samples for ${metric}`);
        }
        return { samples, failures: [...failures] };
      },
    };
  }, HEADER);
}

async function checkStepFollowing(step: Locator) {
  const result = await step.evaluate(async (button) => {
    const win = button.ownerDocument.defaultView;
    const content = button.parentElement?.parentElement;
    const list = content?.parentElement;
    if (!win || !content || !list) throw new Error("Missing step list DOM ancestors");
    const paint = () =>
      new Promise<void>((resolve) =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
      );
    const gap = () => list.scrollHeight - list.clientHeight - list.scrollTop;
    const extra = button.ownerDocument.createElement("div");
    let height = 500;
    const grow = () => {
      height += 24;
      extra.style.height = `${height}px`;
    };
    extra.style.height = `${height}px`;
    content.append(extra);
    try {
      list.scrollTop = list.scrollHeight;
      await paint();
      list.addEventListener("scroll", grow, { capture: true, once: true });
      grow();
      await paint();
      await paint();
      list.removeEventListener("scroll", grow, true);
      const followed = gap();
      const grew = height === 548;
      list.scrollTop -= 100;
      await paint();
      const reading = list.scrollTop;
      grow();
      await paint();
      const drift = list.scrollTop - reading;
      list.scrollTop = list.scrollHeight;
      await paint();
      grow();
      await paint();
      return { grew, followed, drift, resumed: gap() };
    } finally {
      extra.remove();
      await paint();
    }
  });
  assertScenario(result.grew, "missing queued step scroll");
  assertScenario(
    Math.abs(result.followed) <= 2,
    `lost step follow after queued scroll: ${result.followed}px`,
  );
  assertScenario(Math.abs(result.drift) <= 2, `step reading position moved: ${result.drift}px`);
  assertScenario(Math.abs(result.resumed) <= 2, `step follow did not resume: ${result.resumed}px`);
}

export const toolStreamStabilityScenario: QaScenario = {
  name: "tool-stream-stability",
  description:
    "Keep live tool rows, running counts, shimmer animations and the working dot stable across expanded and collapsed updates",
  preset: "default",
  async run({ page, name, viewport, sandbox, outDir }) {
    assertScenario(sandbox, "tool stream requires the isolated sandbox");
    const main = page.locator("main");
    await selectSidebarThread(page, isMobileViewport(viewport), "Stream cache latency");
    await waitForVisible(main.getByText("Replaced the per-token array copy"));
    await main.locator("textarea").first().fill(`tool stream stability ${name}`);
    await page.getByRole("button", { name: /^Send/ }).first().click();
    const group = main.locator("[data-steps-group]").last();
    const step = (tool: string) => group.locator(`button[data-step-key="call:${name}-${tool}"]`);
    const shell = step("shell");
    const edit = step("edit");
    const header = group.locator(HEADER);
    const running = (count: number) =>
      waitForVisible(header.locator("[data-shimmer]").filter({ hasText: `${count} running` }));
    const details = async (chunk: number) => {
      await waitForVisible(group.getByText(`Passed sample ${chunk}`, { exact: false }).last());
      await waitForVisible(
        group.locator('[data-kind="add"]').filter({ hasText: `const limit = ${20 + chunk};` }),
      );
    };
    await waitForVisible(shell.locator('[data-slot-status="running"]'));
    await waitForVisible(page.locator("[data-thread-row-active] [data-live-dot]"));
    assertScenario(
      (await group.getAttribute("data-single-step")) !== null,
      "expected a single tool",
    );
    const probe = await observeStream(group);
    const advance = async (stage: ToolStreamFrame) => {
      await probe.evaluate((watch, next) => watch.checkpoint(next), stage);
      await writeFile(toolStreamGate(sandbox.stateDir, name, stage), "");
    };
    try {
      await shell.click();
      await waitForVisible(group.getByText("Passed sample 0"));
      await advance("parallel");
      await running(2);
      await waitForVisible(edit.locator('[data-slot-status="running"]'));
      await edit.click();
      await details(0);
      assertScenario(
        (await group
          .locator('button[data-step-key][aria-expanded="true"] [data-tooltip]')
          .count()) === 0,
        "expanded tool still offers a tooltip",
      );
      await advance("first");
      await details(1);
      await advance("second");
      await details(2);
      await checkStepFollowing(shell);
      await header.click();
      await shell.waitFor({ state: "detached", timeout: SCENARIO_TIMEOUT });
      await advance("collapsed");
      await running(3);
      await advance("readDone");
      await running(2);
      await header.click();
      await details(4);
      await waitForVisible(step("read").locator('[data-slot-status="completed"]'));
      await advance("editDone");
      await running(1);
      await waitForVisible(edit.locator('[data-slot-status="completed"]'));
      await advance("shellDone");
      await waitForVisible(group.getByText("Passed sample 5", { exact: false }).last());
      await waitForVisible(shell.locator('[data-slot-status="completed"]'));
      await waitForHidden(header.locator("[data-shimmer-window]"));
      await advance("finish");
      await waitForVisible(main.getByText(`Finished tool stream ${name}.`));
      await waitForHidden(page.getByRole("button", { name: "Stop thread" }));
      await probe.evaluate((watch) => watch.checkpoint());
    } finally {
      const result = await probe.evaluate((watch) => watch.stop());
      await probe.dispose();
      await writeFile(
        path.join(outDir, `tool-stream-stability-${name}.json`),
        JSON.stringify(result, null, 2),
      );
      assertScenario(!result.failures.length, result.failures.join("\n"));
    }
  },
};
