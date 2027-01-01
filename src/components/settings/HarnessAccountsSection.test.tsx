import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AccountVerificationState,
  AlternateAccount,
} from "../../lib/harnesses/harnessAccounts";
import type { Harness } from "../../lib/harnesses/harnessesAdmin";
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
    const [harnesses, setHarnesses] = createSignal<Harness[]>([]);
    const [accounts, setAccounts] = createSignal([account]);
    const signIn = vi.fn();
    const store = {
      harnesses,
      accountsSynced: () => true,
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
          accounts={accounts()}
          usageReports={[]}
          store={store}
          connected
          onSignInAccount={signIn}
          onAddAccount={() => {}}
          onEdit={() => {}}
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

    const region = status()!;
    const dot = region.querySelector("[data-live-dot]");
    expect(dot).not.toBeNull();
    setAccountStates(new Map([["claude-work", { kind: "checking_sign_in" }]]));
    flushSync();
    expect(status()?.textContent).toContain("Checking sign-in");
    expect(status()).toBe(region);
    expect(region.querySelector("[data-live-dot]")).toBe(dot);

    setAccountStates(
      new Map([["claude-work", { kind: "error", message: "Sign-in token expired" }]]),
    );
    flushSync();
    expect(status()?.getAttribute("aria-live")).toBe("polite");
    expect(status()?.textContent).toBe("Sign-in token expired");
    const describedBy = signInBtn().getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe("Sign-in token expired");

    setAccountStates(new Map([["claude-work", { kind: "signed_in", highlight: true }]]));
    flushSync();
    expect(status()?.textContent).toBe("Signed in");
    expect(signInBtn().getAttribute("aria-describedby")).toBeNull();
    signInBtn().click();
    flushSync();
    expect(signIn).toHaveBeenCalledWith(
      expect.objectContaining({ command: expect.stringContaining(account.configDir!) }),
    );
    const command = `CLAUDE_CONFIG_DIR=${account.configDir} CLAUDE_SECURESTORAGE_CONFIG_DIR=/store claude auth login`;
    setHarnesses([
      {
        harnessId: account.id,
        label: account.label,
        enabled: true,
        status: "ready",
        error: null,
        modelCount: 1,
        signInCommand: "claude auth login",
      },
    ]);
    flushSync();
    signInBtn().click();
    flushSync();
    expect(signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ command: expect.stringContaining(account.configDir!) }),
    );
    setHarnesses((prev) => prev.map((h) => ({ ...h, signInCommand: command })));
    flushSync();
    signInBtn().click();
    flushSync();
    expect(signIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ command: `mkdir -p '${account.configDir}' && ${command}` }),
    );
    const edit = host.querySelector<HTMLButtonElement>('[data-edit-environment="claude-work"]')!;
    edit.focus();
    setAccounts([{ ...account, configDir: null, managed: { shareStaticConfig: true } }]);
    flushSync();
    expect(document.activeElement).toBe(edit);
    signIn.mockClear();
    signInBtn().click();
    flushSync();
    expect(signIn).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: account.id, command }),
    );
  });
});
