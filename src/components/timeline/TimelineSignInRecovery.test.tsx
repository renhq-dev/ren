import { render } from "solid-js/web";
import type { RenAgent } from "@ren/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarnessScopeContext, type HarnessScope } from "../../lib/harnesses/harnessScopeContext";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { TimelineRow } from "./TimelineRow";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

const SCOPE: HarnessScope = {
  catalog: () => [
    {
      provider: "claude",
      label: "Claude Code",
      models: [],
      modes: [],
    },
    {
      provider: "claude-alt",
      parentProvider: "claude",
      label: "Claude Code",
      accountLabel: "Alternate",
      models: [],
      modes: [],
    },
  ],
  alternateAccounts: () => [
    { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
  ],
};

function mountRow(options: { text: string; provider?: string; canSignIn?: boolean }) {
  const onOpenHarnesses = vi.fn();
  const onSignInHarness = vi.fn();
  const item: TimelineItem = {
    key: "fail-1",
    type: "assistant_message",
    text: options.text,
    timestamp: "2026-12-23T12:00:00.000Z",
  };
  const thread = {
    id: "t1",
    provider: options.provider ?? "claude-alt",
    status: "idle",
  } as RenAgent;
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => (
      <HarnessScopeContext.Provider value={SCOPE}>
        <TimelineRow
          item={item}
          threadId="t1"
          threads={[thread]}
          onOpenHarnesses={onOpenHarnesses}
          onSignInHarness={onSignInHarness}
          canSignInHarness={() => options.canSignIn ?? true}
        />
      </HarnessScopeContext.Provider>
    ),
    host,
  );
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;
  return { host, button, onOpenHarnesses, onSignInHarness };
}

describe("TimelineRow sign-in recovery", () => {
  it("renders an EditorialCompactCard with account tag, diagnostic, and recovery actions for auth turn failures", () => {
    const { host, button, onOpenHarnesses, onSignInHarness } = mountRow({
      text: "[System Error] Authentication failed: Run `/login` to continue.\n\ncode: authentication_failed",
    });

    const card = host.querySelector("[data-sign-in-recovery]")!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain("Claude Code needs sign-in");
    expect(card.querySelector("[data-account-tag]")?.textContent).toBe("Alternate");
    expect(card.textContent).toContain("authentication_failed: Authentication failed");

    button("Open harnesses")!.click();
    expect(onOpenHarnesses).toHaveBeenCalledWith("claude", expect.any(HTMLElement));
    button("Sign in")!.click();
    expect(onSignInHarness).toHaveBeenCalledWith("claude-alt", expect.any(HTMLElement));
  });

  it("falls back to Open harnesses alone when direct sign-in is unavailable", () => {
    const { button, onOpenHarnesses } = mountRow({
      text: "[System Error] Reauthentication required",
      provider: "claude",
      canSignIn: false,
    });

    expect(button("Sign in")).toBeNull();
    button("Open harnesses")!.click();
    expect(onOpenHarnesses).toHaveBeenCalledWith("claude", expect.any(HTMLElement));
  });

  it("keeps generic non-auth turn failures as quiet TimelineNotice", () => {
    const { host } = mountRow({
      text: "[System Error] Provider run failed\n\ncode: exit_1\n\nstderr: missing binary",
    });

    expect(host.querySelector("[data-sign-in-recovery]")).toBeNull();
    expect(host.textContent).toContain("Provider run failed");
  });
});
