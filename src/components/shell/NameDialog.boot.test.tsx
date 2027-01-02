import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalog as jaBoot } from "virtual:ren-i18n/ja";
import type * as RuntimeModule from "../../lib/i18n/runtime";
import { setLocale } from "../../lib/i18n/runtime";
import { clearNameRequest, requestName } from "../../lib/interaction/namePrompt";
import { stubMatchMedia } from "../../test/domStubs";
import { NameDialogHost } from "./NameDialog";

vi.mock("../../lib/i18n/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeModule>();
  const runtime = actual.createI18nRuntime({
    loadCatalog: async (locale) => {
      if (locale === "ja") return { catalog: jaBoot };
      return actual.defaultCatalogLoader(locale);
    },
    loadNamespace: async () => {
      throw new Error("unexpected lazy namespace load");
    },
  });
  return {
    ...actual,
    i18n: runtime.i18n,
    t: runtime.t,
    setLocale: runtime.setLocale,
    ensureI18nNamespaces: runtime.ensureNamespaces,
    hasI18nNamespaces: runtime.hasNamespaces,
  };
});

let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <NameDialogHost sheet={false} />, host);
});

afterEach(async () => {
  clearNameRequest();
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
  await setLocale("en", "en");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("NameDialog discard confirmation with boot-only catalog", () => {
  it("renders translated discard prompt and buttons in en and ja without loading settings namespace", async () => {
    requestName({
      title: "Rename thread",
      inputLabel: "Thread title",
      placeholder: "Thread title",
      maxLength: 80,
      initialValue: "Before",
      submitLabel: "Save",
      errorFallback: "Couldn't rename the thread.",
      normalize: (value) => value.trim() || null,
      onSubmit: () => {},
    });
    await vi.advanceTimersByTimeAsync(16);

    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    input.value = "After";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flush();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Discard unsaved changes?");
    expect(dialog.textContent).toContain("Keep editing");
    expect(dialog.textContent).toContain("Discard");
    expect(dialog.textContent).not.toContain("settings.dirtyGuard.");

    expect(await setLocale("ja")).toEqual({ ok: true, locale: "ja", formatLocale: "ja" });
    flush();
    expect(dialog.textContent).toContain(jaBoot["settings.dirtyGuard.prompt"]);
    expect(dialog.textContent).toContain(jaBoot["settings.dirtyGuard.keepEditing"]);
    expect(dialog.textContent).toContain(jaBoot["settings.dirtyGuard.discard"]);
    expect(dialog.textContent).not.toContain("settings.dirtyGuard.");
  });
});
