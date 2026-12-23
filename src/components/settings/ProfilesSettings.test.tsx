import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { moveProfileToIndex, type Profile } from "../../lib/harnesses/profiles";
import { createDialogTrail, DialogTrailContext } from "../ui/DialogTrail";
import ProfilesSettings from "./ProfilesSettings";
import { fakeProfiles } from "../../test/fakeDaemon";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ProfilesSettings stale load banner", () => {
  it("keeps Retry without a × while cached profiles couldn't refresh", () => {
    dispose = render(
      () => (
        <ProfilesSettings
          client={{} as RenDaemonClient}
          connState="connected"
          defaultCwd="/Users/me"
          profiles={fakeProfiles({
            list: () => [{ id: "p1", name: "Review", provider: "claude", model: "opus" }],
            loaded: () => false,
            error: () => "Couldn't load profiles. Request timed out.",
          })}
          harnessCatalog={[]}
          isMobile={false}
          onRequestDialogClose={() => {}}
          onRegisterCloseGuard={() => {}}
        />
      ),
      document.body,
    );
    const alert = document.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toContain("Request timed out");
    expect([...alert.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Retry",
    ]);
  });

  it("tags remote-only alternate accounts in ProfileList using the configuring host's accounts", () => {
    dispose = render(
      () => (
        <ProfilesSettings
          client={{} as RenDaemonClient}
          connState="connected"
          defaultCwd="/srv/remote"
          profiles={fakeProfiles({
            list: () => [
              {
                id: "p1",
                name: "Remote Opus",
                provider: "claude-remote",
                model: "claude-opus-5-5",
              },
              { id: "p2", name: "Disabled Base", provider: "claude", model: "claude-opus-5-5" },
            ],
          })}
          harnessCatalog={[
            {
              provider: "claude-remote",
              label: "Claude Code (Remote)",
              parentProvider: "claude",
              models: [
                { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [] },
              ],
              modes: [],
            },
          ]}
          alternateAccounts={[
            { id: "claude-remote", parentHarnessId: "claude", label: "Remote", enabled: true },
          ]}
          isMobile={false}
          onRequestDialogClose={() => {}}
          onRegisterCloseGuard={() => {}}
        />
      ),
      document.body,
    );
    const altRow = document.querySelector<HTMLElement>('[data-profile-row="p1"]')!;
    expect(altRow.querySelector("[data-account-tag]")?.textContent).toBe("Remote");
    expect(altRow.textContent).toContain("Claude Code / Opus 5.5");
    expect(altRow.textContent).not.toContain("(Remote)");

    const baseRow = document.querySelector<HTMLElement>('[data-profile-row="p2"]')!;
    expect(baseRow.querySelector("[data-account-tag]")).toBeNull();
  });
});

describe("ProfilesSettings drag-and-drop reorder", () => {
  it("gates grip handles behind Edit mode, reorders on drop, keeps row click editing, and cancels on Escape", () => {
    stubMatchMedia((query) => query === "(prefers-reduced-motion: reduce)");
    const initial: Profile[] = [
      { id: "p1", name: "Alpha", provider: "claude", model: "opus" },
      { id: "p2", name: "Beta", provider: "codex", model: "gpt" },
      { id: "p3", name: "Gamma", provider: "antigravity", model: "gemini" },
    ];
    const [profiles, setProfiles] = createSignal(initial);
    const moveToCalls: [string, number][] = [];

    dispose = render(() => {
      const trail = createDialogTrail();
      return (
        <DialogTrailContext.Provider value={trail}>
          <div>{trail.root()?.action?.()}</div>
          <ProfilesSettings
            client={{} as RenDaemonClient}
            connState="connected"
            defaultCwd="/Users/me"
            profiles={fakeProfiles({
              list: profiles,
              moveTo: async (id, toIndex) => {
                moveToCalls.push([id, toIndex]);
                const next = moveProfileToIndex(profiles(), id, toIndex);
                setProfiles(next);
                return next;
              },
            })}
            harnessCatalog={[]}
            isMobile={false}
            onRequestDialogClose={() => {}}
            onRegisterCloseGuard={() => {}}
          />
        </DialogTrailContext.Provider>
      );
    }, document.body);

    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(0);
    const editBtn = [...document.querySelectorAll("button")].find((b) => b.textContent === "Edit")!;
    editBtn.click();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(3);

    const card = document.querySelector<HTMLElement>("[data-reorder-item]")!.parentElement!;
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 100, 400, 180));
    const items = [...card.querySelectorAll<HTMLElement>("[data-reorder-item]")];
    items.forEach((el, idx) => {
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue(
        new DOMRect(20, 100 + idx * 60, 400, 60),
      );
    });

    const handle3 = items[2].querySelector<HTMLElement>("[data-reorder-handle]")!;
    handle3.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        isPrimary: true,
        clientX: 36,
        clientY: 250,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 36,
        clientY: 110,
      }),
    );
    expect(document.querySelector("[data-drag-ghost]")).not.toBeNull();
    expect(document.querySelector("[data-drag-ghost]")!.textContent).toContain("Gamma");
    expect(document.querySelector("[data-reorder-drop-line]")).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(moveToCalls).toEqual([]);
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 36,
        clientY: 110,
      }),
    );

    handle3.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 2,
        pointerType: "mouse",
        button: 0,
        isPrimary: true,
        clientX: 36,
        clientY: 250,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerId: 2,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 36,
        clientY: 110,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        pointerId: 2,
        pointerType: "mouse",
        isPrimary: true,
        clientX: 36,
        clientY: 110,
      }),
    );
    expect(moveToCalls).toEqual([["p3", 0]]);
    expect(profiles().map((p) => p.id)).toEqual(["p3", "p1", "p2"]);

    const rowP1 = document.querySelector<HTMLButtonElement>('[data-profile-row="p1"]')!;
    rowP1.click();
    expect(document.querySelector<HTMLInputElement>("input")).toBeNull();

    rowP1.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 3,
        pointerType: "mouse",
        button: 0,
        isPrimary: true,
        clientX: 140,
        clientY: 190,
      }),
    );
    rowP1.click();
    expect(document.querySelector<HTMLInputElement>("input")?.value).toBe("Alpha");
  });
});
