import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, expect, it, vi } from "vitest";
import { buildNewThreadCatalog } from "../../lib/locations/locationCatalog";
import { offlineLocationHost } from "../../lib/locations/locationFlow";
import { clearCrashLog, readCrashLog } from "../../lib/platform/crashLog";
import { stubMatchMedia } from "../../test/domStubs";
import { NewThreadLocationBar } from "./NewThreadLocationBar";

vi.mock("./LocationPicker", () => ({
  default() {
    throw new Error("picker failed");
  },
}));

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  clearCrashLog();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([false, true])(
  "keeps Reload in the failed picker through pointerdown, persists crash details, and dismisses on Escape (mobile: %s)",
  async (isMobile) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    clearCrashLog();
    stubMatchMedia();
    const catalog = buildNewThreadCatalog([], [], []);
    dispose = render(
      () => (
        <NewThreadLocationBar
          catalog={catalog}
          location={null}
          chosenLocation={null}
          worktreeOptions={null}
          draftWorktreeOptions={null}
          defaultBaseBranch={() => null}
          host={offlineLocationHost}
          connected={false}
          isMobile={isMobile}
          onSelectLocation={vi.fn()}
        />
      ),
      document.body,
    );
    const trigger = document.querySelector<HTMLButtonElement>('[data-pill="target"]')!;
    trigger.click();
    const reload = await vi.waitUntil(() =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (button) => button.textContent === "Reload",
      ),
    );
    reload.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(reload.isConnected).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const crashes = readCrashLog();
    expect(crashes).toEqual([
      expect.objectContaining({
        source: "lazy-boundary",
        boundary: "Couldn't load locations",
      }),
    ]);
    const detailsToggle = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent?.trim() === "Technical details");
    expect(detailsToggle).toBeDefined();
    detailsToggle!.click();
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"] pre')).not.toBeNull());
    expect(document.querySelector('[role="dialog"] pre')?.textContent).toContain(
      crashes[0]!.message,
    );
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  },
);
