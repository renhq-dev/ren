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
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);
    expect(press("End").defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[2]?.id);
    expect(press("Home").defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);
    expect(press("ArrowUp").defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[2]?.id);

    const esc = press("Escape");
    expect(esc.defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBeNull();

    press("ArrowDown");
    press("ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]?.id);
    const enter = press("Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(input.value).toBe("/home/dev/beta");
    expect(addProject).not.toHaveBeenCalled();

    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(addProject).not.toHaveBeenCalled();
  });

  it("links form errors via aria-invalid and aria-describedby and omits combobox role on directoryName", async () => {
    const host: LocationHost = {
      addProject: vi.fn(async () => {
        throw new Error("Path does not exist");
      }),
      cloneProject: vi.fn(async () => {
        throw new Error("unused");
      }),
      createDirectory: vi.fn(async () => {
        throw new Error("Invalid name");
      }),
      setWorktreeBaseBranch: vi.fn(async () => {}),
      suggestBranches: vi.fn(async () => []),
      suggestDirectories: vi.fn(async () => []),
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
      flow.patch({ source: "create", directoryName: "demo", parentDirectory: "/tmp" });
      const unmount = render(() => <LocationFormView flow={flow} />, container);
      return () => {
        unmount();
        rootDispose();
      };
    });

    const dirName = container.querySelector<HTMLInputElement>('input[data-field="directoryName"]')!;
    const parentDir = container.querySelector<HTMLInputElement>(
      'input[data-field="parentDirectory"]',
    )!;
    expect(dirName.getAttribute("role")).toBeNull();
    expect(dirName.getAttribute("aria-invalid")).toBeNull();
    expect(dirName.getAttribute("aria-describedby")).toBeNull();
    expect(parentDir.getAttribute("aria-invalid")).toBeNull();

    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(dirName.getAttribute("aria-invalid")).toBe("true"));
    const errorId = dirName.getAttribute("aria-describedby")!;
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId)?.textContent).toContain("Invalid name");
    expect(parentDir.getAttribute("aria-invalid")).toBeNull();
    expect(parentDir.getAttribute("aria-describedby")).toBeNull();

    (host.createDirectory as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("No permission to create /tmp/demo."),
    );
    dirName.value = "demo2";
    dirName.dispatchEvent(new InputEvent("input", { bubbles: true }));
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(parentDir.getAttribute("aria-invalid")).toBe("true"));
    expect(parentDir.getAttribute("aria-describedby")).toBe(errorId);
    expect(dirName.getAttribute("aria-invalid")).toBeNull();
    expect(dirName.getAttribute("aria-describedby")).toBeNull();

    (host.cloneProject as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("Checkout path already exists: /code/b"),
    );
    const cloneTab = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent?.trim() === "Clone GitHub",
    )!;
    cloneTab.click();
    const repoInput = container.querySelector<HTMLInputElement>('input[data-field="repository"]')!;
    const targetInput = container.querySelector<HTMLInputElement>(
      'input[data-field="targetDirectory"]',
    )!;
    repoInput.value = "a/b";
    repoInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    targetInput.value = "/code";
    targetInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(targetInput.getAttribute("aria-invalid")).toBe("true"));
    expect(targetInput.getAttribute("aria-describedby")).toBe(errorId);
    expect(repoInput.getAttribute("aria-invalid")).toBeNull();
    expect(repoInput.getAttribute("aria-describedby")).toBeNull();
  });

  it("keeps suggestion rows in place and preserves arrow-selected highlight + Enter fill when inspectPath resolves after suggestDirectories", async () => {
    const probeResolvers = new Map<
      string,
      (info: {
        path: string;
        exists: boolean;
        isDirectory: boolean;
        isGit: boolean;
        branch: string | null;
        repoRoot: string | null;
      }) => void
    >();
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
        "/home/dev/Developer/alpha",
        "/home/dev/Developer/beta",
      ]),
      inspectPath: vi.fn(
        (path: string) =>
          new Promise<Awaited<ReturnType<LocationHost["inspectPath"]>>>((resolve) => {
            probeResolvers.set(path, resolve);
          }),
      ),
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
    input.value = "~/Developer";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));

    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(2));
    const optionsBefore = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(optionsBefore.map((el) => el.textContent?.trim())).toEqual([
      "~/Developer/alpha",
      "~/Developer/beta",
    ]);

    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(input.getAttribute("aria-activedescendant")).toBe(optionsBefore[1]?.id);

    await vi.waitFor(() => expect(probeResolvers.has("~/Developer")).toBe(true));
    probeResolvers.get("~/Developer")!({
      path: "~/Developer",
      exists: true,
      isDirectory: true,
      isGit: false,
      branch: null,
      repoRoot: null,
    });

    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(3));
    const optionsAfter = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(optionsAfter[0]).toBe(optionsBefore[0]);
    expect(optionsAfter[1]).toBe(optionsBefore[1]);
    expect(optionsAfter[2]?.textContent?.trim()).toMatch(/^Add “Developer”/);
    expect(input.getAttribute("aria-activedescendant")).toBe(optionsAfter[1]?.id);

    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(input.value).toBe("/home/dev/Developer/beta");
    expect(addProject).not.toHaveBeenCalled();

    probeResolvers.delete("~/Developer");
    input.value = "~/Developer";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(probeResolvers.has("~/Developer")).toBe(true));
    probeResolvers.get("~/Developer")!({
      path: "~/Developer",
      exists: true,
      isDirectory: true,
      isGit: false,
      branch: null,
      repoRoot: null,
    });
    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(3));
    container.querySelectorAll<HTMLButtonElement>('[role="option"]')[0]!.click();
    expect(input.value).toBe("/home/dev/Developer/alpha");
    expect(addProject).not.toHaveBeenCalled();
  });

  it("defers inline Add while suggestions load so fast inspection never places submit in slot 0", async () => {
    let resolveDirs!: (dirs: string[]) => void;
    const addProject = vi.fn(async () => {
      throw new Error("should not submit");
    });
    const suggestDirectories = vi
      .fn<(query: string) => Promise<string[]>>()
      .mockResolvedValueOnce(["/home/dev/Desktop"])
      .mockImplementationOnce(
        () =>
          new Promise<string[]>((resolve) => {
            resolveDirs = resolve;
          }),
      );
    const inspectPath = vi.fn(async (path: string) => ({
      path,
      exists: path === "~/Developer",
      isDirectory: path === "~/Developer",
      isGit: false,
      branch: null,
      repoRoot: null,
    }));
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
      suggestDirectories,
      inspectPath,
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
    input.value = "~/D";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(1));

    input.value = "~/Developer/";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => {
      expect(inspectPath).toHaveBeenCalledWith("~/Developer");
      expect(suggestDirectories).toHaveBeenCalledTimes(2);
    });
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(container.querySelector('[data-add-directory-option="true"]')).toBeNull();

    resolveDirs(["/home/dev/Developer/alpha", "/home/dev/Developer/beta"]);
    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(3));
    const firstOption = container.querySelectorAll<HTMLButtonElement>('[role="option"]')[0]!;
    expect(firstOption.dataset.addDirectoryOption).toBeUndefined();
    expect(firstOption.textContent).toContain("alpha");
    firstOption.click();
    expect(input.value).toBe("/home/dev/Developer/alpha");
    expect(addProject).not.toHaveBeenCalled();
  });

  it("prevents form submission and fills the selected item when Enter fires after that option disappears", async () => {
    let flowRef!: ReturnType<typeof createLocationFlow>;
    const addProject = vi.fn(async () => {
      throw new Error("should not submit");
    });
    const suggestDirectories = vi
      .fn<(query: string) => Promise<string[]>>()
      .mockResolvedValueOnce(["/home/dev/Developer/alpha", "/home/dev/Developer/beta"])
      .mockResolvedValueOnce(["/home/dev/Developer/beta"]);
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
      suggestDirectories,
      inspectPath: vi.fn(async (path: string) => ({
        path,
        exists: true,
        isDirectory: true,
        isGit: false,
        branch: null,
        repoRoot: null,
      })),
      searchRepositories: vi.fn(async () => []),
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    dispose = createRoot((rootDispose) => {
      flowRef = createLocationFlow({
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
      flowRef.openAdd();
      const unmount = render(() => <LocationFormView flow={flowRef} />, container);
      return () => {
        unmount();
        rootDispose();
      };
    });

    const input = container.querySelector<HTMLInputElement>('input[data-field="path"]')!;
    input.focus();
    input.value = "~/Developer/";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(3));

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(container.querySelector('[data-active="true"]')?.textContent).toContain("alpha");

    flowRef.shownSuggestions.retry();
    await vi.waitFor(() => expect(suggestDirectories).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(container.querySelectorAll('[role="option"]')).toHaveLength(2));
    expect(
      [...container.querySelectorAll('[role="option"]')].some((el) =>
        el.textContent?.includes("alpha"),
      ),
    ).toBe(false);

    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(input.value).toBe("/home/dev/Developer/alpha");
    expect(addProject).not.toHaveBeenCalled();
  });
});
