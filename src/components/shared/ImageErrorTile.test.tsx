import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { expect, it, onTestFinished, vi } from "vitest";
import { ImageErrorTile } from "./ImageErrorTile";

it.each(["tile", "full"] as const)(
  "keeps %s retry focused without a stale action tooltip while retrying",
  (layout) => {
    const [retrying, setRetrying] = createSignal(false);
    const onRetry = vi.fn(() => setRetrying(true));
    onTestFinished(
      render(
        () => (
          <ImageErrorTile layout={layout} detail="404" retrying={retrying()} onRetry={onRetry} />
        ),
        document.body,
      ),
    );

    const retryBtn = document.querySelector<HTMLButtonElement>("button")!;
    expect(Boolean(retryBtn.dataset.tooltip)).toBe(layout === "tile");
    expect(Boolean(retryBtn.dataset.tooltipDetail)).toBe(layout === "tile");
    retryBtn.focus();
    retryBtn.click();
    flush();
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(retryBtn.disabled).toBe(false);
    expect(retryBtn.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retryBtn);
    expect(retryBtn.dataset.tooltip).toBeUndefined();
    expect(retryBtn.dataset.tooltipDetail).toBeUndefined();

    retryBtn.click();
    flush();
    expect(onRetry).toHaveBeenCalledTimes(1);
  },
);
