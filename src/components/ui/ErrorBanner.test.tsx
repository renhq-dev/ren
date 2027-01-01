import { createSignal, flush, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { NoticeDismiss } from "./Callout";
import { ImageErrorTile } from "./ImageErrorTile";
import { ErrorBanner } from "./States";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

const banner = () => document.querySelector<HTMLElement>('[role="alert"]');
const buttons = () => [...(banner()?.querySelectorAll("button") ?? [])];
const buttonAt = (index: number) => must(buttons()[index], `button[${index}]`);

describe("ErrorBanner", () => {
  it("dismisses with a × alone when there's no verb to offer", () => {
    const [error, setError] = createSignal<string | null>("Couldn't save the profile.");
    dispose = render(
      () => <ErrorBanner message={error()} onDismiss={() => setError(null)} />,
      document.body,
    );
    expect(
      buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent),
    ).toEqual(["Dismiss"]);
    expect(buttonAt(0).textContent).toBe("");
    buttonAt(0).click();
    flush();
    expect(untrack(error)).toBeNull();
    expect(banner()).toBeNull();
  });

  it("keeps a Retry pill beside a × that hides a load error until it changes or clears", () => {
    const [error, setError] = createSignal<string | null>("Couldn't load usage.");
    const retry = vi.fn();
    dispose = render(
      () => <ErrorBanner message={error()} action="Retry" dismissible onAction={retry} />,
      document.body,
    );
    expect(
      buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent),
    ).toEqual(["Retry", "Dismiss"]);
    buttonAt(0).click();
    expect(retry).toHaveBeenCalledTimes(1);

    buttonAt(1).click();
    flush();
    expect(banner()).toBeNull();
    setError("Couldn't load usage. Timed out.");
    flush();
    expect(banner()?.textContent).toContain("Timed out");

    buttonAt(1).click();
    flush();
    setError(null);
    flush();
    setError("Couldn't load usage. Timed out.");
    flush();
    expect(banner()).not.toBeNull();
  });

  it("shows again for a message it already hid once another message came between", () => {
    const [error, setError] = createSignal<string | null>("Request timed out");
    dispose = render(
      () => <ErrorBanner message={error()} action="Retry" dismissible onAction={() => {}} />,
      document.body,
    );
    buttonAt(1).click();
    flush();
    setError("Not connected");
    flush();
    setError("Request timed out");
    flush();
    expect(banner()?.textContent).toContain("Request timed out");
  });

  it("shows an action failure that reuses a dismissed load error's text", () => {
    const [actionError, setActionError] = createSignal<string | null>(null);
    const loadError = "Request timed out";
    dispose = render(
      () => (
        <ErrorBanner
          message={actionError() ?? loadError}
          action={actionError() ? undefined : "Retry"}
          dismissible
          onAction={() => {}}
          onDismiss={() => actionError() && setActionError(null)}
        />
      ),
      document.body,
    );
    buttonAt(1).click();
    flush();
    expect(banner()).toBeNull();
    setActionError("Request timed out");
    flush();
    expect(banner()?.textContent).toBe("Request timed out");
    expect(
      buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent),
    ).toEqual(["Dismiss"]);
  });

  it("stays put without a × when nothing else could bring Retry back", () => {
    dispose = render(
      () => (
        <ErrorBanner message="Couldn't load earlier messages." action="Retry" onAction={() => {}} />
      ),
      document.body,
    );
    expect(buttons().map((button) => button.textContent)).toEqual(["Retry"]);
  });

  it("keeps Dismiss focused and usable when Retry goes away", () => {
    const [action, setAction] = createSignal<string | undefined>("Retry");
    const retry = vi.fn();
    dispose = render(
      () => <ErrorBanner message="Timed out" action={action()} dismissible onAction={retry} />,
      document.body,
    );
    const dismiss = buttonAt(1);
    dismiss.focus();
    setAction(undefined);
    flush();
    expect(buttons()).toEqual([dismiss]);
    expect(document.activeElement).toBe(dismiss);
    dismiss.click();
    flush();
    expect(banner()).toBeNull();
    expect(retry).not.toHaveBeenCalled();
  });

  it("keeps focus on the action button when a fresh issue object preserves the same message and action", () => {
    const [issue, setIssue] = createSignal<{
      message: string;
      action: "Choose location";
    }>({
      message: "Choose a folder on this host.",
      action: "Choose location",
    });
    const onAction = vi.fn();
    dispose = render(
      () => <ErrorBanner message={issue().message} action={issue().action} onAction={onAction} />,
      document.body,
    );
    const actionBtn = buttonAt(0);
    actionBtn.focus();
    expect(document.activeElement).toBe(actionBtn);

    setIssue({
      message: "Choose a folder on this host.",
      action: "Choose location",
    });
    expect(buttons()[0]).toBe(actionBtn);
    expect(document.activeElement).toBe(actionBtn);
    actionBtn.click();
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("keeps NoticeDismiss tooltip reachable while disabled and blocks clicks via BaseButton", () => {
    const onClick = vi.fn();
    dispose = render(
      () => <NoticeDismiss aria-label="Dismiss error" disabled onClick={onClick} />,
      document.body,
    );
    const dismiss = document.querySelector<HTMLButtonElement>("button")!;
    expect(dismiss.disabled).toBe(false);
    expect(dismiss.getAttribute("aria-disabled")).toBe("true");
    expect(dismiss.getAttribute("data-tooltip")).toBe("Dismiss");
    dismiss.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("hands focus to the nearest focusable control when dismissed while focused", async () => {
    const [error, setError] = createSignal<string | null>("Couldn't save.");
    dispose = render(
      () => (
        <form>
          <ErrorBanner message={error()} onDismiss={() => setError(null)} />
          <input type="text" aria-label="Name" />
        </form>
      ),
      document.body,
    );
    const dismiss = buttonAt(0);
    const input = document.querySelector<HTMLInputElement>("input")!;
    dismiss.focus();
    expect(document.activeElement).toBe(dismiss);
    dismiss.click();
    await Promise.resolve();
    expect(document.activeElement).toBe(input);
  });

  it.each(["tile", "full"] as const)(
    "keeps %s retry focused without a stale action tooltip while retrying",
    (layout) => {
      const [retrying, setRetrying] = createSignal(false);
      const onRetry = vi.fn(() => setRetrying(true));
      dispose = render(
        () => (
          <ImageErrorTile layout={layout} detail="404" retrying={retrying()} onRetry={onRetry} />
        ),
        document.body,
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
});
