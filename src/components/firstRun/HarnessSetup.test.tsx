import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import {
  normalizeHarnesses,
  type Harness,
  type HarnessDetail,
} from "../../lib/harnesses/harnessesAdmin";
import type { HarnessesStore } from "../../lib/harnesses/harnessesStore";
import { fakeStore } from "../settings/settingsTrail.fixtures";
import { HarnessSetupView } from "./HarnessSetup";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

const harness = (harnessId: string, patch: Partial<Harness> = {}): Harness => ({
  harnessId,
  label: harnessId,
  status: "unavailable",
  enabled: false,
  error: null,
  modelCount: 0,
  ...patch,
});
const details = (status: "installed" | "not_installed", ...ids: string[]) => {
  const found = new Map<string, HarnessDetail>();
  for (const id of ids) {
    const installation = {
      inspection: { status, version: "1.0.0" },
      installUrl: `https://${id}.example/`,
      canUpdate: false,
    };
    found.set(id, { installation, updateCheck: null });
  }
  return found;
};

const mount = (
  list: readonly Harness[] | null,
  detail = new Map<string, HarnessDetail>(),
  fields: Record<string, unknown> = {},
) => {
  const [harnesses, setHarnesses] = createSignal(list);
  const setEnabled = vi.fn(async () => {});
  const refresh = vi.fn(async () => {});
  const onOpenHarness = vi.fn();
  const onReady = vi.fn();
  const store = fakeStore({
    harnesses,
    accounts: () => [],
    details: () => detail,
    switching: () => new Map(),
    setEnabled,
    refresh,
    ...fields,
  }) as unknown as HarnessesStore;
  const root = document.createElement("div");
  document.body.append(root);
  const unmount = render(
    () => (
      <HarnessSetupView
        store={store}
        hostLabel={null}
        onOpenHarnesses={() => {}}
        onOpenHarness={onOpenHarness}
        onReady={onReady}
      />
    ),
    root,
  );
  dispose = unmount;
  const leave = () => {
    unmount();
    dispose = null;
  };
  return { root, setHarnesses, setEnabled, refresh, onOpenHarness, onReady, leave };
};
const switches = (root: HTMLElement) => [
  ...root.querySelectorAll<HTMLButtonElement>('[role="switch"]'),
];
const button = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === label);

