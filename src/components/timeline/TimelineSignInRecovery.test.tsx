import { render } from "@solidjs/web";
import type { Thread } from "../../lib/daemon/domain";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HarnessScopeContext, type HarnessScope } from "../../lib/harnesses/harnessScopeContext";
import type { TimelineItem } from "../../lib/timeline/timeline";
import { resolveBlockHarnessIds, type TimelineBlock } from "../../lib/timeline/turns";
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
      harnessId: "claude",
      label: "Claude Code",
      models: [],
      permissions: [],
    },
    {
      harnessId: "claude-alt",
      parentHarnessId: "claude",
      label: "Claude Code",
      accountLabel: "Alternate",
      models: [],
      permissions: [],
    },
  ],
  alternateAccounts: () => [
    { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
  ],
};

function mountRow(options: {
  text: string;
  provider?: string;
  harnessId?: string | null;
  canSignIn?: boolean;
  searchActive?: boolean;
}) {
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
  } as Thread;
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(
    () => (
      <HarnessScopeContext value={SCOPE}>
        <TimelineRow
          item={item}
          threadId="t1"
          harnessId={options.harnessId}
          threads={[thread]}
          onOpenHarnesses={onOpenHarnesses}
          onSignInHarness={onSignInHarness}
          canSignInHarness={() => options.canSignIn ?? true}
          searchActive={options.searchActive}
        />
      </HarnessScopeContext>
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
      searchActive: true,
    });

    const card = host.querySelector<HTMLElement>("[data-sign-in-recovery]")!;
    expect(card).not.toBeNull();
    expect(card.className).toContain("notice");
    expect(card.dataset.searchMatch).toBe("active");
    expect(card.textContent).toContain("Claude Code needs sign-in");
    expect(card.querySelector("[data-account-tag]")?.textContent).toBe("Alternate");
    expect(card.textContent).toContain("authentication_failed: Authentication failed");

    const settingsBtn = button("Harness settings")!;
    expect(settingsBtn.className).toContain("secondary");
    settingsBtn.click();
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
    button("Harness settings")!.click();
    expect(onOpenHarnesses).toHaveBeenCalledWith("claude", expect.any(HTMLElement));
  });

  it("renders generic non-auth turn failures as danger editorial error cards with neutral diagnostics", () => {
    const { host } = mountRow({
      text: "[System Error] Provider run failed\n\ncode: exit_1\n\nstderr: missing binary",
    });

    expect(host.querySelector("[data-sign-in-recovery]")).toBeNull();
    const card = host.querySelector<HTMLElement>('section[data-tone="danger"]');
    expect(card).not.toBeNull();
    expect(card?.querySelector("h3")?.textContent).toBe("Provider run failed");
    expect(card?.querySelector("code")?.textContent).toBe("exit_1");
    const diagnostic = card?.querySelector<HTMLElement>('div[data-selectable="true"]');
    expect(diagnostic?.textContent).toBe("stderr: missing binary");
    expect(diagnostic?.className).not.toContain("diagnosticDanger");

    dispose?.();
    dispose = null;
    document.body.innerHTML = "";

    const unprefixed = mountRow({
      text: "[System Error] Provider execution failed\n\ncode: 126\n\nNo preset version installed for command claude",
    });
    const unprefixedCard = unprefixed.host.querySelector<HTMLElement>(
      'section[data-tone="danger"]',
    );
    expect(unprefixedCard?.querySelector("h3")?.textContent).toBe("Provider execution failed");
    expect(unprefixedCard?.querySelector("code")?.textContent).toBe("126");
    expect(unprefixedCard?.querySelector("p")).toBeNull();
    expect(unprefixedCard?.querySelector('div[data-selectable="true"]')?.textContent).toBe(
      "No preset version installed for command claude",
    );
  });

  it("routes explicit API key failures to Open harnesses without an ineffective CLI Sign in button", () => {
    const { host, button, onOpenHarnesses } = mountRow({
      text: "[System Error] Invalid API key\n\ncode: invalid_api_key",
      provider: "claude",
      canSignIn: true,
    });

    const card = host.querySelector('[data-sign-in-recovery="api_key"]')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain("Claude Code API key rejected");
    expect(button("Sign in")).toBeNull();
    button("Harness settings")!.click();
    expect(onOpenHarnesses).toHaveBeenCalledWith("claude", expect.any(HTMLElement));
  });

  it("keeps historical turn failures bound to the harness active in that timeline segment", () => {
    const itemBlock = (item: TimelineItem): TimelineBlock => ({
      kind: "item",
      key: item.key,
      item,
      isTurnEnd: false,
      isTurnStart: false,
    });
    const map = resolveBlockHarnessIds(
      [
        itemBlock({ key: "fail-old", type: "assistant_message", text: "[System Error] 401" }),
        itemBlock({
          key: "switch-1",
          type: "provider_switch",
          harnessSwitch: {
            fromHarness: "claude-alt",
            fromModel: null,
            toHarness: "codex",
            toModel: null,
            context: null,
          },
        }),
        itemBlock({ key: "fail-new", type: "assistant_message", text: "[System Error] 401" }),
      ],
      "codex",
    );
    expect(map.get("fail-old")).toBe("claude-alt");
    expect(map.get("fail-new")).toBe("codex");

    const { host, button, onOpenHarnesses } = mountRow({
      text: "[System Error] Reauthentication required",
      provider: "codex",
      harnessId: map.get("fail-old") ?? null,
      canSignIn: true,
    });
    expect(host.textContent).toContain("Claude Code needs sign-in");
    expect(host.querySelector("[data-account-tag]")?.textContent).toBe("Alternate");
    button("Harness settings")!.click();
    expect(onOpenHarnesses).toHaveBeenCalledWith("claude", expect.any(HTMLElement));
  });
});
