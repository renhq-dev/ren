import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import {
  NO_TITLES_EDIT,
  type ThreadTitles,
  type ThreadTitlesEdit,
} from "../../lib/settings/systemAdmin";
import type { SystemStore } from "../../lib/settings/systemStore";
import { ThreadTitlesSection } from "./ThreadTitlesSection";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  resetRegisteredAlternateAccounts();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

const catalog: HarnessCatalogEntry[] = [
  {
    harnessId: "claude",
    label: "Claude Code",
    models: [
      { id: "claude-haiku-5-5", label: "Haiku 5.5", reasoningOptions: [] },
      { id: "claude-sonnet-5-5", label: "Sonnet 5.5", reasoningOptions: [] },
    ],
    permissions: [],
  },
  {
    harnessId: "claude-alt",
    label: "Alternate",
    parentHarnessId: "claude",
    accountLabel: "Alternate",
    models: [{ id: "claude-haiku-5-5", label: "Haiku 5.5", reasoningOptions: [] }],
    permissions: [],
  },
  {
    harnessId: "codex",
    label: "Codex",
    models: [{ id: "gpt-6", label: "GPT-6", reasoningOptions: [] }],
    permissions: [],
  },
];

describe("ThreadTitlesSection", () => {
  it("renders ModelField with harness and AccountTag and disables the primary model in Fallback", () => {
    setRegisteredAlternateAccounts([
      { id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true },
    ]);
    const store = {
      titles: () => ({
        enabled: true,
        primary: { provider: "claude-alt", model: "claude-haiku-5-5" },
        fallback: null,
        rest: [],
        instructions: "",
      }),
      pendingTitles: () => null,
      savingTitles: () => false,
      toggleTitles: async () => {},
      saveTitles: async () => ({ models: null, instructions: null }),
    } as unknown as SystemStore;

    dispose = render(
      () => (
        <div role="dialog">
          <ThreadTitlesSection
            store={store}
            catalog={catalog}
            autoPick={null}
            connected
            banner={() => null}
            onBack={() => {}}
            onDiscardClose={() => {}}
            onRegisterCloseGuard={() => {}}
          />
        </div>
      ),
      document.body,
    );

    const primary = document.querySelector<HTMLButtonElement>("#thread-titles-primary")!;
    expect(primary.textContent).toContain("Haiku 5.5");
    expect(primary.textContent).toContain("Claude Code");
    expect(primary.textContent).toContain("Alternate");

    const fallback = document.querySelector<HTMLButtonElement>("#thread-titles-fallback")!;
    expect(fallback.textContent?.trim()).toBe("None");
    fallback.click();
    flush();

    const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
    const altTab = [
      ...popover.querySelectorAll<HTMLElement>('[role="radiogroup"] [role="radio"]'),
    ].find((el) => el.textContent?.trim() === "Alternate")!;
    altTab.click();
    flush();
    const haikuOption = popover.querySelector<HTMLButtonElement>(
      '[role="listbox"][aria-label="Fallback model"] [role="option"]',
    )!;
    expect(haikuOption.textContent).toContain("Haiku 5.5");
    expect(haikuOption.disabled).toBe(true);
  });

  it("turns on as soon as a model is chosen without a fast one, and keeps unsaved instructions as a draft", async () => {
    const [titles, setTitles] = createSignal<ThreadTitles>({
      enabled: false,
      primary: null,
      fallback: null,
      rest: [],
      instructions: "",
    });
    const [saving, setSaving] = createSignal(false);
    let settle = () => {};
    const saveTitles = vi.fn(async (edit: ThreadTitlesEdit, turnOn: boolean) => {
      setSaving(true);
      await new Promise<void>((resolve) => (settle = resolve));
      setTitles((current) => ({ ...current, ...edit.models, enabled: turnOn || current.enabled }));
      setSaving(false);
      return NO_TITLES_EDIT;
    });
    const store = {
      titles,
      pendingTitles: () => null,
      savingTitles: saving,
      saveTitles,
    } as unknown as SystemStore;
    dispose = render(
      () => (
        <div role="dialog">
          <ThreadTitlesSection
            store={store}
            catalog={catalog}
            autoPick={{ kind: "not-installed" }}
            connected
            banner={() => null}
            onBack={() => {}}
            onDiscardClose={() => {}}
            onRegisterCloseGuard={() => {}}
          />
        </div>
      ),
      document.body,
    );
    const toggle = document.querySelector<HTMLButtonElement>('[role="switch"]')!;
    const primary = document.querySelector<HTMLButtonElement>("#thread-titles-primary")!;
    const button = (label: string) =>
      [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === label);
    const choose = () => {
      primary.click();
      flush();
      const popover = document.querySelector<HTMLElement>('[role="dialog"] [data-popover]')!;
      [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')]
        .find((el) => el.textContent?.includes("Sonnet 5.5"))!
        .click();
      flush();
    };

    expect([toggle.getAttribute("aria-checked"), toggle.disabled, primary.disabled]).toEqual([
      "false",
      true,
      false,
    ]);
    expect(document.body.textContent).toContain("No fast model installed");
    expect(primary.textContent).toContain("None available");

    choose();
    expect(saveTitles).toHaveBeenCalledWith(
      {
        models: {
          primary: { provider: "claude", model: "claude-sonnet-5-5" },
          fallback: null,
          rest: [],
        },
        instructions: null,
      },
      true,
    );
    expect(primary.textContent).toContain("Sonnet 5.5");
    expect(button("Save")).toBeUndefined();
    settle();
    await vi.waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(toggle.disabled).toBe(false);
    expect(document.body.textContent).not.toContain("No fast model installed");
    expect(button("Save")).toBeUndefined();

    setTitles((current) => ({ ...current, enabled: true, primary: null }));
    flush();
    const style = document.querySelector<HTMLTextAreaElement>("#thread-titles-style")!;
    style.value = "Prefer Linear keys.";
    style.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    choose();
    settle();
    await vi.waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(saveTitles.mock.lastCall?.[0].instructions).toBeNull();
    expect(style.value).toBe("Prefer Linear keys.");
    expect(button("Save")?.disabled).toBe(false);
  });
});
