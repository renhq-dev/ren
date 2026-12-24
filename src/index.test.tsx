import { lazy, Suspense, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RootErrorBoundary } from "./index";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  host?.remove();
  document.getElementById("ren-boot-splash")?.remove();
  document.getElementById("ren-boot-splash-style")?.remove();
  vi.restoreAllMocks();
});

describe("RootErrorBoundary", () => {
  it("renders a Reload fallback and clears the boot splash on an uncaught render error", () => {
    const splash = document.createElement("div");
    splash.id = "ren-boot-splash";
    const splashStyle = document.createElement("style");
    splashStyle.id = "ren-boot-splash-style";
    document.head.append(splashStyle);
    document.body.append(splash);

    host = document.createElement("div");
    document.body.append(host);

    const onReload = vi.fn();
    function Crash(): JSX.Element {
      throw new Error("render boom");
    }

    dispose = render(
      () => (
        <RootErrorBoundary onReload={onReload}>
          <Crash />
        </RootErrorBoundary>
      ),
      host,
    );

    expect(document.getElementById("ren-boot-splash")).toBeNull();
    expect(document.getElementById("ren-boot-splash-style")).toBeNull();
    const alert = host.querySelector<HTMLElement>('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Something went wrong");
    const reload = alert?.querySelector<HTMLButtonElement>("button");
    expect(reload?.textContent).toBe("Reload");
    reload?.click();
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it("catches a rejected lazy chunk inside Suspense", async () => {
    host = document.createElement("div");
    document.body.append(host);

    const onReload = vi.fn();
    const BrokenScreen = lazy(() => Promise.reject(new Error("chunk 404")));

    dispose = render(
      () => (
        <RootErrorBoundary onReload={onReload}>
          <Suspense>
            <BrokenScreen />
          </Suspense>
        </RootErrorBoundary>
      ),
      host,
    );

    await vi.waitFor(() => {
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
    });
    const reload = host.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(reload?.textContent).toBe("Reload");
    reload?.click();
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});
