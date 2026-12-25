import { createRoot } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocationFlow, type LocationHost } from "../../lib/locations/locationFlow";
import { buildNewThreadCatalog } from "../../lib/locations/locationCatalog";
import LocationFormView from "./LocationFormView";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("LocationFormView", () => {
  it("deduplicates ~/my-repo against a Linux /home/<user>/my-repo directory suggestion", async () => {
    const host: LocationHost = {
      addProject: vi.fn(async () => {
        throw new Error("unused");
      }),
      cloneProject: vi.fn(async () => {
        throw new Error("unused");
      }),
      createDirectory: vi.fn(async () => {
        throw new Error("unused");
      }),
      setWorktreeBaseBranch: vi.fn(async () => {}),
      suggestBranches: vi.fn(async () => []),
      suggestDirectories: vi.fn(async () => ["/home/dev/my-repo", "/home/dev/other-repo"]),
      inspectPath: vi.fn(async (path: string) => ({
        path,
        exists: true,
        isDirectory: true,
        isGit: true,
        branch: "main",
        repoRoot: path,
      })),
      searchRepositories: vi.fn(async () => []),
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    dispose = createRoot((rootDispose) => {
      const flow = createLocationFlow({
        host,
        catalog: () => buildNewThreadCatalog([], [], []),
        location: () => null,
        chosenLocation: () => null,
        worktreeOptions: () => null,
        connected: () => true,
        isOpen: () => true,
        onSelect: () => {},
        onDone: () => {},
      });
      flow.openAdd();
      const unmount = render(() => <LocationFormView flow={flow} />, container);
      return () => {
        unmount();
        rootDispose();
      };
    });

    const input = container.querySelector<HTMLInputElement>('input[data-field="path"]')!;
    input.focus();
    input.value = "~/my-repo";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));

    await vi.waitFor(() => {
      const labels = [...container.querySelectorAll('[role="option"]')].map(
        (el) => el.textContent?.trim() ?? "",
      );
      expect(labels.some((text) => text.startsWith("Add “my-repo”"))).toBe(true);
      expect(labels.some((text) => text.includes("other-repo"))).toBe(true);
    });

    const labels = [...container.querySelectorAll('[role="option"]')].map(
      (el) => el.textContent?.trim() ?? "",
    );
    expect(labels.filter((text) => text.includes("my-repo"))).toHaveLength(1);
  });

  it("navigates suggestions from the combobox input with ArrowDown/ArrowUp/Home/End/Escape and picks on Enter without submitting the form", async () => {
    const addProject = vi.fn(async () => {
      throw new Error("should not submit");
    });
    const host: LocationHost = {
      addProject,
      cloneProject: vi.fn(async () => {
        throw new Error("unused");
      }),
      createDirectory: vi.fn(async () => {
        throw new Error("unused");
      }),
      setWorktreeBaseBranch: vi.fn(async () => {}),
      suggestBranches: vi.fn(async () => []),
      suggestDirectories: vi.fn(async () => [
        "/home/dev/alpha",
        "/home/dev/beta",
        "/home/dev/gamma",
      ]),
      inspectPath: vi.fn(async (path: string) => ({
        path,
        exists: false,
        isDirectory: false,
        isGit: false,
        branch: null,
        repoRoot: null,
      })),
      searchRepositories: vi.fn(async () => []),
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    dispose = createRoot((rootDispose) => {
      const flow = createLocationFlow({
        host,
        catalog: () => buildNewThreadCatalog([], [], []),
        location: () => null,
        chosenLocation: () => null,
        worktreeOptions: () => null,
        connected: () => true,
        isOpen: () => true,
        onSelect: () => {},
        onDone: () => {},
      });
      flow.openAdd();
      const unmount = render(() => <LocationFormView flow={flow} />, container);
      return () => {
        unmount();
        rootDispose();
      };
    });

    const input = container.querySelector<HTMLInputElement>('input[data-field="path"]')!;
    input.focus();
    input.value = "~/";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(3));

    const listbox = container.querySelector<HTMLElement>('[role="listbox"]')!;
    const options = [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBe(listbox.id);
    expect(input.getAttribute("aria-activedescendant")).toBeNull();

    const press = (key: string) => {
      const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      input.dispatchEvent(ev);
      return ev;
    };

    expect(press("ArrowDown").defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(press("End").defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[2].id);
    expect(press("Home").defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(press("ArrowUp").defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[2].id);

    const esc = press("Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBeNull();

    press("ArrowDown");
    press("ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);
    const enter = press("Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(input.value).toBe("/home/dev/beta");
    expect(addProject).not.toHaveBeenCalled();
  });
});
