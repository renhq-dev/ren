import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildNewThreadCatalog } from "../../lib/locations/locationCatalog";
import { offlineLocationHost } from "../../lib/locations/locationFlow";
import { makeLocation, makeProject } from "../../test/builders";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { NewThreadLocationBar, preloadLocationPicker } from "./NewThreadLocationBar";

it("keeps the trigger mounted and cancels an opening request while the picker loads", async () => {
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
  expect(picker()).toBeNull();
  target.click();
  flush();
  expect(expanded()).toBe("false");
  openTarget();
  escape();
  expect(expanded()).toBe("false");
  await preloadLocationPicker();
  await Promise.resolve();
  frames.flush();
  expect(picker()).toBeNull();
  expect(document.activeElement).toBe(target);
  openTarget();
  await vi.waitFor(() => expect(picker()).not.toBeNull());
  escape();
  await vi.waitFor(() => expect(picker()).toBeNull());
  expect(expanded()).toBe("false");
});
