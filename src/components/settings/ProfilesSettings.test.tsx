import { createSignal, flush, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { moveProfileToIndex, type Profile } from "../../lib/daemon/profileRecords";
import { createDialogTrail, DialogTrailContext } from "../ui/DialogTrail";
import ProfilesSettings from "./ProfilesSettings";
import { fakeProfiles } from "../../test/fakeDaemon";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;
const prevScrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  Element.prototype.scrollIntoView = prevScrollIntoView;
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
            list: () => [{ id: "p1", name: "Review", harnessId: "claude", model: "opus" }],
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
                harnessId: "claude-remote",
                model: "claude-opus-5-5",
              },
              { id: "p2", name: "Disabled Base", harnessId: "claude", model: "claude-opus-5-5" },
            ],
          })}
          harnessCatalog={[
            {
              harnessId: "claude-remote",
              label: "Claude Code (Remote)",
              parentHarnessId: "claude",
              models: [
                {
                  id: "claude-opus-5-5",
                  label: "Opus 5.5",
                  isDefault: true,
                  reasoningOptions: [],
                },
              ],
              permissions: [],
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

describe("ProfilesSettings Edit mode and reorder handles", () => {
  it("gates grip handles behind Edit mode, locks handles when offline, and keeps row clicks and step moves working", async () => {
    const initial: Profile[] = [
      { id: "p1", name: "Alpha", harnessId: "claude", model: "opus" },
      { id: "p2", name: "Beta", harnessId: "codex", model: "gpt" },
      { id: "p3", name: "Gamma", harnessId: "antigravity", model: "gemini" },
    ];
    const [profiles, setProfiles] = createSignal(initial);
    const [connState, setConnState] = createSignal<"connected" | "reconnecting">("connected");

    dispose = render(() => {
      const trail = createDialogTrail();
      return (
        <DialogTrailContext value={trail}>
          <div>{trail.root()?.action?.()}</div>
          <ProfilesSettings
            client={{} as RenDaemonClient}
            connState={connState()}
            defaultCwd="/Users/me"
            profiles={fakeProfiles({
              list: profiles,
              move: async (id, delta) => {
                const idx = profiles().findIndex((p) => p.id === id);
                const next = moveProfileToIndex(profiles(), id, idx + delta);
                setProfiles(next);
                return next;
              },
              moveTo: async (id, toIndex) => {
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
        </DialogTrailContext>
      );
    }, document.body);

    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(0);
    const editBtn = [...document.querySelectorAll("button")].find((b) => b.textContent === "Edit")!;
    editBtn.click();
    flush();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(3);

    setConnState("reconnecting");
    flush();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(0);
    setConnState("connected");
    flush();
    expect(document.querySelectorAll("[data-reorder-handle]")).toHaveLength(3);

    document.querySelector<HTMLButtonElement>('[data-move="p3:up"]')!.click();
    await vi.waitFor(() => expect(untrack(profiles).map((p) => p.id)).toEqual(["p1", "p3", "p2"]));
    expect(document.querySelector("[data-live-announce]")?.textContent).toBe(
      "Gamma moved to position 2 of 3",
    );

    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const scroller = document.querySelector<HTMLDivElement>("[class*='scroll']")!;
    scroller.scrollTop = 75;
    document.querySelector<HTMLButtonElement>('[data-profile-row="p1"]')!.click();
    flush();
    expect(document.querySelector<HTMLInputElement>("input")?.value).toBe("Alpha");

    const cancelBtn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Cancel",
    )!;
    cancelBtn.click();
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.querySelector<HTMLDivElement>("[class*='scroll']")!.scrollTop).toBe(75);
    expect(document.activeElement).toBe(document.querySelector('[data-profile-row="p1"]'));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });
});
