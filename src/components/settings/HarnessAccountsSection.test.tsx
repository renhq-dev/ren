import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AccountVerificationState,
  AlternateAccount,
} from "../../lib/harnesses/harnessAccounts";
import type { HarnessesStore } from "../../lib/harnesses/harnessesStore";
import { stubMatchMedia } from "../../test/domStubs";
import { HarnessAccountsSection } from "./HarnessAccountsSection";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("HarnessAccountsSection live announcements", () => {
  it("announces async status transitions politely and links error copy via aria-describedby", () => {
    const account: AlternateAccount = {
      id: "claude-work",
      parentHarnessId: "claude",
      label: "Work",
      configDir: "/Users/me/.claude-work",
      enabled: true,
    };
    const [accountStates, setAccountStates] = createSignal(
      new Map<string, AccountVerificationState>([["claude-work", { kind: "setting_up" }]]),
    );
    const store = {
      harnesses: () => [],
      accountStates,
      removingAccounts: () => new Set<string>(),
      defaultConfigDirs: () => new Map<string, string>(),
      homeDir: () => "/Users/me",
      removeAccount: vi.fn(async () => true),
    } as unknown as HarnessesStore;

    dispose = render(
      () => (
        <HarnessAccountsSection
          harnessId="claude"
          accounts={[account]}
          usageReports={[]}
          store={store}
          connected
          onSignInAccount={() => {}}
          onAddAccount={() => {}}
        />
      ),
      host,
    );

    const status = () =>
      host.querySelector<HTMLElement>('[data-account-row="claude-work"] [role="status"]');
    const signInBtn = () =>
      host.querySelector<HTMLButtonElement>('[data-account-signin="claude-work"]')!;

    expect(status()?.getAttribute("aria-live")).toBe("polite");
    expect(status()?.textContent).toContain("Setting up");

    setAccountStates(new Map([["claude-work", { kind: "checking_sign_in" }]]));
    expect(status()?.textContent).toContain("Checking sign-in");

    setAccountStates(
      new Map([["claude-work", { kind: "error", message: "Sign-in token expired" }]]),
    );
    expect(status()?.getAttribute("aria-live")).toBe("polite");
    expect(status()?.textContent).toBe("Sign-in token expired");
    const describedBy = signInBtn().getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe("Sign-in token expired");

    setAccountStates(new Map([["claude-work", { kind: "signed_in", highlight: true }]]));
    expect(status()?.textContent).toBe("Signed in");
    expect(signInBtn().getAttribute("aria-describedby")).toBeNull();
  });
});
