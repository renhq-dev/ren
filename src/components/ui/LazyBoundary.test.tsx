import { lazy } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCopyAnnouncement, copyAnnouncement } from "../../lib/copyFeedback";
import { initI18n } from "../../lib/i18n/runtime";
import { startupText } from "../../lib/i18n/startup";
import { clearCrashLog, readCrashLog } from "../../lib/platform/crashLog";
import { LazyBoundary } from "./LazyBoundary";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeAll(async () => {
  await initI18n();
});

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  clearCrashLog();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  clearCopyAnnouncement();
  clearCrashLog();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("LazyBoundary", () => {
  it("persists caught lazy errors and exposes expandable copyable technical details alongside Reload", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const boom = new Error("lazy pane crashed");
    boom.stack = "Error: lazy pane crashed\n  at SettingsDialog.js:12:3";
    const Broken = lazy(() => Promise.reject(boom));

    dispose = render(
      () => (
        <LazyBoundary title="Couldn't load settings" label="Loading settings">
          <Broken />
        </LazyBoundary>
      ),
      host,
    );

    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(logged).toHaveBeenCalledWith(boom);
    expect(readCrashLog()).toEqual([
      expect.objectContaining({
        source: "lazy-boundary",
        boundary: "Couldn't load settings",
        message: "Error: lazy pane crashed",
        stack: boom.stack,
      }),
    ]);

    const toggle = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === startupText("en", "startup.details"),
    );
    expect(toggle).toBeDefined();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("pre")).toBeNull();

    toggle!.click();
    await vi.waitFor(() => expect(host.querySelector("pre")).not.toBeNull());
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    const preText = host.querySelector("pre")?.textContent ?? "";
    expect(preText).toContain("Error: lazy pane crashed");
    expect(preText).toContain("source=lazy-boundary");
    expect(preText).toContain("boundary=Couldn't load settings");

    const copyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === startupText("en", "startup.copy"),
    );
    expect(copyBtn).toBeDefined();
    copyBtn!.click();
    expect(writeText).toHaveBeenCalledWith(preText);
    await vi.waitFor(() => {
      expect(copyBtn!.querySelector('[data-status="done"]')).not.toBeNull();
      expect(copyAnnouncement()?.message).toBe(startupText("en", "startup.copied"));
    });

    writeText.mockRejectedValueOnce(new Error("denied"));
    copyBtn!.click();
    await vi.waitFor(() =>
      expect(host.querySelector('[role="status"]')?.textContent).toBe(
        startupText("en", "startup.copyFailed"),
      ),
    );
  });
});
