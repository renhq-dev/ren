import type { Thread, Project, Location } from "../../lib/daemon/domain";
import { flush, createRoot, createSignal, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { must } from "../../test/assert";
import { buildHostOptions, PRIMARY_HOST_VALUE } from "../../lib/daemon/hostOptions";
import {
  offlineLocationHost as OFFLINE_HOST,
  type LocationHost,
} from "../../lib/locations/locationFlow";
import { createDraftOptions } from "../../lib/composer/newThreadOptions";
import {
  buildNewThreadCatalog,
  locationHostId,
  resolvePendingLocation,
} from "../../lib/locations/locationCatalog";
import type { NewWorktreeOptions } from "../../lib/locations/worktreeOptions";
import type { NewThreadLocation, ProjectLocationMode } from "@ren/protocol/ren/sidebar";
import * as locationLib from "../../lib/locations/location";
import { setLocale, t } from "../../lib/i18n/runtime";
import { NewThreadLocationBar, preloadLocationPicker } from "./NewThreadLocationBar";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";

const grouped = buildNewThreadCatalog(
  [
    {
      projectId: "ren",
      projectDisplayName: "ren",
      projectRootPath: "/Users/h/ren",
      projectKind: "git",
    },
    {
      projectId: "notes",
      projectDisplayName: "notes",
      projectRootPath: "/Users/h/notes",
      projectKind: "non_git",
    },
    {
      projectId: "fresh",
      projectDisplayName: "fresh",
      projectRootPath: "/Users/h/fresh",
      projectKind: "git",
    },
  ] as unknown as Project[],
  [
    {
      id: "root",
      projectId: "ren",
      projectKind: "git",
      workspaceKind: "local_checkout",
      workspaceDirectory: "/Users/h/ren",
      branch: "main",
    },
    {
      id: "tree",
      projectId: "ren",
      projectKind: "git",
      workspaceKind: "worktree",
      workspaceDirectory: "/Users/h/.ren-daemon/worktrees/x/sort-fix",
      worktreeSlug: "sort-fix",
      branch: "sort-fix",
    },
    {
      id: "notes-root",
      projectId: "notes",
      projectKind: "non_git",
      workspaceKind: "directory",
      workspaceDirectory: "/Users/h/notes",
    },
  ].map((w) => ({
    projectDisplayName: w.projectId,
    projectRootPath: `/Users/h/${w.projectId}`,
    name: w.id,
    ...w,
  })) as unknown as Location[],
  [
    {
      id: "a1",
      workspaceId: "tree",
      title: "readme greeting",
      updatedAt: "2026-12-13T11:00:00.000Z",
    },
    { id: "a2", workspaceId: "root", updatedAt: "2026-12-13T10:00:00.000Z" },
    { id: "a3", workspaceId: "notes-root", updatedAt: "2026-12-13T09:00:00.000Z" },
  ] as unknown as Thread[],
);

let dispose: (() => void) | null = null;

function stubAnimate() {
  const animate = Element.prototype.animate;
  Element.prototype.animate = (() => {
    const anim: {
      onfinish: (() => void) | null;
      cancel: () => void;
      addEventListener: () => void;
    } = {
      onfinish: null,
      cancel() {
        clearTimeout(timer);
      },
      addEventListener() {},
    };
    const timer = setTimeout(() => anim.onfinish?.(), 0);
    return anim;
  }) as never;
  onTestFinished(() => {
    Element.prototype.animate = animate;
  });
}

let frames: ReturnType<typeof stubFrames>;

beforeEach(() => {
  frames = stubFrames();
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const openTarget = () => {
  document.querySelector<HTMLButtonElement>('[data-pill="target"]')!.click();
  flush();
};
const picker = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Choose location"]');
const row = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) =>
    b.textContent?.startsWith(text),
  )!;
const press = (key: string) => {
  const result = (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
  flush();
  return result;
};
const type = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  flush();
};
const frame = async () => {
  await Promise.resolve();
  frames.flush();
};
const search = () =>
  document.querySelector<HTMLInputElement>('[aria-label="Search projects or worktrees"]')!;
const locationsTitle = () =>
  picker()?.querySelector('[data-column="places"]')?.firstElementChild?.textContent ?? "";
const expanded = () =>
  document.querySelector('[data-pill="target"]')!.getAttribute("aria-expanded");
const sheetView = () => document.querySelector<HTMLElement>("[data-view]")?.dataset.view;

const hosts = (onChange: (value: string) => void, value = PRIMARY_HOST_VALUE) => ({
  value,
  label: value === PRIMARY_HOST_VALUE ? "Mac Studio" : "GPU Box",
  isRemote: value !== PRIMARY_HOST_VALUE,
  options: buildHostOptions({
    primaryLabel: "Mac Studio",
    remoteHosts: [
      { serverId: "srv_gpu", label: "GPU Box" },
      { serverId: "srv_lab", label: "Lab Mini" },
    ],
  }),
  onChange,
  catalogForHost: (id: string | null) => buildNewThreadCatalog([], [], [], id),
  defaultsForHost: () => null,
  projectsHostFor: () => OFFLINE_HOST,
});

function mount(
  location: NewThreadLocation | null,
  opts: {
    list?: typeof grouped;
    defaults?: Parameters<typeof NewThreadLocationBar>[0]["defaults"];
    isMobile?: boolean;
    connected?: boolean;
    host?: Partial<LocationHost>;
    hostPicker?: Parameters<typeof NewThreadLocationBar>[0]["hostPicker"];
    hostOnly?: boolean;
    projectSetup?: Parameters<typeof NewThreadLocationBar>[0]["projectSetup"];
    openRequest?: { seq: number; byKeyboard: boolean } | null;
    draftWorktreeOptions?: NewWorktreeOptions | null;
    onSelectLocation?: (location: NewThreadLocation, options?: NewWorktreeOptions | null) => void;
  } = {},
) {
  stubAnimate();
  const onSelectLocation = opts.onSelectLocation ?? vi.fn();
  const fake: LocationHost = {
    ...OFFLINE_HOST,
    suggestBranches: vi.fn(async () => []),
    ...opts.host,
  };
  const [loc, setLoc] = createSignal(location);
  const [wtOpts, setWtOpts] = createSignal<NewWorktreeOptions | null>(
    opts.draftWorktreeOptions ?? null,
  );
  dispose = render(
    () => (
      <NewThreadLocationBar
        defaults={opts.defaults}
        catalog={opts.list ?? grouped}
        location={loc()}
        chosenLocation={loc()}
        worktreeOptions={wtOpts()}
        draftWorktreeOptions={wtOpts()}
        defaultBaseBranch={(projectId) => (projectId === "ren" ? "main" : null)}
        host={fake}
        hostPicker={opts.hostPicker}
        hostOnly={opts.hostOnly}
        projectSetup={opts.projectSetup}
        openRequest={opts.openRequest ?? null}
        connected={opts.connected ?? true}
        isMobile={opts.isMobile ?? true}
        onSelectLocation={(next, nextOptions) => {
          setLoc(next);
          setWtOpts(nextOptions ?? null);
          onSelectLocation(next, nextOptions);
        }}
      />
    ),
    document.body,
  );
  return { onSelectLocation, fake, wtOpts, loc };
}

describe("NewThreadLocationBar", () => {
  beforeAll(async () => {
    await preloadLocationPicker();
  });
  it.each([
    ["root", "ren", "ren/Main checkout", "~/ren", "ren / Main checkout"],
    ["tree", "ren", "ren/sort-fix", "~/.ren-daemon/worktrees/x/sort-fix", "ren / sort-fix"],
    ["notes-root", "notes", "notes", "~/notes", "notes"],
  ])(
    "names the project and, for Git, its location on one target pill (%s)",
    (workspaceId, projectId, text, tooltip, overflowText) => {
      mount({ kind: "workspace", workspaceId, projectId }, { isMobile: false });
      const pills = document.querySelectorAll<HTMLButtonElement>("[data-pill]");
      expect(pills).toHaveLength(1);
      const pill = must(pills[0], "target pill");
      expect(pill.dataset.pill).toBe("target");
      expect(pill.textContent).toBe(text);
      expect(pill.dataset.tooltip).toBe(tooltip);
      expect(pill.dataset.tooltipDetail).toBeUndefined();
      expect(pill.dataset.tooltipOverflowText).toBe(overflowText);
    },
  );

  it("shows how far behind the main checkout is after its branch, and nothing when it is current", async () => {
    const open = async (behindOfOrigin: number) => {
      const root = {
        id: "root",
        projectId: "ren",
        projectDisplayName: "ren",
        projectRootPath: "/Users/h/ren",
        projectKind: "git",
        name: "root",
        workspaceKind: "local_checkout",
        workspaceDirectory: "/Users/h/ren",
        branch: "main",
        gitRuntime: {
          currentBranch: "main",
          isDirty: true,
          aheadBehind: null,
          aheadOfOrigin: 0,
          behindOfOrigin,
        },
      };
      const list = buildNewThreadCatalog(
        [
          {
            projectId: "ren",
            projectDisplayName: "ren",
            projectRootPath: "/Users/h/ren",
            projectKind: "git",
          },
        ] as unknown as Project[],
        [root] as unknown as Location[],
        [],
      );
      mount(
        { kind: "workspace", workspaceId: "root", projectId: "ren" },
        { isMobile: false, list },
      );
      openTarget();
      await vi.waitFor(() => expect(row("Main checkout")).toBeDefined());
      return row("Main checkout");
    };
    const stale = await open(5);
    expect(stale.textContent).toBe("Main checkoutmain5 behind");
    expect(stale.dataset.tooltip).toBe("Uncommitted changes");
    expect(stale.dataset.tooltipDetail).toBeUndefined();
    dispose?.();
    document.body.replaceChildren();
    expect((await open(0)).textContent).toBe("Main checkoutmain");
  });

  it("tags the pill with the host only while a remote host is active", () => {
    mount(
      { kind: "worktree", projectId: "ren", label: "ren" },
      { isMobile: false, hostPicker: hosts(vi.fn()) },
    );
    expect(
      document.querySelector('[data-pill="target"]')!.getAttribute("aria-label"),
    ).not.toContain("Mac Studio");
    dispose?.();
    document.body.replaceChildren();
    mount(
      { kind: "worktree", projectId: "ren", label: "ren" },
      { isMobile: false, hostPicker: hosts(vi.fn(), "srv_gpu") },
    );
    const pill = document.querySelector('[data-pill="target"]')!;
    expect(pill.textContent).toContain("GPU Box");
    expect(pill.getAttribute("aria-label")).toContain("GPU Box");
  });

  it("previews a Git project's locations before committing, and commits a second press or a non-Git project", () => {
    const { onSelectLocation } = mount(
      { kind: "worktree", projectId: "ren", label: "ren" },
      { isMobile: false },
    );
    openTarget();
    expect(locationsTitle()).toBe("Location in ren");
    expect(row("New worktree").getAttribute("aria-current")).toBe("true");
    expect(row("sort-fix")).toBeTruthy();

    expect(row("Other projects")).toBeUndefined();
    row("fresh").click();
    flush();
    expect(locationsTitle()).toBe("Location in fresh");
    expect(onSelectLocation).not.toHaveBeenCalled();
    expect(row("fresh").dataset.browsed).toBe("true");

    row("fresh").click();
    flush();
    expect(onSelectLocation).toHaveBeenLastCalledWith(
      { kind: "worktree", projectId: "fresh", label: "fresh" },
      null,
    );
    expect(expanded()).toBe("false");

    openTarget();
    row("notes").click();
    flush();
    expect(onSelectLocation).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "workspace", workspaceId: "notes-root", projectId: "notes" }),
      null,
    );
    expect(expanded()).toBe("false");
  });

  it.each([false, true])(
    "lists the projects for an unset location even when none has been used yet (mobile: %s)",
    (isMobile) => {
      const project = (projectId: string) => ({
        projectId,
        projectDisplayName: projectId,
        projectRootPath: `/Users/h/${projectId}`,
        projectKind: "git",
      });
      const list = buildNewThreadCatalog(
        [project("ren"), project("fresh")] as unknown as Project[],
        [],
        [],
      );
      const { onSelectLocation } = mount(null, { list, isMobile });
      expect(document.querySelector('[data-pill="target"]')!.textContent).toBe("Choose location");
      openTarget();
      expect(sheetView()).toBe(isMobile ? "list" : undefined);
      row("ren").click();
      flush();
      row("New worktree").click();
      flush();
      expect(onSelectLocation).toHaveBeenCalledExactlyOnceWith(
        { kind: "worktree", projectId: "ren", label: "ren" },
        null,
      );
      expect(document.querySelector('[data-pill="target"]')!.textContent).toBe("ren/New worktree");
    },
  );

  it.each([false, true])(
    "changes checkout defaults in place without selecting a different location (mobile: %s)",
    (isMobile) => {
      const [main, setMain] = createSignal(false);
      const setDefaultProject = vi.fn();
      const { onSelectLocation } = mount(
        { kind: "workspace", workspaceId: "root", projectId: "ren" },
        {
          isMobile,
          defaults: {
            defaultProjectId: null,
            setDefaultProject,
            get locations() {
              return main() ? { ren: "main" as const } : {};
            },
            setProjectLocation: (id, mode) => setMain(id === "ren" && mode === "main"),
          },
        },
      );
      openTarget();
      if (!isMobile) {
        document
          .querySelector<HTMLButtonElement>('[aria-label="Set ren as default project"]')!
          .click();
        flush();
      }
      expect(setDefaultProject.mock.calls).toEqual(isMobile ? [] : [["ren"]]);
      row("Use Main checkout").click();
      flush();
      expect(untrack(main)).toBe(true);
      row("Reset to New worktree").click();
      flush();
      expect(untrack(main)).toBe(false);
      expect(expanded()).toBe("true");
      expect(onSelectLocation).not.toHaveBeenCalled();
    },
  );

  it("pins a peer project and recognizes its remote Main directory in the checkout footer", () => {
    const list = buildNewThreadCatalog(
      [
        {
          projectId: "ren",
          projectKind: "git",
          projectRootPath: "/srv/ren",
          projectDisplayName: "ren",
        },
      ],
      [],
      [],
      "srv_gpu",
    );
    const setDefaultProject = vi.fn();
    const setProjectLocation = vi.fn();
    mount(
      { kind: "directory", directoryPath: "/srv/ren", projectId: "ren", serverId: "srv_gpu" },
      {
        list,
        isMobile: false,
        hostPicker: hosts(vi.fn(), "srv_gpu"),
        defaults: { defaultProjectId: null, locations: {}, setDefaultProject, setProjectLocation },
      },
    );
    openTarget();
    const star = document.querySelector<HTMLButtonElement>(
      '[aria-label="Set ren as default project"]',
    )!;
    expect(star.dataset.tooltip).toBeTruthy();
    expect(star.dataset.tooltip).not.toContain("ren");
    star.click();
    row("Use Main checkout").click();
    flush();
    expect(setDefaultProject).toHaveBeenCalledWith("ren");
    expect(setProjectLocation).toHaveBeenCalledWith("ren", "main");
  });

  it("uses the current draft target and callbacks when choosing an already rendered project", () => {
    const previous = {
      location: { kind: "workspace" as const, projectId: "notes", workspaceId: "notes-root" },
      select: vi.fn(),
      done: vi.fn(),
    };
    const [target, setTarget] = createSignal(previous);
    dispose = render(
      () => (
        <NewThreadLocationBar
          catalog={grouped}
          location={target().location}
          chosenLocation={target().location}
          worktreeOptions={null}
          draftWorktreeOptions={null}
          defaultBaseBranch={() => "main"}
          host={OFFLINE_HOST}
          connected
          isMobile={false}
          onSelectLocation={target().select}
          onDonePicker={target().done}
        />
      ),
      document.body,
    );
    openTarget();
    const notes = row("notes");
    const current = {
      location: { kind: "workspace" as const, projectId: "ren", workspaceId: "root" },
      select: vi.fn(),
      done: vi.fn(),
    };
    setTarget(current);
    flush();
    expect(row("notes")).toBe(notes);
    notes.click();
    flush();
    expect(current.select).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining(previous.location),
      null,
    );
    expect(current.done).toHaveBeenCalledOnce();
    expect(previous.select).not.toHaveBeenCalled();
    expect(previous.done).not.toHaveBeenCalled();
  });

  it("commits a location from the second column and closes", () => {
    const { onSelectLocation, wtOpts } = mount(
      { kind: "worktree", projectId: "ren", label: "ren" },
      { isMobile: false, draftWorktreeOptions: { mode: "checkout-pr", prNumber: 412 } },
    );
    openTarget();
    row("Main checkout").click();
    flush();
    expect(onSelectLocation).toHaveBeenCalledWith(
      { kind: "workspace", workspaceId: "root", projectId: "ren", label: "main" },
      null,
    );
    expect(wtOpts()).toBeNull();
    expect(expanded()).toBe("false");
    expect(document.querySelector('[data-pill="target"]')!.textContent).toBe("ren/Main checkout");
  });

  it("searches projects and worktrees together, then clears the query before closing on Escape", async () => {
    mount(
      { kind: "workspace", workspaceId: "notes-root", projectId: "notes" },
      { isMobile: false },
    );
    openTarget();
    await frame();
    expect(document.activeElement).toBe(search());

    type(search(), "sort");
    const projectsColumn = () => picker()!.querySelector<HTMLElement>('[data-column="projects"]')!;
    expect(projectsColumn().textContent).toContain("ren");
    expect(projectsColumn().textContent).not.toContain("notes");
    expect(locationsTitle()).toBe("Location in ren");
    expect(row("sort-fix")).toBeTruthy();

    type(search(), "notes");
    expect(locationsTitle()).toBe("Location in notes");
    expect(row("Directory")).toBeTruthy();

    press("Escape");
    expect(search().value).toBe("");
    expect(expanded()).toBe("true");
    press("Escape");
    expect(expanded()).toBe("false");
  });

  it.each([false, true])(
    "orders Git locations as New worktree, Main checkout, From branch or pull request…, then Existing worktrees (mobile: %s)",
    (isMobile) => {
      mount({ kind: "worktree", projectId: "ren", label: "ren" }, { isMobile });
      openTarget();
      const places = picker()!.querySelector<HTMLElement>('[data-column="places"]')!;
      const items = [...places.children]
        .map((el) => el.textContent?.trim())
        .filter((text): text is string => Boolean(text));
      const expected = [
        "New worktreefrom main",
        "Main checkoutmain",
        "From branch or pull request…",
        "Existing worktrees",
        "sort-fixreadme greeting",
      ];
      expect(items).toEqual(isMobile ? expected : ["Location in ren", ...expected]);
    },
  );

  it("moves from search into the location column with ArrowDown", async () => {
    mount(
      { kind: "directory", projectId: "ren", directoryPath: "/Users/h/ren-hotfix" },
      { isMobile: false },
    );
    openTarget();
    await frame();
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("New worktreefrom main");
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Main checkoutmain");
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("From branch or pull request…");
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("sort-fixreadme greeting");
    press("ArrowUp");
    expect(document.activeElement?.textContent).toBe("From branch or pull request…");
    press("ArrowUp");
    expect(document.activeElement?.textContent).toBe("Main checkoutmain");
    press("ArrowUp");
    expect(document.activeElement?.textContent).toBe("New worktreefrom main");
    press("ArrowLeft");
    expect(document.activeElement?.textContent).toBe("ren");
    press("ArrowRight");
    expect(document.activeElement?.textContent).toBe("New worktreefrom main");
  });

  it.each([false, true])(
    "searches both hosts and previews duplicate projects without switching the draft (mobile: %s)",
    async (isMobile) => {
      const onChange = vi.fn();
      const peer = buildNewThreadCatalog(
        [
          {
            projectId: "ren",
            projectDisplayName: "ren",
            projectRootPath: "/srv/ren",
            projectKind: "git",
            projectDefaultBaseBranch: "trunk",
          },
          {
            projectId: "fresh",
            projectDisplayName: "fresh",
            projectRootPath: "/srv/fresh",
            projectKind: "git",
          },
        ],
        [
          {
            ...grouped.locationById.get("tree")!.location,
            id: "srv_gpu:tree",
            workspaceDirectory: "/srv/feature",
            worktreeSlug: "feature",
            branch: "feature",
          },
        ],
        [],
        "srv_gpu",
      );
      const pickerHosts = hosts(onChange);
      const { onSelectLocation, loc } = mount(
        { kind: "worktree", projectId: "ren" },
        {
          isMobile,
          hostPicker: {
            ...pickerHosts,
            options: pickerHosts.options.map((o) =>
              o.value === "srv_lab" ? { ...o, online: false } : o,
            ),
            catalogForHost: () => peer,
            defaultsForHost: () => ({
              defaultProjectId: "ren",
              locations: { ren: "main" },
              setDefaultProject: vi.fn(),
              setProjectLocation: vi.fn(),
            }),
          },
        },
      );
      const client = () => ({
        harnesses: {
          listControls: vi.fn(async () => ({
            provider: "codex",
            requestId: "test",
            fetchedAt: "",
            controls: [],
          })),
        },
      });
      const localClient = client();
      const peerClient = client();
      const remoteDraft = () => locationHostId(loc()) === "srv_gpu";
      createRoot((cleanup) => {
        onTestFinished(cleanup);
        createDraftOptions({
          hostId: () => locationHostId(loc()),
          client: () => (remoteDraft() ? peerClient : localClient),
          clientEpoch: () => 1,
          connState: () => "connected",
          target: () => ({
            harnessId: "codex",
            modelId: "test",
            permissionId: "plan",
            reasoningId: "high",
            cwd: resolvePendingLocation(loc()!, remoteDraft() ? peer : grouped).rootPath,
          }),
          onOptionsChange: vi.fn(),
        });
      });
      flush();
      expect(localClient.harnesses.listControls).toHaveBeenCalledOnce();
      openTarget();
      const column = () => picker()!.querySelector('[data-column="projects"]')!;
      const projectRows = () => [
        ...column().querySelectorAll<HTMLButtonElement>("[data-picker-row]"),
      ];
      expect(column().textContent).not.toContain("·");
      expect(
        [...column().querySelectorAll('[translate="no"]')].find(
          (el) => el.textContent === "Lab Mini",
        )?.parentElement?.parentElement?.nextElementSibling?.textContent,
      ).toBe("Offline");
      expect(column().querySelector("svg.lucide-server-off")).not.toBeNull();
      const add = column().querySelector<HTMLElement>('[aria-label="Add project on GPU Box"]')!;
      expect(add.dataset.tooltip).toBeTruthy();
      expect(add.dataset.tooltip).not.toContain("GPU Box");
      expect(row("Other projects").textContent).toContain("2");
      type(search(), "fresh");
      expect(projectRows()).toHaveLength(2);
      type(search(), "feature");
      expect(projectRows()).toHaveLength(1);
      type(search(), "ren");
      const [local, remote] = projectRows();
      expect(
        projectRows().map((r) => r.closest("[data-host-id]")?.getAttribute("data-host-id")),
      ).toEqual(["", "srv_gpu"]);
      expect(local!.getAttribute("aria-current")).toBe("true");
      expect(remote!.hasAttribute("aria-current")).toBe(false);
      remote!.click();
      flush();
      expect(picker()!.querySelector("[data-host-tag]")?.textContent ?? null).toBe(
        isMobile ? "GPU Box" : null,
      );
      expect(picker()!.textContent).not.toContain("·");
      expect(row("New worktree").textContent).toContain("trunk");
      expect(row("Main checkout").textContent).toContain("Default");
      expect(onChange).not.toHaveBeenCalled();
      expect(onSelectLocation).not.toHaveBeenCalled();
      row("From branch or pull request").click();
      flush();
      await vi.waitFor(() =>
        expect(document.querySelector('[data-host-id="srv_gpu"] form')).toBeTruthy(),
      );
      expect(document.querySelector('[data-host-id="srv_gpu"] [data-host-tag]')?.textContent).toBe(
        "GPU Box",
      );
      expect(expanded()).toBe(String(isMobile));
      press("Escape");
      await frame();
      expect(expanded()).toBe("true");
      expect(search().value).toBe("ren");
      expect(row("feature")).toBeTruthy();
      expect(onChange).not.toHaveBeenCalled();
      expect(onSelectLocation).not.toHaveBeenCalled();
      expect(peerClient.harnesses.listControls).not.toHaveBeenCalled();
      expect(localClient.harnesses.listControls).toHaveBeenCalledOnce();
      row("feature").click();
      flush();
      expect(peerClient.harnesses.listControls).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ provider: "codex/test", cwd: "/srv/feature" }),
      );
      expect(onSelectLocation).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ kind: "workspace", workspaceId: "srv_gpu:tree" }),
        null,
      );
    },
  );

  it.each([true, false])(
    "browses one dormant project across hosts (active projects: %s)",
    (active) => {
      mount(null, {
        isMobile: false,
        list: active ? grouped : buildNewThreadCatalog([], [], []),
        hostPicker: {
          ...hosts(vi.fn()),
          catalogForHost: (id) =>
            buildNewThreadCatalog(
              !active && id === "srv_gpu"
                ? [
                    {
                      projectId: "fresh",
                      projectDisplayName: "fresh",
                      projectRootPath: "/srv/fresh",
                      projectKind: "git",
                    },
                  ]
                : [],
              [],
              [],
              id,
            ),
        },
      });
      openTarget();
      expect(row("Other projects")).toBeUndefined();
      row("fresh").focus();
      flush();
      expect(row("fresh").dataset.browsed).toBe("true");
      expect(picker()!.querySelector("[data-host-tag]")).toBeNull();
      expect(
        picker()!
          .querySelector('[data-column="places"]')
          ?.closest("[data-host-id]")
          ?.getAttribute("data-host-id"),
      ).toBe(active ? "" : "srv_gpu");
    },
  );

  it("offers a retry for an unavailable peer catalog and admits its first successful list", () => {
    const [ready, setReady] = createSignal(false);
    const retryProjects = vi.fn(() => setReady(true));
    mount(null, {
      isMobile: false,
      hostPicker: {
        ...hosts(vi.fn()),
        catalogForHost: (id) =>
          id === "srv_gpu" && !ready()
            ? { ...buildNewThreadCatalog([], [], [], id, false), retryProjects }
            : buildNewThreadCatalog([], [], [], id, true),
      },
    });
    openTarget();
    row("Retry").click();
    flush();
    expect(retryProjects).toHaveBeenCalledOnce();
    expect(row("Retry")).toBeUndefined();
  });

  it("opens an entirely dormant host list expanded and keeps its disclosure in arrow navigation", () => {
    const dormant = (hostId: string | null) =>
      buildNewThreadCatalog(
        [
          {
            projectId: "fresh",
            projectDisplayName: "fresh",
            projectRootPath: "/srv/fresh",
            projectKind: "git",
          },
        ],
        [],
        [],
        hostId,
      );
    mount(null, {
      isMobile: false,
      list: dormant(null),
      hostPicker: { ...hosts(vi.fn()), catalogForHost: dormant },
    });
    openTarget();
    const toggle = row("Other projects");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const column = picker()!.querySelector('[data-column="projects"]')!;
    expect(column.querySelectorAll('[aria-label^="Add project"]')).toHaveLength(3);
    expect(column.querySelectorAll("[data-picker-row]")).toHaveLength(3);
    search().focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(row("fresh"));
    press("ArrowUp");
    expect(document.activeElement).toBe(toggle);
    toggle.click();
    flush();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(picker()!.querySelector("[data-host-tag]")).toBeNull();
    search().focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(toggle);
    toggle.click();
    flush();
    press("ArrowDown");
    expect(document.activeElement).toBe(row("fresh"));
  });

  it("arrows between host groups and places without landing on header or star actions", () => {
    const peer = buildNewThreadCatalog(
      [],
      [{ ...grouped.locationById.get("tree")!.location, id: "srv_gpu:tree" }],
      [],
      "srv_gpu",
    );
    mount(
      { kind: "worktree", projectId: "ren" },
      { isMobile: false, hostPicker: { ...hosts(vi.fn()), catalogForHost: () => peer } },
    );
    openTarget();
    type(search(), "ren");
    const [local, remote] = picker()!.querySelectorAll<HTMLButtonElement>(
      '[data-column="projects"] [data-picker-row]',
    );
    search().focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(local);
    press("ArrowDown");
    expect(document.activeElement).toBe(remote);
    expect(picker()!.querySelector("[data-host-tag]")).toBeNull();
    expect(
      picker()!
        .querySelector('[data-column="places"]')
        ?.closest("[data-host-id]")
        ?.getAttribute("data-host-id"),
    ).toBe("srv_gpu");
    expect(picker()!.textContent).not.toContain("·");
    press("ArrowRight");
    expect(document.activeElement).toBe(row("New worktree"));
    press("ArrowLeft");
    expect(document.activeElement).toBe(remote);
    press("ArrowUp");
    expect(document.activeElement).toBe(local);
  });

  it("opens From branch or pull request in a form and steps back out of it on Escape", async () => {
    mount({ kind: "worktree", projectId: "ren", label: "ren" }, { isMobile: false });
    openTarget();
    row("From branch or pull request").click();
    flush();
    const form = () => document.querySelector('[role="dialog"][aria-label="New worktree in ren"]');
    await vi.waitFor(() => expect(form()).not.toBeNull());
    expect(expanded()).toBe("false");
    press("Escape");
    await vi.waitFor(() => expect(form()).toBeNull());
  });

  it("drills the phone sheet from Projects into a project's locations and its form, and back", async () => {
    const { onSelectLocation } = mount({ kind: "worktree", projectId: "ren", label: "ren" });
    openTarget();
    expect(sheetView()).toBe("places");
    expect(picker()!.textContent).toContain("Location in ren");

    picker()!.querySelector<HTMLButtonElement>("[data-crumb-back]")!.click();
    flush();
    expect(sheetView()).toBe("list");
    expect(row("Other projects")).toBeUndefined();
    row("fresh").click();
    flush();
    expect(sheetView()).toBe("places");
    expect(picker()!.textContent).toContain("Location in fresh");
    expect(onSelectLocation).not.toHaveBeenCalled();

    row("From branch or pull request").click();
    flush();
    await vi.waitFor(() => expect(sheetView()).toBe("form"));
    press("Escape");
    expect(sheetView()).toBe("places");
    row("New worktree").click();
    flush();
    expect(onSelectLocation).toHaveBeenLastCalledWith(
      { kind: "worktree", projectId: "fresh", label: "fresh" },
      null,
    );
  });

  it("keeps the phone sheet search focused while a query moves the sheet between pages", async () => {
    mount({ kind: "worktree", projectId: "ren", label: "ren" });
    openTarget();
    expect(sheetView()).toBe("places");
    search().focus();
    type(search(), "zzz");
    await frame();
    await frame();
    expect(sheetView()).toBe("list");
    expect(document.activeElement).toBe(search());
    type(search(), "ren");
    await frame();
    await frame();
    expect(sheetView()).toBe("places");
    expect(document.activeElement).toBe(search());
  });

  it("renders a host-only pill when no harnesses exist and switches hosts from its menu", async () => {
    const onChange = vi.fn();
    mount(
      { kind: "worktree", projectId: "ren", label: "ren", serverId: "srv_gpu" },
      { hostOnly: true, isMobile: false, hostPicker: hosts(onChange, "srv_gpu") },
    );
    expect(document.querySelector("[data-pill]")).toBeNull();
    const hostBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Host: GPU Box"]',
    )!;
    hostBtn.focus();
    hostBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    await frame();
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    expect(document.activeElement).toBe(items[1]);
    expect(items[1]?.tabIndex).toBe(0);
    expect(items[0]?.tabIndex).toBe(-1);
    press("ArrowUp");
    expect(document.activeElement).toBe(items[0]);
    press("ArrowUp");
    expect(document.activeElement).toBe(items[2]);
    press("Home");
    expect(document.activeElement).toBe(items[0]);
    press("l");
    expect(document.activeElement).toBe(items[2]);
    must(items[0], "first host menu item").click();
    expect(onChange).toHaveBeenCalledExactlyOnceWith(PRIMARY_HOST_VALUE);
  });

  it("closes the picker when its trigger is pressed again", () => {
    mount({ kind: "worktree", projectId: "ren", label: "ren" }, { isMobile: false });
    const pill = document.querySelector<HTMLButtonElement>('[data-pill="target"]')!;
    pill.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    pill.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    expect(pill.getAttribute("aria-expanded")).toBe("true");
    document.querySelector<HTMLElement>('[role="dialog"] button')!.focus();
    pill.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    pill.focus();
    pill.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    flush();
    expect(pill.getAttribute("aria-expanded")).toBe("false");
  });

  it.each([false, true])(
    "retains Add project across close/reopen and clears it on Cancel (mobile: %s)",
    async (isMobile) => {
      mount(null, { isMobile });
      const byName = (name: string) =>
        [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
          (el) => (el.getAttribute("aria-label") ?? el.textContent?.trim()) === name,
        );
      const pathInput = () => document.querySelector<HTMLInputElement>('[data-field="path"]');
      const openForm = async () => {
        openTarget();
        byName("Add project…")!.click();
        flush();
        await vi.waitFor(() => expect(pathInput()).toBeTruthy());
      };
      await openForm();
      const form = document.querySelector("form")!;
      expect(form.querySelectorAll('button[type="submit"]')).toHaveLength(1);
      type(pathInput()!, "~/Developer/kept");
      byName(isMobile ? "Close location picker" : "Close Add project")!.click();
      flush();
      await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
      await openForm();
      expect(pathInput()!.value).toBe("~/Developer/kept");
      byName("Cancel")!.click();
      flush();
      await vi.waitFor(() => expect(pathInput()).toBeNull());
      if (!isMobile) openTarget();
      await vi.waitFor(() => expect(byName("Add project…")).toBeTruthy());
      byName("Add project…")!.click();
      flush();
      await vi.waitFor(() => expect(pathInput()?.value).toBe(""));
    },
  );

  it("keeps the draft and primary untouched when the starred peer disconnects in its base form", async () => {
    const tree = grouped.locationById.get("tree")!.location;
    const peer = buildNewThreadCatalog(
      [],
      [{ ...tree, id: "srv_gpu:tree", workspaceDirectory: "/srv/tree", worktreeSlug: "feature" }],
      [],
      "srv_gpu",
    );
    let online = true;
    const [star, setStar] = createSignal<string | null>(null);
    const remote = {
      ...OFFLINE_HOST,
      suggestBranches: vi.fn(async () => ["trunk"]),
      setWorktreeBaseBranch: vi.fn(async () => {}),
    };
    const primary = {
      suggestBranches: vi.fn(async () => []),
      setWorktreeBaseBranch: vi.fn(async () => {}),
      setDefaultProject: vi.fn(),
      setProjectLocation: vi.fn(),
    };
    const onChange = vi.fn();
    const initial = { kind: "workspace" as const, projectId: "ren", workspaceId: "tree" };
    const { loc, onSelectLocation } = mount(initial, {
      isMobile: false,
      host: primary,
      defaults: { ...primary, defaultProjectId: null, locations: {} },
      hostPicker: {
        ...hosts(onChange),
        catalogForHost: (id) => (id === "srv_gpu" ? peer : buildNewThreadCatalog([], [], [], id)),
        projectsHostFor: (id) => (id === "srv_gpu" && online ? remote : OFFLINE_HOST),
        defaultsForHost: (id) =>
          id === "srv_gpu" && online
            ? {
                get defaultProjectId() {
                  return star();
                },
                locations: {},
                setDefaultProject: setStar,
                setProjectLocation: vi.fn(),
              }
            : null,
      },
    });
    openTarget();
    const group = picker()!.querySelector('[data-column="projects"] [data-host-id="srv_gpu"]')!;
    group.querySelector<HTMLButtonElement>("[data-picker-row]")!.click();
    flush();
    group.querySelector<HTMLButtonElement>("button[aria-pressed]")!.click();
    flush();
    expect(untrack(star)).toBe("ren");
    picker()!
      .querySelector<HTMLButtonElement>('[aria-label="Change base branch of feature"]')!
      .click();
    await vi.waitFor(() =>
      expect(remote.suggestBranches).toHaveBeenCalledWith("/srv/tree", "", true),
    );
    const form = document.querySelector<HTMLFormElement>('[data-host-id="srv_gpu"] form')!;
    type(form.querySelector<HTMLInputElement>('[data-field="baseRef"]')!, "trunk");
    online = false;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    flush();
    expect(remote.setWorktreeBaseBranch).not.toHaveBeenCalled();
    for (const action of Object.values(primary)) expect(action).not.toHaveBeenCalled();
    expect(loc()).toEqual(initial);
    expect(untrack(star)).toBe("ren");
    expect(onChange).not.toHaveBeenCalled();
    expect(onSelectLocation).not.toHaveBeenCalled();
  });

  it("targets an empty peer's add form without switching hosts until it succeeds", async () => {
    const onChange = vi.fn();
    const added = { kind: "directory" as const, directoryPath: "/srv/repo", serverId: "srv_gpu" };
    const remote = {
      ...OFFLINE_HOST,
      addProject: vi.fn(async () => added),
      suggestDirectories: async () => [],
      inspectPath: async (path: string) => ({
        path,
        exists: true,
        isDirectory: true,
        isGit: false,
        branch: null,
        repoRoot: null,
      }),
    };
    const { onSelectLocation } = mount(null, {
      list: buildNewThreadCatalog([], [], []),
      isMobile: false,
      hostPicker: {
        ...hosts(onChange),
        projectsHostFor: (id) => (id === "srv_gpu" ? remote : OFFLINE_HOST),
      },
    });
    openTarget();
    const group = picker()!.querySelector('[data-host-id="srv_gpu"]')!;
    expect(group.querySelector("[data-picker-row]")).toBeTruthy();
    group.querySelector<HTMLButtonElement>('button[aria-label*="GPU Box"]')!.click();
    flush();
    const field = () => document.querySelector<HTMLInputElement>('[data-field="path"]');
    await vi.waitFor(() => expect(field()).toBeTruthy());
    expect(onChange).not.toHaveBeenCalled();
    expect(onSelectLocation).not.toHaveBeenCalled();
    type(field()!, "/srv/repo");
    await vi.waitFor(() =>
      expect(document.querySelector('[data-add-directory-option="true"]')).toBeTruthy(),
    );
    document.querySelector<HTMLButtonElement>('[data-add-directory-option="true"]')!.click();
    flush();
    await vi.waitFor(() => expect(remote.addProject).toHaveBeenCalledWith("/srv/repo"));
    expect(onSelectLocation).toHaveBeenCalledExactlyOnceWith(added, null);
  });

  it("cues Add project on the first run, adds a typed directory, and keeps the list while offline", async () => {
    const empty = buildNewThreadCatalog([], [], []);
    mount(null, { list: empty, isMobile: false, connected: false });
    const pill = document.querySelector<HTMLButtonElement>('[data-pill="target"]')!;
    expect(pill.textContent).toContain("Add project");
    pill.click();
    flush();
    await vi.waitFor(() => expect(search()).toBeTruthy());
    expect(picker()!.textContent).toContain("No projects yet");
    dispose?.();
    document.body.replaceChildren();

    const { fake, onSelectLocation } = mount(null, {
      list: empty,
      isMobile: false,
      host: {
        addProject: vi.fn(async (path: string) => ({
          kind: "directory" as const,
          directoryPath: path,
        })),
        suggestDirectories: vi.fn(async () => ["/Users/h/project", "/Users/h/project-two"]),
        inspectPath: vi.fn(async (path: string) => ({
          path,
          exists: true,
          isDirectory: true,
          isGit: true,
          branch: "main",
          repoRoot: path,
        })),
      },
    });
    expect(document.querySelector('[data-pill="target"]')!.getAttribute("aria-label")).toBe(
      "Add project",
    );
    expect(document.querySelector('[data-pill="target"]')!.getAttribute("data-tooltip")).toBeNull();
    expect(document.querySelector<HTMLElement>('[data-pill="target"]')!.dataset.projectCue).toBe(
      "primary",
    );
    openTarget();
    await vi.waitFor(() => expect(document.querySelector('[data-field="path"]')).toBeTruthy());
    type(document.querySelector<HTMLInputElement>('[data-field="path"]')!, "/Users/h/project/");
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(2));
    expect(fake.inspectPath).toHaveBeenLastCalledWith("/Users/h/project");
    document.querySelector<HTMLButtonElement>('[data-add-directory-option="true"]')!.click();
    flush();
    await vi.waitFor(() => expect(fake.addProject).toHaveBeenCalledWith("/Users/h/project/"));
    await vi.waitFor(() => expect(onSelectLocation).toHaveBeenCalled());
  });

  it("opens from setup without a duplicate trigger and restores the picker after setup", async () => {
    const [setupStep, setSetupStep] = createSignal<"pending" | HTMLButtonElement>();
    const [request, setRequest] = createSignal<{ seq: number; byKeyboard: boolean } | null>(null);
    const [catalog, setCatalog] = createSignal(buildNewThreadCatalog([], [], []));
    mount(null, {
      isMobile: false,
      get list() {
        return catalog();
      },
      get projectSetup() {
        return setupStep();
      },
      get openRequest() {
        return request();
      },
    });
    const trigger = () => document.querySelector('[data-pill="target"]');
    expect(trigger()).toBeTruthy();
    setSetupStep("pending");
    flush();
    expect(trigger()).toBeNull();
    const setup = document.createElement("button");
    document.body.append(setup);
    setSetupStep(setup);
    flush();
    expect(trigger()).toBeNull();
    setRequest({ seq: 1, byKeyboard: true });
    flush();
    await vi.waitFor(() => expect(document.querySelector('[data-field="path"]')).toBeTruthy());
    press("Escape");
    await frame();
    expect(document.querySelector('[data-field="path"]')).toBeNull();
    setSetupStep(undefined);
    flush();
    expect(trigger()).toBeTruthy();
    setSetupStep(setup);
    setCatalog(grouped);
    flush();
    openTarget();
    await vi.waitFor(() => expect(search()).toBeTruthy());
  });

  it("keeps the cross-host picker available while setup owns Add project", () => {
    mount(null, {
      isMobile: false,
      list: buildNewThreadCatalog([], [], []),
      projectSetup: document.createElement("button"),
      hostPicker: hosts(vi.fn()),
    });
    openTarget();
    expect(picker()!.querySelector('[aria-label="Add project on GPU Box"]')).toBeTruthy();
  });

  it("never injects desktop SectionHeaders or browsed highlights while the mobile sheet is exiting", async () => {
    vi.useFakeTimers();
    try {
      mount({ kind: "workspace", workspaceId: "root", projectId: "ren" }, { isMobile: true });
      document
        .querySelector<HTMLButtonElement>('[data-pill="target"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      await vi.advanceTimersByTimeAsync(50);
      expect(picker()).not.toBeNull();
      expect(locationsTitle()).not.toContain("Location in ren");

      row("New worktree").click();
      flush();
      await Promise.resolve();
      expect(picker()).not.toBeNull();
      expect(locationsTitle()).not.toContain("Location in ren");
      expect(picker()!.querySelectorAll("[data-browsed='true']")).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(500);
      expect(picker()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("focuses search on coarse-pointer keyboard open, remembers browsed column focus, reveals target, and ignores modified arrows", async () => {
    stubMatchMedia((query) => query === "(pointer: coarse)");
    const scrollIntoView = vi.fn();
    const prevScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      mount({ kind: "workspace", workspaceId: "root", projectId: "ren" }, { isMobile: false });
      const pill = document.querySelector<HTMLButtonElement>('[data-pill="target"]')!;
      pill.focus();
      pill.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      await frame();
      const searchEl = () =>
        document.querySelector<HTMLInputElement>(
          'input[aria-label="Search projects or worktrees"]',
        );
      expect(document.activeElement).not.toBe(searchEl());

      pill.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      flush();
      pill.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
      flush();
      await frame();
      expect(document.activeElement).toBe(searchEl());

      const mainRow = row("Main checkout");
      mainRow.focus();
      const modified = new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      mainRow.dispatchEvent(modified);
      expect(modified.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(mainRow);

      const modifiedVertical = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      mainRow.dispatchEvent(modifiedVertical);
      expect(modifiedVertical.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(mainRow);

      scrollIntoView.mockClear();
      const imeLeft = new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(imeLeft, "keyCode", { value: 229 });
      mainRow.dispatchEvent(imeLeft);
      expect(imeLeft.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(mainRow);

      mainRow.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
      );
      expect(document.activeElement).not.toBe(mainRow);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

      const focusedProject = document.activeElement as HTMLElement;
      focusedProject.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
      expect(document.activeElement).toBe(mainRow);
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    } finally {
      Element.prototype.scrollIntoView = prevScrollIntoView;
    }
  });

  it("respects pointer vs keyboard openRequest on coarse pointers", async () => {
    stubMatchMedia((query) => query === "(pointer: coarse)");
    const [req, setReq] = createSignal<{ seq: number; byKeyboard: boolean } | null>(null);
    const catalog = buildNewThreadCatalog(
      [
        {
          projectId: "ren",
          projectDisplayName: "ren",
          projectRootPath: "/Users/h/ren",
          projectKind: "git",
        },
      ],
      [],
      [],
    );
    dispose = render(
      () => (
        <NewThreadLocationBar
          catalog={catalog}
          location={null}
          chosenLocation={null}
          worktreeOptions={null}
          draftWorktreeOptions={null}
          defaultBaseBranch={() => "main"}
          host={
            {
              addProject: vi.fn(),
              createProject: vi.fn(),
              cloneProject: vi.fn(),
              inspectPath: vi.fn(),
              browseFolder: vi.fn(),
              setDefaultBaseBranch: vi.fn(),
              listBranches: vi.fn(),
              listPullRequests: vi.fn(),
            } as never
          }
          connected
          isMobile={false}
          openRequest={req()}
          onSelectLocation={() => {}}
        />
      ),
      document.body,
    );

    setReq({ seq: 1, byKeyboard: false });
    flush();
    await frame();
    const searchEl = () =>
      document.querySelector<HTMLInputElement>('input[aria-label="Search projects or worktrees"]');
    expect(searchEl()).not.toBeNull();
    expect(document.activeElement).not.toBe(searchEl());

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    setReq({ seq: 2, byKeyboard: true });
    flush();
    await frame();
    expect(document.activeElement).toBe(searchEl());
  });

  it("anchors the portaled target picker flush-left above the trigger inside main and flips below when top chrome crowds it", () => {
    stubAnimate();
    const prevInnerWidth = window.innerWidth;
    const prevInnerHeight = window.innerHeight;
    const prevOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    const prevOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

    const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
      toJSON: () => ({}),
    });

    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 768 });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute("data-popover") ? 516 : 136;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute("data-popover") ? 344 : 32;
      },
    });

    try {
      const main = document.createElement("main");
      const topBar = document.createElement("header");
      topBar.setAttribute("data-top-bar-header", "");
      topBar.setAttribute("data-popover-clip-top", "");
      main.append(topBar);
      document.body.append(main);

      let mainBox = rect(240, 0, 504, 768);
      let triggerBox = rect(252, 420, 136, 32);
      let topBarBox = rect(240, 0, 504, 52);
      main.getBoundingClientRect = () => mainBox;
      topBar.getBoundingClientRect = () => topBarBox;

      dispose = render(
        () => (
          <NewThreadLocationBar
            catalog={grouped}
            location={null}
            chosenLocation={null}
            worktreeOptions={null}
            draftWorktreeOptions={null}
            defaultBaseBranch={() => "main"}
            host={OFFLINE_HOST}
            connected
            isMobile={false}
            onSelectLocation={() => {}}
          />
        ),
        main,
      );

      const pill = main.querySelector<HTMLButtonElement>('[data-pill="target"]')!;
      pill.getBoundingClientRect = () => triggerBox;
      pill.style.width = "136px";
      pill.style.height = "32px";

      openTarget();
      const pop = picker()!;
      expect(pop.closest("main")).toBeNull();
      expect(main.contains(pop)).toBe(false);
      expect(document.body.contains(pop)).toBe(true);
      expect(pop.style.left).toBe("252px");
      expect(pop.style.bottom).toBe("356px");
      expect(pop.style.top).toBe("");
      expect(pop.style.height).toBe("344px");
      expect(pop.style.maxWidth).toBe("480px");
      expect(pop.style.getPropertyValue("--popover-origin")).toBe("68px bottom");
      expect(pop.style.getPropertyValue("--popover-shift")).toBe("4px");

      pill.click();
      flush();
      dispose();
      dispose = null;
      document.body.replaceChildren();

      Object.defineProperty(window, "innerHeight", { configurable: true, value: 480 });
      mainBox = rect(240, 0, 560, 480);
      triggerBox = rect(272, 210, 136, 32);
      topBarBox = rect(240, 0, 560, 56);
      main.replaceChildren(topBar);
      document.body.append(main);

      dispose = render(
        () => (
          <NewThreadLocationBar
            catalog={grouped}
            location={null}
            chosenLocation={null}
            worktreeOptions={null}
            draftWorktreeOptions={null}
            defaultBaseBranch={() => "main"}
            host={OFFLINE_HOST}
            connected
            isMobile={false}
            onSelectLocation={() => {}}
          />
        ),
        main,
      );

      const shortPill = main.querySelector<HTMLButtonElement>('[data-pill="target"]')!;
      shortPill.getBoundingClientRect = () => triggerBox;
      shortPill.style.width = "136px";
      shortPill.style.height = "32px";

      openTarget();
      const flipped = picker()!;
      expect(flipped.style.left).toBe("272px");
      expect(flipped.style.top).toBe("250px");
      expect(flipped.style.bottom).toBe("");
      expect(flipped.style.height).toBe("218px");
      expect(flipped.style.maxWidth).toBe("536px");
      expect(flipped.style.getPropertyValue("--popover-origin")).toBe("68px top");
      expect(flipped.style.getPropertyValue("--popover-shift")).toBe("-4px");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: prevInnerWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: prevInnerHeight });
      if (prevOffsetWidth)
        Object.defineProperty(HTMLElement.prototype, "offsetWidth", prevOffsetWidth);
      if (prevOffsetHeight) {
        Object.defineProperty(HTMLElement.prototype, "offsetHeight", prevOffsetHeight);
      }
    }
  });

  it("keeps ArrowDown column navigation working after transitioning from popover to sheet", async () => {
    vi.useFakeTimers();
    try {
      stubAnimate();
      const [isMobile, setIsMobile] = createSignal(false);
      dispose = render(
        () => (
          <NewThreadLocationBar
            catalog={grouped}
            location={{ kind: "worktree", projectId: "ren", label: "ren" }}
            chosenLocation={{ kind: "worktree", projectId: "ren", label: "ren" }}
            worktreeOptions={null}
            draftWorktreeOptions={null}
            defaultBaseBranch={() => "main"}
            host={OFFLINE_HOST}
            connected
            isMobile={isMobile()}
            onSelectLocation={() => {}}
          />
        ),
        document.body,
      );

      openTarget();
      expect(picker()).not.toBeNull();

      setIsMobile(true);
      flush();
      await vi.advanceTimersByTimeAsync(400);

      const sheet = document.querySelector<HTMLElement>(
        '[role="dialog"][aria-label="Choose location"]',
      );
      expect(sheet).not.toBeNull();
      const search = sheet!.querySelector<HTMLInputElement>(
        'input[aria-label="Search projects or worktrees"]',
      );
      expect(search).not.toBeNull();
      search!.focus();
      expect(document.activeElement).toBe(search);

      search!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      expect(document.activeElement).not.toBe(search);
      expect(sheet!.contains(document.activeElement)).toBe(true);
      expect(document.activeElement?.tagName).toBe("BUTTON");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders a removable folder chip when an explicit folder is set and restores focus on keyboard removal", () => {
    const [folderName, setFolderName] = createSignal<string | null>("ren");
    const [hostOnly, setHostOnly] = createSignal(false);
    const onClearFolder = vi.fn(() => setFolderName(null));
    dispose = render(
      () => (
        <NewThreadLocationBar
          catalog={grouped}
          location={{ kind: "worktree", projectId: "ren", label: "ren" }}
          chosenLocation={{ kind: "worktree", projectId: "ren", label: "ren" }}
          worktreeOptions={null}
          draftWorktreeOptions={null}
          defaultBaseBranch={() => "main"}
          host={OFFLINE_HOST}
          hostOnly={hostOnly()}
          connected
          isMobile={false}
          folderName={folderName()}
          onClearFolder={onClearFolder}
          onSelectLocation={() => {}}
        />
      ),
      document.body,
    );

    const chip = document.querySelector<HTMLElement>("[data-folder-chip]");
    expect(chip).not.toBeNull();
    expect(chip!.textContent).toContain("ren");
    const removeBtn = chip!.querySelector<HTMLButtonElement>(
      'button[aria-label="Start in Inbox instead"]',
    );
    expect(removeBtn).not.toBeNull();
    expect(removeBtn!.dataset.tooltip).toBe("Start in Inbox instead");

    setHostOnly(true);
    flush();
    expect(document.querySelector("[data-folder-chip]")).toBeNull();
    setHostOnly(false);
    flush();

    const liveRemove = document.querySelector<HTMLButtonElement>(
      '[data-folder-chip] button[aria-label="Start in Inbox instead"]',
    )!;
    liveRemove.focus();
    liveRemove.click();
    flush();
    expect(onClearFolder).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-folder-chip]")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-pill="target"]'));
  });

  it.each([false, true])(
    "freezes project order, dormant membership, worktree order, and browseId while open (mobile: %s) and refreshes on reopen",
    (isMobile) => {
      stubAnimate();
      const baseProjects = [
        {
          projectId: "alpha",
          projectDisplayName: "alpha",
          projectRootPath: "/Users/h/alpha",
          projectKind: "git",
        },
        {
          projectId: "beta",
          projectDisplayName: "beta",
          projectRootPath: "/Users/h/beta",
          projectKind: "non_git",
        },
        {
          projectId: "dormant",
          projectDisplayName: "dormant",
          projectRootPath: "/Users/h/dormant",
          projectKind: "non_git",
        },
      ] as unknown as Project[];
      const baseWorkspaces = [
        {
          id: "alpha-root",
          projectId: "alpha",
          projectDisplayName: "alpha",
          projectRootPath: "/Users/h/alpha",
          projectKind: "git",
          name: "alpha",
          workspaceKind: "local_checkout",
          workspaceDirectory: "/Users/h/alpha",
          branch: "main",
        },
        {
          id: "alpha-wt1",
          projectId: "alpha",
          projectDisplayName: "alpha",
          projectRootPath: "/Users/h/alpha",
          projectKind: "git",
          name: "wt-one",
          workspaceKind: "worktree",
          workspaceDirectory: "/Users/h/.ren-daemon/worktrees/a/wt-one",
          worktreeSlug: "wt-one",
          branch: "wt-one",
        },
        {
          id: "alpha-wt2",
          projectId: "alpha",
          projectDisplayName: "alpha",
          projectRootPath: "/Users/h/alpha",
          projectKind: "git",
          name: "wt-two",
          workspaceKind: "worktree",
          workspaceDirectory: "/Users/h/.ren-daemon/worktrees/a/wt-two",
          worktreeSlug: "wt-two",
          branch: "wt-two",
        },
        {
          id: "beta-root",
          projectId: "beta",
          projectDisplayName: "beta",
          projectRootPath: "/Users/h/beta",
          projectKind: "non_git",
          name: "beta",
          workspaceKind: "directory",
          workspaceDirectory: "/Users/h/beta",
        },
      ] as unknown as Location[];
      const initialCatalog = buildNewThreadCatalog(baseProjects, baseWorkspaces, [
        { id: "t1", workspaceId: "alpha-wt1", updatedAt: "2026-12-13T12:00:00.000Z" },
        { id: "t2", workspaceId: "alpha-wt2", updatedAt: "2026-12-13T11:00:00.000Z" },
        { id: "t3", workspaceId: "beta-root", updatedAt: "2026-12-13T10:00:00.000Z" },
      ] as unknown as Thread[]);
      const mutatedCatalog = buildNewThreadCatalog(
        baseProjects,
        [
          ...baseWorkspaces,
          {
            id: "dormant-root",
            projectId: "dormant",
            projectDisplayName: "dormant",
            projectRootPath: "/Users/h/dormant",
            projectKind: "non_git",
            name: "dormant",
            workspaceKind: "directory",
            workspaceDirectory: "/Users/h/dormant",
          } as unknown as Location,
        ],
        [
          { id: "t1", workspaceId: "alpha-wt1", updatedAt: "2026-12-13T12:00:00.000Z" },
          { id: "t2", workspaceId: "alpha-wt2", updatedAt: "2026-12-13T14:00:00.000Z" },
          { id: "t3", workspaceId: "beta-root", updatedAt: "2026-12-13T15:00:00.000Z" },
          { id: "t4", workspaceId: "dormant-root", updatedAt: "2026-12-13T16:00:00.000Z" },
        ] as unknown as Thread[],
      );
      const [catalog, setCatalog] = createSignal(initialCatalog);
      const [loc, setLoc] = createSignal<NewThreadLocation | null>(null);
      const onSelectLocation = vi.fn((next: NewThreadLocation) => setLoc(next));
      dispose = render(
        () => (
          <NewThreadLocationBar
            catalog={catalog()}
            location={loc()}
            chosenLocation={loc()}
            worktreeOptions={null}
            draftWorktreeOptions={null}
            defaultBaseBranch={() => "main"}
            host={OFFLINE_HOST}
            connected
            isMobile={isMobile}
            onSelectLocation={onSelectLocation}
          />
        ),
        document.body,
      );

      const visibleProjectTexts = () => {
        const dialog = picker()!;
        const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button")];
        return buttons
          .filter(
            (b) =>
              b.textContent?.startsWith("alpha") ||
              b.textContent?.startsWith("beta") ||
              b.textContent?.startsWith("dormant"),
          )
          .filter((b) => !b.closest('[aria-hidden="true"]'))
          .map((b) => b.textContent ?? "");
      };
      const visibleWorktreeTexts = () => {
        const col = picker()?.querySelector('[data-column="places"]');
        if (!col) return [];
        return [...col.querySelectorAll<HTMLButtonElement>("button")]
          .filter((b) => b.textContent?.startsWith("wt-"))
          .map((b) => b.textContent ?? "");
      };

      openTarget();
      expect(visibleProjectTexts().map((s) => s.replace(/~\/.*$/, ""))).toEqual([
        "alpha",
        "beta",
        "dormant",
      ]);
      expect(row("Other projects")).toBeUndefined();
      expect([locationsTitle(), visibleWorktreeTexts()]).toEqual(
        isMobile ? ["", []] : ["Location in alpha", ["wt-one", "wt-two"]],
      );

      setCatalog(mutatedCatalog);
      flush();

      expect(visibleProjectTexts().map((s) => s.replace(/~\/.*$/, ""))).toEqual([
        "alpha",
        "beta",
        "dormant",
      ]);
      expect(row("Other projects")).toBeUndefined();
      expect([locationsTitle(), visibleWorktreeTexts()]).toEqual(
        isMobile ? ["", []] : ["Location in alpha", ["wt-one", "wt-two"]],
      );

      const secondProject = [...picker()!.querySelectorAll<HTMLButtonElement>("button")].filter(
        (b) => b.textContent?.startsWith("alpha") || b.textContent?.startsWith("beta"),
      )[1];
      must(secondProject, "second project row").click();
      flush();
      expect(onSelectLocation).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "beta" }),
        null,
      );

      openTarget();
      expect(visibleProjectTexts().map((s) => s.replace(/~\/.*$/, ""))).toEqual([
        "dormant",
        "beta",
        "alpha",
      ]);
    },
  );

  it("keeps LocationHostMenu option order pinned while open and updates disabled state in place", () => {
    stubAnimate();
    const initialOptions = buildHostOptions({
      primaryLabel: "Mac Studio",
      remoteHosts: [
        { serverId: "srv_gpu", label: "GPU Box" },
        { serverId: "srv_lab", label: "Lab Mini" },
      ],
    });
    const [hostValue, setHostValue] = createSignal("srv_gpu");
    const [hostOptions, setHostOptions] = createSignal(initialOptions);
    const onChange = vi.fn((next: string) => setHostValue(next));
    dispose = render(
      () => (
        <NewThreadLocationBar
          catalog={grouped}
          location={null}
          chosenLocation={null}
          worktreeOptions={null}
          draftWorktreeOptions={null}
          defaultBaseBranch={() => "main"}
          host={OFFLINE_HOST}
          hostOnly
          hostPicker={{
            ...hosts(onChange),
            value: hostValue(),
            label: "GPU Box",
            isRemote: true,
            options: hostOptions(),
            onChange,
          }}
          connected
          isMobile={false}
          onSelectLocation={() => {}}
        />
      ),
      document.body,
    );

    const trigger = document.querySelector<HTMLButtonElement>("[data-host-picker]")!;
    trigger.click();
    flush();
    const menuRows = () => [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    ];
    const menuLabels = () =>
      menuRows().map((el) => el.querySelector('[translate="no"]')?.textContent ?? el.textContent);
    expect(menuLabels()).toEqual(["Mac Studio", "GPU Box", "Lab Mini"]);

    setHostOptions([
      ...buildHostOptions({
        primaryLabel: "Mac Studio",
        remoteHosts: [{ serverId: "srv_alpha", label: "Alpha Box" }],
      }),
      { value: "srv_gpu", label: "GPU Box", online: false, disabled: true },
    ]);
    flush();

    expect(menuLabels()).toEqual(["Mac Studio", "GPU Box", "Lab Mini"]);
    expect(menuRows()[1]?.disabled).toBe(true);
    expect(menuRows()[1]?.textContent).toContain("Offline");
    expect(menuRows()[1]?.querySelector("svg.lucide-server-off")).not.toBeNull();
    expect(menuRows()[2]?.disabled).toBe(true);

    trigger.click();
    flush();
    trigger.click();
    flush();
    expect(menuLabels()).toEqual(["Mac Studio", "Alpha Box", "GPU Box"]);
  });

  it("shows live retry countdown for never-connected reg: peers in LocationPicker and LocationHostMenu", () => {
    vi.useFakeTimers();
    try {
      const baseTime = Date.parse("2026-12-20T10:00:00.000Z");
      vi.setSystemTime(baseTime);
      const pendingPeer = {
        registrationId: "reg_staging",
        serverId: null,
        label: "staging-gpu",
        source: { id: "manual", key: "k-staging" },
        metadata: {},
        enabled: true,
        status: "offline" as const,
        targetDescription: "wss://staging-gpu.tail7d459a.ts.net:5173",
        lastOnlineAt: null,
        nextRetryAt: new Date(baseTime + 9000).toISOString(),
        error: null,
      };
      const options = buildHostOptions({
        primaryLabel: "Mac Studio",
        remoteHosts: [pendingPeer],
        isOnline: () => false,
      }).map((option) => (option.online ? option : { ...option, disabled: true }));

      mount(null, {
        isMobile: false,
        hostPicker: {
          ...hosts(vi.fn()),
          options,
        },
      });
      openTarget();
      const column = picker()!.querySelector('[data-column="projects"]')!;
      expect(column.textContent).toContain("staging-gpu");
      expect(column.textContent).toContain("Retrying in 9s");
      expect(column.querySelector('circle[fill="var(--warn)"]')).not.toBeNull();

      vi.advanceTimersByTime(3000);
      flush();
      expect(column.textContent).toContain("Retrying in 6s");

      dispose?.();
      dispose = null;
      document.body.replaceChildren();

      mount(null, {
        isMobile: false,
        hostOnly: true,
        hostPicker: {
          ...hosts(vi.fn()),
          value: "__self__",
          label: "Mac Studio",
          isRemote: false,
          options,
        },
      });
      const hostTrigger = document.querySelector<HTMLButtonElement>("[data-host-picker]")!;
      hostTrigger.click();
      flush();
      const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
      expect(rows[1]?.textContent).toContain("staging-gpu");
      expect(rows[1]?.textContent).toContain("Retrying in 6s");
      expect(rows[1]?.querySelector('circle[fill="var(--warn)"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not recapture catalog when a peer connects on primary, and waits for initial remote catalog before freezing", () => {
    stubAnimate();
    const baseProjects = [
      {
        projectId: "alpha",
        projectDisplayName: "alpha",
        projectRootPath: "/Users/h/alpha",
        projectKind: "non_git",
      },
      {
        projectId: "beta",
        projectDisplayName: "beta",
        projectRootPath: "/Users/h/beta",
        projectKind: "non_git",
      },
    ] as unknown as Project[];
    const baseWorkspaces = [
      {
        id: "alpha-root",
        projectId: "alpha",
        projectDisplayName: "alpha",
        projectRootPath: "/Users/h/alpha",
        projectKind: "non_git",
        name: "alpha",
        workspaceKind: "directory",
        workspaceDirectory: "/Users/h/alpha",
      },
      {
        id: "beta-root",
        projectId: "beta",
        projectDisplayName: "beta",
        projectRootPath: "/Users/h/beta",
        projectKind: "non_git",
        name: "beta",
        workspaceKind: "directory",
        workspaceDirectory: "/Users/h/beta",
      },
    ] as unknown as Location[];
    const primaryInitial = buildNewThreadCatalog(baseProjects, baseWorkspaces, [
      { id: "t1", workspaceId: "alpha-root", updatedAt: "2026-12-13T12:00:00.000Z" },
      { id: "t2", workspaceId: "beta-root", updatedAt: "2026-12-13T11:00:00.000Z" },
    ] as unknown as Thread[]);
    const primarySwapped = buildNewThreadCatalog(baseProjects, baseWorkspaces, [
      { id: "t1", workspaceId: "alpha-root", updatedAt: "2026-12-13T12:00:00.000Z" },
      { id: "t2", workspaceId: "beta-root", updatedAt: "2026-12-13T15:00:00.000Z" },
    ] as unknown as Thread[]);
    const emptyRemote = buildNewThreadCatalog([], [], [], "srv_gpu", false);
    const stagedProjectsRemote = buildNewThreadCatalog(
      [
        {
          projectId: "demo-a",
          projectDisplayName: "demo-a",
          projectRootPath: "/srv/demo-a",
          projectKind: "git",
        },
        {
          projectId: "demo-b",
          projectDisplayName: "demo-b",
          projectRootPath: "/srv/demo-b",
          projectKind: "non_git",
        },
      ] as unknown as Project[],
      [],
      [],
      "srv_gpu",
      false,
    );
    const loadedRemote = buildNewThreadCatalog(
      [
        {
          projectId: "demo-a",
          projectDisplayName: "demo-a",
          projectRootPath: "/srv/demo-a",
          projectKind: "git",
        },
        {
          projectId: "demo-b",
          projectDisplayName: "demo-b",
          projectRootPath: "/srv/demo-b",
          projectKind: "non_git",
        },
      ] as unknown as Project[],
      [
        {
          id: "demo-a-wt",
          projectId: "demo-a",
          projectDisplayName: "demo-a",
          projectRootPath: "/srv/demo-a",
          projectKind: "git",
          name: "feature",
          workspaceKind: "worktree",
          workspaceDirectory: "/srv/.ren-daemon/worktrees/d/feature",
          worktreeSlug: "feature",
          branch: "feature",
        },
        {
          id: "demo-b-root",
          projectId: "demo-b",
          projectDisplayName: "demo-b",
          projectRootPath: "/srv/demo-b",
          projectKind: "non_git",
          name: "demo-b",
          workspaceKind: "directory",
          workspaceDirectory: "/srv/demo-b",
        },
      ] as unknown as Location[],
      [
        { id: "g1", workspaceId: "demo-a-wt", updatedAt: "2026-12-13T11:00:00.000Z" },
        { id: "g2", workspaceId: "demo-b-root", updatedAt: "2026-12-13T12:00:00.000Z" },
      ] as unknown as Thread[],
      "srv_gpu",
      true,
    );
    const swappedRemote = buildNewThreadCatalog(
      [
        {
          projectId: "demo-a",
          projectDisplayName: "demo-a",
          projectRootPath: "/srv/demo-a",
          projectKind: "git",
        },
        {
          projectId: "demo-b",
          projectDisplayName: "demo-b",
          projectRootPath: "/srv/demo-b",
          projectKind: "non_git",
        },
      ] as unknown as Project[],
      [
        {
          id: "demo-a-wt",
          projectId: "demo-a",
          projectDisplayName: "demo-a",
          projectRootPath: "/srv/demo-a",
          projectKind: "git",
          name: "feature",
          workspaceKind: "worktree",
          workspaceDirectory: "/srv/.ren-daemon/worktrees/d/feature",
          worktreeSlug: "feature",
          branch: "feature",
        },
        {
          id: "demo-b-root",
          projectId: "demo-b",
          projectDisplayName: "demo-b",
          projectRootPath: "/srv/demo-b",
          projectKind: "non_git",
          name: "demo-b",
          workspaceKind: "directory",
          workspaceDirectory: "/srv/demo-b",
        },
      ] as unknown as Location[],
      [
        { id: "g1", workspaceId: "demo-a-wt", updatedAt: "2026-12-13T16:00:00.000Z" },
        { id: "g2", workspaceId: "demo-b-root", updatedAt: "2026-12-13T12:00:00.000Z" },
      ] as unknown as Thread[],
      "srv_gpu",
      true,
    );

    const [catalog, setCatalog] = createSignal(primaryInitial);
    const [peerOnline, setPeerOnline] = createSignal(false);
    const [remote, setRemote] = createSignal(emptyRemote);

    dispose = render(
      () => (
        <NewThreadLocationBar
          catalog={catalog()}
          location={null}
          chosenLocation={null}
          worktreeOptions={null}
          draftWorktreeOptions={null}
          defaultBaseBranch={() => "main"}
          host={OFFLINE_HOST}
          hostPicker={
            peerOnline()
              ? {
                  ...hosts(vi.fn()),
                  catalogForHost: (id) =>
                    id === "srv_gpu" ? remote() : buildNewThreadCatalog([], [], [], id),
                }
              : null
          }
          connected
          isMobile={false}
          onSelectLocation={() => {}}
        />
      ),
      document.body,
    );

    const projectNames = () =>
      [...must(picker() ?? undefined, "picker").querySelectorAll<HTMLButtonElement>("button")]
        .filter((b) => /^(alpha|beta|demo-a|demo-b)/.test(b.textContent ?? ""))
        .map((b) => (b.textContent ?? "").replace(/(~\/|\/).*$/, ""));

    openTarget();
    expect(projectNames()).toEqual(["alpha", "beta"]);

    setCatalog(primarySwapped);
    setPeerOnline(true);
    flush();
    expect(projectNames()).toEqual(["alpha", "beta"]);

    expect(picker()!.textContent).not.toContain("GPU Box");
    openTarget();
    openTarget();
    expect(picker()!.textContent).toContain("GPU Box");
    setRemote(stagedProjectsRemote);
    flush();
    expect(projectNames()).toEqual(["beta", "alpha"]);
    setRemote(loadedRemote);
    flush();
    expect(projectNames()).toEqual(["beta", "alpha", "demo-b", "demo-a"]);
    type(search(), "feature");
    expect(projectNames()).toEqual(["demo-a"]);
    type(search(), "");
    setRemote(swappedRemote);
    setPeerOnline(false);
    flush();
    expect(projectNames()).toEqual(["beta", "alpha", "demo-b", "demo-a"]);
  });

  it("middle-truncates and protects base branch tokens in New worktree and branch-off rows while keeping locale framing translatable", async () => {
    stubAnimate();
    const defaultBase = "release/2026-q4-platform-hardening";
    const customBase = "release/2026-q4-custom-hotfix";
    try {
      dispose = render(
        () => (
          <NewThreadLocationBar
            catalog={grouped}
            location={{ kind: "worktree", projectId: "ren", label: "ren" }}
            chosenLocation={{ kind: "worktree", projectId: "ren", label: "ren" }}
            worktreeOptions={{ mode: "branch-off", baseBranch: customBase }}
            draftWorktreeOptions={{ mode: "branch-off", baseBranch: customBase }}
            defaultBaseBranch={() => defaultBase}
            host={OFFLINE_HOST}
            connected
            isMobile={false}
            onSelectLocation={() => {}}
          />
        ),
        document.body,
      );

      openTarget();
      const newWtRow = row("New worktree");
      expect(newWtRow.textContent).toContain(`from ${defaultBase}`);
      const defaultBranchEl = newWtRow.querySelector<HTMLElement>(
        `[translate="no"][data-tooltip="${defaultBase}"][data-tooltip-overflow="true"]`,
      );
      expect(defaultBranchEl).not.toBeNull();
      expect(defaultBranchEl!.parentElement?.getAttribute("translate")).toBeNull();
      expect(defaultBranchEl!.parentElement?.textContent).toBe(`from ${defaultBase}`);

      const customRow = row("From branch or pull request…");
      expect(customRow.textContent).toContain(`from ${customBase}`);
      const customBranchEl = customRow.querySelector<HTMLElement>(
        `[translate="no"][data-tooltip="${customBase}"][data-tooltip-overflow="true"]`,
      );
      expect(customBranchEl).not.toBeNull();
      expect(customBranchEl!.parentElement?.getAttribute("translate")).toBeNull();
      expect(customBranchEl!.parentElement?.textContent).toBe(`from ${customBase}`);

      await setLocale("ja");
      const jaDialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const jaBranchEl = jaDialog.querySelector<HTMLElement>(
        `[translate="no"][data-tooltip="${defaultBase}"]`,
      );
      expect(jaBranchEl).not.toBeNull();
      expect(jaBranchEl!.parentElement?.textContent).toBe(`${defaultBase} から`);
      expect(jaBranchEl!.nextElementSibling?.textContent).toBe(" から");
      expect(jaBranchEl!.nextElementSibling?.getAttribute("translate")).toBeNull();
    } finally {
      await setLocale("en");
    }
  });

  it("isolates location-mode preferences so pinning a project does not rebuild project rows", () => {
    stubAnimate();
    const projects: Project[] = Array.from({ length: 20 }, (_, i) => ({
      projectId: `p-${i}`,
      projectDisplayName: `project-${i}`,
      projectRootPath: `/Users/h/project-${i}`,
      projectKind: "git",
      projectDefaultBaseBranch: null,
    }));
    const locations: Location[] = projects.map((p, i) => ({
      id: `loc-${i}`,
      projectId: p.projectId,
      projectDisplayName: p.projectDisplayName,
      projectRootPath: p.projectRootPath,
      projectKind: "git",
      workspaceKind: "local_checkout",
      workspaceDirectory: p.projectRootPath,
      name: p.projectDisplayName,
      branch: "main",
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      archivingAt: null,
      gitRuntime: null,
    }));
    const catalog = buildNewThreadCatalog(projects, locations, []);
    const [sidebarState, setSidebarState] = createSignal<{
      defaultProjectId: string | null;
      locations?: Record<string, ProjectLocationMode>;
    }>({
      defaultProjectId: "p-0",
      locations: {},
    });
    const setDefaultProject = (projectId: string | null) =>
      setSidebarState((prev) => ({
        defaultProjectId: projectId,
        locations: prev.locations ? { ...prev.locations } : {},
      }));
    const setProjectLocation = (projectId: string, mode: ProjectLocationMode) =>
      setSidebarState((prev) => ({
        ...prev,
        locations: { ...prev.locations, [projectId]: mode },
      }));

    dispose = render(
      () => (
        <NewThreadLocationBar
          catalog={catalog}
          defaults={{
            defaultProjectId: sidebarState().defaultProjectId,
            locations: sidebarState().locations ?? {},
            setDefaultProject,
            setProjectLocation,
          }}
          location={{ kind: "worktree", projectId: "p-0", label: "project-0" }}
          chosenLocation={{ kind: "worktree", projectId: "p-0", label: "project-0" }}
          worktreeOptions={null}
          draftWorktreeOptions={null}
          defaultBaseBranch={() => "main"}
          host={OFFLINE_HOST}
          connected
          isMobile={false}
          onSelectLocation={() => {}}
        />
      ),
      document.body,
    );

    openTarget();
    const buildSpy = vi.spyOn(locationLib, "buildProjectList");
    const pinButton = (name: string) =>
      must(
        document.querySelector<HTMLButtonElement>(
          `button[aria-label="${t("composer.location.pin", { project: name })}"], button[aria-label="${t("composer.location.unpin", { project: name })}"]`,
        ) ?? undefined,
        `pin button for ${name}`,
      );
    expect(pinButton("project-0").getAttribute("aria-pressed")).toBe("true");
    expect(pinButton("project-10").getAttribute("aria-pressed")).toBe("false");

    setDefaultProject("p-10");
    flush();
    expect(buildSpy).not.toHaveBeenCalled();
    expect(pinButton("project-0").getAttribute("aria-pressed")).toBe("false");
    expect(pinButton("project-10").getAttribute("aria-pressed")).toBe("true");

    setProjectLocation("p-10", "main");
    flush();
    expect(buildSpy).toHaveBeenCalledTimes(1);

    buildSpy.mockClear();
    setDefaultProject("p-5");
    flush();
    expect(buildSpy).not.toHaveBeenCalled();
    expect(pinButton("project-10").getAttribute("aria-pressed")).toBe("false");
    expect(pinButton("project-5").getAttribute("aria-pressed")).toBe("true");
  });
});
