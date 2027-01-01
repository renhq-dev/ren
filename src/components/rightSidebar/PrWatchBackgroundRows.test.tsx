import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "../../lib/i18n/messages";
import { defaultCatalogLoader, t } from "../../lib/i18n/runtime";
import { must } from "../../test/assert";
import { targetLabel, watchSummary } from "../../lib/prWatch/prWatchCore";
import type { PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import PrWatchBackgroundRows from "./PrWatchBackgroundRows";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

const row = (number: number, extra: Partial<PrWatchRow> = {}): PrWatchRow => ({
  key: `acme/app#${number}`,
  watchId: "pw_a",
  pr: `https://github.com/acme/app/pull/${number}`,
  url: `https://github.com/acme/app/pull/${number}`,
  repo: "acme/app",
  number,
  title: `PR ${number}`,
  glyph: "open",
  word: "In review",
  danger: false,
  rank: 6,
  summary: ["Wakes on failures", t("rightSidebar.prWatch.summary.quietOnMerge")],
  ...extra,
});

describe("PR watch Background rows", () => {
  it("opens the PR from the row, words its state, and stops only that PR after an armed second press", async () => {
    const stop = vi.fn(async () => undefined);
    const store = { stop, available: () => true } as unknown as PrWatchStore;
    dispose = render(
      () => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, prWatch: () => store }}>
          <PrWatchBackgroundRows
            threadKey="srv_peer:t1"
            rows={[row(10, { word: "test failed", danger: true }), row(4)]}
          />
        </PluginFeaturesContext>
      ),
      document.body,
    );
    const cards = [...document.querySelectorAll("[data-pr-watch-row]")];
    expect(cards.map((card) => card.textContent)).toEqual([
      "PR 10#10test failed",
      "PR 4#4In review",
    ]);
    const firstCard = cards[0];
    if (!firstCard) throw new Error("expected first card");
    const link = firstCard.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://github.com/acme/app/pull/10");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.dataset.tooltip).toBe(t("rightSidebar.prWatch.openTooltip"));
    expect(link.dataset.tooltipDetail?.split("\n")).toEqual(row(10).summary);
    expect(link.dataset.tooltipNoWarm).toBe("true");
    expect(firstCard.querySelector("[class*='bgDetailDanger']")?.textContent).toBe("test failed");
    expect(must(cards[1], "second card").querySelector("[class*='bgDetailDanger']")).toBeNull();
    const button = firstCard.querySelector("button")!;
    expect(button.getAttribute("data-tooltip")).toBe("Stop watching");
    button.click();
    flush();
    expect(stop).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-label")).toBe("Confirm stop watching #10 PR 10");
    expect(button.hasAttribute("data-tooltip")).toBe(false);
    button.click();
    expect(stop).toHaveBeenCalledWith("srv_peer", "pw_a", "https://github.com/acme/app/pull/10");
    await Promise.resolve();
    flush();
    expect(button.getAttribute("aria-label")).toBe("Stop watching #10 PR 10");
  });

  it.each(["en", "es", "de", "fr"] as const)(
    "preserves both built-in watch rules in %s on focus",
    async (locale) => {
      const { catalog } = await defaultCatalogLoader(locale);
      const translator = createTranslator({ locale, catalog });
      const wakeOn = ["checks_finished", "ready_to_merge"];
      if (locale === "de" || locale === "fr") wakeOn.push("merged_or_closed");
      const summary = watchSummary(
        { wakeOn, workflow: null, afterMerge: null, ignore: [] },
        translator,
        targetLabel,
      );
      const watch = row(5, { summary });
      dispose = render(() => <PrWatchBackgroundRows threadKey="t" rows={[watch]} />, document.body);
      const link = document.querySelector("a")!;
      link.focus();
      expect(link.dataset.tooltipDetail?.split("\n")).toEqual(summary);
    },
  );

  it("bounds active rules and removes them on a retained completed link", () => {
    const watch = row(5, { summary: ["x".repeat(1000), "merge", "checks", "ignore"] });
    const [ended, setEnded] = createSignal(new Set<string>());
    dispose = render(
      () => <PrWatchBackgroundRows threadKey="t" rows={[watch]} endedKeys={ended()} />,
      document.body,
    );
    const link = document.querySelector("a")!;
    link.focus();
    const lines = link.dataset.tooltipDetail!.split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]?.length).toBeLessThanOrEqual(80);
    expect(lines[1]).toBe("ignore");
    setEnded(new Set([watch.key]));
    flush();
    expect(document.activeElement).toBe(link);
    expect(link.dataset.tooltip).toBeUndefined();
    expect(link.dataset.tooltipDetail).toBeUndefined();
  });

  it("disarms on peer loss and keeps the watch and its link accessible", () => {
    const stop = vi.fn();
    const [available, setAvailable] = createSignal(true);
    const store = { stop, available } as unknown as PrWatchStore;
    dispose = render(
      () => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, prWatch: () => store }}>
          <PrWatchBackgroundRows threadKey="peer:t" rows={[row(10)]} />
        </PluginFeaturesContext>
      ),
      document.body,
    );
    const button = document.querySelector("button")!;
    button.click();
    flush();
    setAvailable(false);
    flush();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.dataset.tooltip).toBe(t("timeline.workflow.offline"));
    expect(document.querySelector("a")?.href).toBe(row(10).url);
    button.click();
    setAvailable(true);
    flush();
    button.click();
    expect(stop).not.toHaveBeenCalled();
    button.click();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("starts clean on another thread, ignores a second press while stopping, and never shows a late failure", async () => {
    let rejectSecond!: (reason?: unknown) => void;
    const stop = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectSecond = reject;
          }),
      );
    const store = { stop, available: () => true } as unknown as PrWatchStore;
    const [threadKey, setThreadKey] = createSignal("t1");
    dispose = render(
      () => (
        <PluginFeaturesContext value={{ ...defaultPluginFeatures, prWatch: () => store }}>
          <PrWatchBackgroundRows threadKey={threadKey()} rows={[row(10)]} />
        </PluginFeaturesContext>
      ),
      document.body,
    );
    const stopButton = () =>
      document.querySelector<HTMLButtonElement>("[data-pr-watch-row] button")!;
    const press = () => {
      stopButton().click();
      stopButton().click();
    };
    press();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.textContent).toContain("Couldn't stop watching #10.");

    setThreadKey("t2");
    flush();
    expect(document.body.textContent).not.toContain("Couldn't stop watching #10");
    press();
    press();
    flush();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(stopButton().getAttribute("aria-label")).toBe("Stopping #10 PR 10");
    expect([stopButton().getAttribute("aria-disabled"), stopButton().disabled]).toEqual([
      "true",
      false,
    ]);

    setThreadKey("t1");
    flush();
    expect(stopButton().getAttribute("aria-label")).toBe("Stop watching #10 PR 10");
    rejectSecond(new Error("late failure"));
    await Promise.resolve();
    await Promise.resolve();
    expect(document.body.textContent).not.toContain("Couldn't stop watching #10");
  });
});
