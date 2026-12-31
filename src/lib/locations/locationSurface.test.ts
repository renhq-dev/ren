import {
  flush,
  createEffect,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  untrack,
} from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createLocationFlow, type LocationHost } from "./locationFlow";
import {
  isTooShortForPopover,
  locationEscapeStep,
  openLocationPresentation,
  pickLocationSurface,
  type LocationSurface,
} from "./locationSurface";
import { buildNewThreadCatalog } from "./locationCatalog";
import { createOverlayRegistry } from "../interaction/overlay";
import { createAnchoredPlacer } from "../interaction/placement";

const placeLocation = createAnchoredPlacer({
  side: "below-or-bottom",
  align: "center",
  bounds: "viewport",
  inset: 12,
  maxHeight: 380,
  minRoom: 180,
  sizing: "fixed",
});

describe("locationSurface contract", () => {
  it("picks sheet for narrow or short viewports while reserving 200px below safeTop", () => {
    expect(isTooShortForPopover(240, 0)).toBe(false);
    expect(isTooShortForPopover(240, 52)).toBe(true);
    expect(isTooShortForPopover(268, 52)).toBe(false);
    expect(isTooShortForPopover(267, 52)).toBe(true);
    expect(
      placeLocation({
        anchor: { left: 400, top: 120, width: 160, height: 34 },
        panel: { left: 0, width: 372, height: 380 },
        bounds: { width: 844, height: 390 },
        viewport: { left: 0, top: 0, width: 844, height: 268 },
        safeTop: 52,
      }).height,
    ).toBe(200);
    expect(pickLocationSurface(true, false, false)).toBe("popover");
    expect(pickLocationSurface(true, false, false, true)).toBe("sheet");
    expect(pickLocationSurface(true, true, false)).toBe("sheet");
    expect(pickLocationSurface(false, true, true)).toBeNull();
  });

  it("keeps overlay open across popover/sheet swaps and suppresses repeat Escape", () => {
    const target = new EventTarget();
    const registry = createOverlayRegistry(() => target as unknown as Document);
    const ctx = createRoot((dispose) => {
      const [open, setOpen] = createSignal(true);
      const [height, setHeight] = createSignal(390);
      const surface = createMemo(() =>
        pickLocationSurface(open(), false, isTooShortForPopover(height(), 0)),
      );
      const close = vi.fn(() => setOpen(false));
      createEffect(surface, (current) => {
        if (current !== "popover") return undefined;
        return registry.add({
          modal: false,
          contains: () => false,
          onClose: () => {
            if (untrack(() => surface() === "popover")) close();
          },
        });
      });
      createRenderEffect(surface, (current) => {
        return current === "sheet" ? registry.add({ modal: true, onClose: close }) : undefined;
      });
      return { dispose, setHeight, surface, close };
    });
    flush();
    const esc = (repeat = false) => {
      const e = Object.assign(new Event("keydown", { cancelable: true }), {
        key: "Escape",
        repeat,
      });
      target.dispatchEvent(e);
      return e;
    };
    for (const [h, s] of [
      [170, "sheet"],
      [390, "popover"],
      [170, "sheet"],
    ] as const) {
      ctx.setHeight(h);
      flush();
      expect(ctx.surface()).toBe(s);
      expect(registry.hasModal()).toBe(s === "sheet");
      expect(esc(true).defaultPrevented).toBe(true);
    }
    expect(ctx.close).not.toHaveBeenCalled();
    esc();
    expect(ctx.close).toHaveBeenCalledOnce();
    ctx.dispose();
  });

  it("keeps sheet form state across width/height changes and steps Escape back -> clear -> close while guarding busy submits", async () => {
    let finish!: (v: { kind: "directory"; directoryPath: string }) => void;
    let fail!: (e: unknown) => void;
    const host: LocationHost = {
      addProject: vi.fn<LocationHost["addProject"]>(
        () =>
          new Promise((res, rej) => {
            finish = res;
            fail = rej;
          }),
      ),
      cloneProject: vi.fn(),
      createDirectory: vi.fn(),
      setWorktreeBaseBranch: vi.fn(),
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
    const catalog = buildNewThreadCatalog(
      [
        {
          projectId: "p1",
          projectDisplayName: "ren",
          projectRootPath: "/code/ren",
          projectKind: "git",
        },
      ],
      [],
      [],
    );
    const ctx = createRoot((dispose) => {
      const [width, setWidth] = createSignal(700);
      const [height, setHeight] = createSignal(800);
      const [open, setOpen] = createSignal(true);
      const [query, setQuery] = createSignal("ren");
      const flow = createLocationFlow({
        host,
        catalog: () => catalog,
        location: () => null,
        chosenLocation: () => null,
        worktreeOptions: () => null,
        connected: () => true,
        isOpen: open,
        onSelect: vi.fn(),
        onDone: () => setOpen(false),
      });
      const { inList } = flow;
      const surface = createMemo<LocationSurface | null>((last) =>
        pickLocationSurface(
          open(),
          width() < 768,
          isTooShortForPopover(height(), 0),
          last === "sheet" && !inList(),
        ),
      );
      const escape = () => {
        const step = locationEscapeStep(!inList(), query().length > 0);
        if (step === "back") flow.back();
        else if (step === "clear") setQuery("");
        else setOpen(false);
        return step;
      };
      return { dispose, flow, inList, surface, open, setOpen, setWidth, setHeight, escape };
    });
    flush();

    ctx.flow.openAdd();
    flush();
    ctx.flow.patch({ path: "/code/missing" });
    flush();
    ctx.flow.submit();
    flush();
    fail(new Error("Not a directory"));
    await Promise.resolve();
    await Promise.resolve();
    ctx.setHeight(170);
    ctx.setWidth(900);
    flush();
    expect(openLocationPresentation(ctx.surface(), ctx.inList())).toBe("picker");
    ctx.setHeight(800);
    flush();
    expect(ctx.surface()).toBe("sheet");
    expect(ctx.flow.shownForm().path).toBe("/code/missing");
    expect(ctx.flow.shownError()).toBe("Not a directory");

    ctx.flow.submit();
    flush();
    expect(ctx.escape()).toBe("back");
    expect(ctx.inList()).toBe(false);
    finish({ kind: "directory", directoryPath: "/code/new" });
    await Promise.resolve();
    await Promise.resolve();
    expect(ctx.inList()).toBe(true);
    expect(ctx.surface()).toBeNull();
    ctx.setOpen(true);
    flush();
    expect(ctx.surface()).toBe("popover");
    expect(ctx.escape()).toBe("clear");
    flush();
    expect(ctx.escape()).toBe("close");
    flush();
    expect(ctx.open()).toBe(false);
    ctx.dispose();
  });
});
