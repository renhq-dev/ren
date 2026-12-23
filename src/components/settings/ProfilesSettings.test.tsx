import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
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
