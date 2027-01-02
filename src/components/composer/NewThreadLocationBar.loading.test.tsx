import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildNewThreadCatalog } from "../../lib/locations/locationCatalog";
import { offlineLocationHost } from "../../lib/locations/locationFlow";
import { makeLocation, makeProject } from "../../test/builders";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { NewThreadLocationBar } from "./NewThreadLocationBar";

it("keeps the trigger mounted and dismisses the picker with Escape", async () => {
  const frames = stubFrames();
  stubMatchMedia();
  const location = { kind: "workspace", workspaceId: "root", projectId: "ren" } as const;
  const catalog = buildNewThreadCatalog(
    [makeProject("ren")],
    [makeLocation("root", { workspaceKind: "local_checkout", branch: "main" })],
    [],
  );
  const dispose = render(
    () => (
      <NewThreadLocationBar
        catalog={catalog}
        location={location}
        chosenLocation={location}
        worktreeOptions={null}
        draftWorktreeOptions={null}
        defaultBaseBranch={() => null}
        host={offlineLocationHost}
        connected
        isMobile={false}
        onSelectLocation={vi.fn()}
      />
    ),
    document.body,
  );
  onTestFinished(() => {
    dispose();
    vi.unstubAllGlobals();
  });
  const target = document.querySelector<HTMLButtonElement>('[data-pill="target"]')!;
  const picker = () => document.querySelector('[role="dialog"][aria-label="Choose location"]');
  const expanded = () => target.getAttribute("aria-expanded");
  const openTarget = () => {
    target.click();
    flush();
  };
  const escape = () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flush();
  };
  target.focus();
  openTarget();
  expect(expanded()).toBe("true");
  await vi.waitFor(() => expect(picker()).not.toBeNull());
  escape();
  expect(expanded()).toBe("false");
  await Promise.resolve();
  frames.flush();
  await vi.waitFor(() => expect(picker()).toBeNull());
  expect(document.activeElement).toBe(target);
  openTarget();
  await vi.waitFor(() => expect(picker()).not.toBeNull());
  escape();
  await vi.waitFor(() => expect(picker()).toBeNull());
  expect(expanded()).toBe("false");
});

it("focuses the form input on keyboard Add inside the narrow sheet after LocationFormView loads", async () => {
  const frames = stubFrames();
  stubMatchMedia();
  const location = { kind: "workspace", workspaceId: "root", projectId: "ren" } as const;
  const catalog = buildNewThreadCatalog(
    [makeProject("ren")],
    [makeLocation("root", { workspaceKind: "local_checkout", branch: "main" })],
    [],
  );
  const dispose = render(
    () => (
      <NewThreadLocationBar
        catalog={catalog}
        location={location}
        chosenLocation={location}
        worktreeOptions={null}
        draftWorktreeOptions={null}
        defaultBaseBranch={() => null}
        host={offlineLocationHost}
        connected
        isMobile
        onSelectLocation={vi.fn()}
      />
    ),
    document.body,
  );
  onTestFinished(() => {
    dispose();
    vi.unstubAllGlobals();
  });

  const target = document.querySelector<HTMLButtonElement>('[data-pill="target"]')!;
  target.focus();
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  target.click();
  flush();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="dialog"][aria-label="Choose location"]')).not.toBeNull(),
  );
  frames.flush();

  const back = document.querySelector<HTMLButtonElement>("[data-crumb-back]");
  back?.click();
  flush();
  const addButton = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[role="dialog"][aria-label="Choose location"] button',
    ),
  ).find((button) => button.textContent?.includes("Add"));
  expect(addButton).toBeDefined();
  addButton!.focus();
  addButton!.click();
  flush();
  frames.flush();

  await vi.waitFor(() =>
    expect(document.querySelector<HTMLInputElement>('[data-field="path"]')).not.toBeNull(),
  );
  frames.flush();
  expect(document.activeElement).toBe(
    document.querySelector<HTMLInputElement>('[data-field="path"]'),
  );
});