describe("HarnessSetup", () => {
  it("turns on an installed harness in place, then hands over to the composer", async () => {
    const { root, setHarnesses, setEnabled, onReady, leave } = mount(
      [harness("claude"), harness("codex")],
      details("installed", "claude", "codex"),
    );
    const codex = must(switches(root)[1], "codex switch");
    codex.click();
    flushSync();
    expect(setEnabled).toHaveBeenCalledWith("codex", true);
    setHarnesses([harness("claude"), harness("codex", { enabled: true, status: "loading" })]);
    flushSync();
    expect(switches(root)[1]).toBe(codex);
    expect(codex.getAttribute("aria-checked")).toBe("true");
    leave();
    expect(onReady).toHaveBeenCalledOnce();
  });

  it("leaves focus alone when the user goes elsewhere without turning one on", () => {
    const { onReady, leave } = mount([harness("claude")], details("installed", "claude"));
    leave();
    expect(onReady).not.toHaveBeenCalled();
  });

  it("links to installs and checks again when nothing is installed", () => {
    const providers = ["claude", "codex", "copilot"];
    const { root, refresh } = mount(
      providers.map((id) => harness(id, { enabled: true })),
      details("not_installed", ...providers),
    );
    const links = [...root.querySelectorAll("a")];
    expect(links.map((link) => link.href)).toEqual(providers.map((id) => `https://${id}.example/`));
    for (const [index, link] of links.entries()) {
      expect(link.querySelector('[translate="no"]')?.textContent).toContain(providers[index]);
    }
    expect(switches(root)).toEqual([]);
    button(root, "Check again")!.click();
    flushSync();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("puts focus back on Check again", async () => {
    const { root } = mount(
      [harness("claude", { enabled: true })],
      details("not_installed", "claude"),
    );
    const again = button(root, "Check again")!;
    again.focus();
    again.click();
    flushSync();
    again.blur();
    await vi.waitFor(() => expect(document.activeElement).toBe(again));
  });

  it("shows every blocked harness with its own error, opens each directly, and checks again from there", async () => {
    const { root, refresh, onOpenHarness } = mount(
      [
        harness("claude", {
          label: "Claude Code",
          enabled: true,
          status: "error",
          error: "spawn claude EACCES",
        }),
        harness("codex", {
          label: "Codex",
          enabled: true,
          status: "error",
          error: "not signed in",
        }),
      ],
      details("installed", "claude", "codex"),
    );
    expect(root.textContent).toContain("No harness is ready");
    expect(root.textContent).toContain("spawn claude EACCES");
    expect(root.textContent).toContain("not signed in");

    const openClaude = button(root, "Claude Code Open")!;
    const openCodex = button(root, "Codex Open")!;
    openClaude.click();
    flushSync();
    openCodex.click();
    flushSync();
    expect(onOpenHarness).toHaveBeenNthCalledWith(1, "claude", openClaude);
    expect(onOpenHarness).toHaveBeenNthCalledWith(2, "codex", openCodex);

    const again = button(root, "Check again")!;
    again.focus();
    again.click();
    flushSync();
    again.blur();
    expect(refresh).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(document.activeElement).toBe(again));
  });

  it("moves focus to the new card when a check finds another problem", async () => {
    let next = () => {};
    const refresh = vi.fn(async () => next());
    const { root, setHarnesses } = mount(
      [harness("claude", { enabled: true, status: "error", error: "spawn claude EACCES" })],
      details("installed", "claude"),
      { refresh },
    );
    next = () => setHarnesses([harness("claude")]);
    const again = button(root, "Check again")!;
    again.focus();
    again.click();
    flushSync();
    await vi.waitFor(() => expect(switches(root)).toHaveLength(1));
    await vi.waitFor(() => expect(document.activeElement).toBe(button(root, "Harness settings")));
  });

  it("routes a blocked alternate account to its parent harness detail page", () => {
    const { root, onOpenHarness } = mount(
      [
        harness("claude", {
          label: "Claude Code",
          enabled: true,
          status: "error",
          error: "spawn claude EACCES",
        }),
        harness("claude-work", {
          label: "Work",
          enabled: true,
          status: "error",
          error: "not signed in",
        }),
      ],
      details("installed", "claude", "claude-work"),
      {
        accounts: () => [
          {
            id: "claude-work",
            parentHarnessId: "claude",
            label: "Work",
            configDir: "~/.claude-work",
            enabled: true,
          },
        ],
      },
    );
    const openWork = button(root, "Work Open")!;
    openWork.click();
    flushSync();
    expect(onOpenHarness).toHaveBeenCalledExactlyOnceWith("claude", openWork);
  });

  it("offers a retry when harnesses can't be read", () => {
    const { root } = mount(null, undefined, { loadError: () => "Timed out" });
    expect(root.textContent).toContain("Timed out");
    expect(button(root, "Retry")).toBeDefined();
  });

  it("keeps install-link rows mounted in place across store refreshes with the same providers", () => {
    const [detailMap, setDetailMap] = createSignal(details("not_installed", "claude", "codex"));
    const { root, setHarnesses } = mount(
      [harness("claude", { label: "Claude Code" }), harness("codex", { label: "Codex" })],
      undefined,
      { details: detailMap },
    );
    const linksBefore = [...root.querySelectorAll<HTMLAnchorElement>("a")];
    const iconsBefore = linksBefore.map((a) => a.querySelector("svg"));
    expect(linksBefore.map((a) => a.href)).toEqual([
      "https://claude.example/",
      "https://codex.example/",
    ]);

    setHarnesses([
      harness("claude", { label: "Claude CLI" }),
      harness("codex", { label: "Codex CLI" }),
    ]);
    flushSync();
    const nextDetails = details("not_installed", "claude", "codex");
    nextDetails.get("claude")!.installation!.installUrl = "https://claude.example/install";
    setDetailMap(nextDetails);
    flushSync();

    const linksAfter = [...root.querySelectorAll<HTMLAnchorElement>("a")];
    expect(linksAfter).toEqual(linksBefore);
    expect(linksAfter.map((a) => a.querySelector("svg"))).toEqual(iconsBefore);
    expect(linksAfter[0]?.href).toBe("https://claude.example/install");
    expect(linksAfter[0]?.textContent).toContain("Install Claude CLI");
    expect(linksAfter[1]?.textContent).toContain("Install Codex CLI");
  });

  it("pins off-list rows in place across ready and error transitions without yanking rows or swapping cards mid-click", () => {
    const { root, setHarnesses } = mount(
      [harness("claude", { label: "Claude Code" }), harness("codex", { label: "Codex" })],
      details("installed", "claude", "codex"),
    );
    const [claudeBefore, codexBefore] = switches(root);
    expect(switches(root).map((el) => el.getAttribute("aria-label"))).toEqual([
      "Claude Code enabled",
      "Codex enabled",
    ]);

    setHarnesses([
      harness("claude", { label: "Claude Code", enabled: true, status: "ready" }),
      harness("codex", { label: "Codex" }),
    ]);
    flushSync();
    expect(switches(root)).toEqual([claudeBefore, codexBefore]);
    expect(root.textContent).toContain("Ready");

    setHarnesses([
      harness("claude", {
        label: "Claude Code",
        enabled: true,
        status: "error",
        error: "not signed in",
      }),
      harness("codex", {
        label: "Codex",
        enabled: true,
        status: "error",
        error: "missing key",
      }),
    ]);
    flushSync();
    expect(switches(root)).toEqual([claudeBefore, codexBefore]);
    expect(root.textContent).toContain("not signed in");
    expect(root.textContent).toContain("missing key");
    expect(root.querySelector("[data-blocked]")).toBeNull();
  });

  it("shows Checking instead of Unavailable when a disabled harness transitions to enabled loading", () => {
    const initial = normalizeHarnesses(
      [{ provider: "claude", label: "Claude Code", status: "unavailable", enabled: false }],
      [],
    );
    const { root, setHarnesses } = mount(initial, details("installed", "claude"));
    const enabling = normalizeHarnesses(
      [{ provider: "claude", label: "Claude Code", status: "loading", enabled: true }],
      initial,
    );
    setHarnesses(enabling);
    flushSync();
    expect(root.textContent).toContain("Checking");
    expect(root.textContent).not.toContain("Unavailable");
  });
});
