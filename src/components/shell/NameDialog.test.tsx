import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../lib/i18n/runtime";
import { clearNameRequest, requestName } from "../../lib/interaction/namePrompt";
import { ApiKeyForm } from "../shared/ApiKeyForm";
import { requestNewFolder } from "../shared/FolderMenuRows";
import { NameDialogHost } from "./NameDialog";
import { MODAL_EXIT_MS } from "../../lib/motion/presence";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  stubMatchMedia();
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

const settle = () => vi.advanceTimersByTimeAsync(16);
const escape = () =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
const dialog = () => document.querySelector('[role="dialog"]');
const strip = () => document.body.textContent?.includes("Discard unsaved changes?") ?? false;
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);

const open = async (
  initialValue: string,
  onSubmit: (value: string) => void | Promise<void> = () => {},
) => {
  requestName({
    title: "Rename folder",
    inputLabel: "Folder name",
    placeholder: "Folder name",
    maxLength: 40,
    initialValue,
    submitLabel: "Save",
    errorFallback: "Couldn't rename the folder.",
    normalize: (value) => value.trim() || null,
    onSubmit,
  });
  await settle();
};

const type = (value: string) => {
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  input.value = value;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  flush();
};

describe("NameDialog", () => {
  it("rejects a blank rename unless the caller opts in", async () => {
    const submit = vi.fn();
    await open("Work", submit);
    type("  ");
    expect(button("Save")?.disabled).toBe(true);
    document.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit();
    expect(submit).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
  });

  it("guards a cleared label during discard, save, and retry", async () => {
    const pending = Promise.withResolvers<void>();
    const submit = vi.fn().mockReturnValueOnce(pending.promise);
    requestName({
      title: "Rename",
      inputLabel: "Label",
      placeholder: "Studio",
      maxLength: 64,
      initialValue: "Desk",
      allowEmpty: true,
      hint: () => "Studio",
      submitLabel: "Save",
      errorFallback: "Failed",
      normalize: (value) => value.trim(),
      onSubmit: submit,
    });
    await settle();
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    const form = input.form!;
    const hint = input.getAttribute("aria-describedby")!;
    expect(document.getElementById(hint)?.textContent).toBe("Studio");
    type(" Desk ");
    expect(button("Save")?.disabled).toBe(true);
    type(" ");
    expect(button("Save")?.disabled).toBe(false);
    button("Cancel")!.click();
    await settle();
    expect(strip()).toBe(true);
    escape();
    await settle();
    expect(strip()).toBe(false);
    form.requestSubmit();
    escape();
    form.requestSubmit();
    flush();
    expect(submit).toHaveBeenCalledExactlyOnceWith("");
    expect(input.disabled).toBe(true);
    expect(button("Save")?.getAttribute("aria-busy")).toBe("true");
    pending.reject(new Error("Offline"));
    await settle();
    expect(input.getAttribute("aria-invalid")).toBeNull();
    const ids = input.getAttribute("aria-describedby")!.split(" ");
    expect(ids).toContain(hint);
    expect(
      ids.some((id) =>
        document.querySelector('[role="alert"]')?.contains(document.getElementById(id)),
      ),
    ).toBe(true);
    expect(button("Save")?.disabled).toBe(false);
    form.requestSubmit();
    await vi.advanceTimersByTimeAsync(MODAL_EXIT_MS);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(dialog()).toBeNull();
  });

  it("closes on Escape when nothing was typed", async () => {
    await open("Work");
    escape();
    await vi.advanceTimersByTimeAsync(MODAL_EXIT_MS);
    expect(strip()).toBe(false);
    expect(dialog()).toBeNull();
  });

  it("asks before Escape or × drops typed input, and Escape on the strip keeps editing", async () => {
    await open("Work");
    type("Clients");
    escape();
    await settle();
    expect(strip()).toBe(true);
    expect(dialog()).not.toBeNull();

    escape();
    await settle();
    expect(strip()).toBe(false);
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')!.value).toBe(
      "Clients",
    );

    document.querySelector<HTMLButtonElement>('[aria-label="Close Rename folder"]')!.click();
    await settle();
    expect(strip()).toBe(true);
    button("Keep editing")!.click();
    await settle();
    expect(strip()).toBe(false);

    button("Cancel")!.click();
    await settle();
    expect(strip()).toBe(true);
    expect(dialog()).not.toBeNull();

    button("Discard")!.click();
    await vi.advanceTimersByTimeAsync(MODAL_EXIT_MS);
    expect(dialog()).toBeNull();
  });

  it("submits without creating computations outside a root", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await open("Work");
    type("Clients");
    document.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit();
    await vi.advanceTimersByTimeAsync(MODAL_EXIT_MS);
    expect(dialog()).toBeNull();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("createRoot");
    warn.mockRestore();
  });

  it("associates async save errors via aria-describedby without setting aria-invalid", async () => {
    await open("Work", () => Promise.reject(new Error("Host unreachable")));
    const input = document.querySelector('[role="dialog"] input');
    const formEl = document.querySelector('[role="dialog"] form');
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect(formEl).toBeInstanceOf(HTMLFormElement);
    if (!(input instanceof HTMLInputElement) || !(formEl instanceof HTMLFormElement)) return;

    expect(input.getAttribute("enterkeyhint")).toBe("done");
    expect(input.getAttribute("autocorrect")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBeNull();

    type("Clients");
    formEl.requestSubmit();
    await settle();

    const alert = document.querySelector('[role="dialog"] [role="alert"]');
    expect(alert).not.toBeNull();
    const describedBy = input.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const messageEl = describedBy ? document.getElementById(describedBy) : null;
    expect(messageEl).not.toBeNull();
    expect(alert?.contains(messageEl)).toBe(true);
    expect(messageEl?.textContent).toBe("Host unreachable");
    expect(input.getAttribute("aria-invalid")).toBeNull();

    const dismissBtn = document.querySelector('[role="dialog"] button[aria-label="Dismiss"]');
    expect(dismissBtn).toBeInstanceOf(HTMLButtonElement);
    if (dismissBtn instanceof HTMLButtonElement) dismissBtn.click();
    await settle();
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBeNull();

    formEl.requestSubmit();
    await settle();
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    type("Clients 2");
    expect(input.getAttribute("aria-describedby")).toBeNull();
  });

  it("re-translates requestNewFolder labels and fallback errors when locale changes while open", async () => {
    requestNewFolder(() => {
      throw new Error("");
    });
    await settle();

    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    const formEl = document.querySelector<HTMLFormElement>('[role="dialog"] form')!;
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("New folder");
    expect(input.getAttribute("aria-label")).toBe("New folder name");

    type("Trips");
    formEl.requestSubmit();
    await settle();
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
      "Couldn't create folder.",
    );

    await setLocale("en-XA", "en");
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe(
      t("ui.folderMenu.newFolderTitle"),
    );
    expect(input.getAttribute("aria-label")).toBe(t("ui.folderMenu.newFolderInputLabel"));
    expect(input.placeholder).toBe(t("ui.folderMenu.newFolderPlaceholder"));
    expect(
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')
        ?.textContent,
    ).toBe(t("ui.folderMenu.create"));
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
      t("ui.folderMenu.createFailed"),
    );
  });

  it("re-translates ApiKeyForm validation and save fallback errors when locale changes", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const cleanup = render(
      () => <ApiKeyForm submitLabel="Save" onSubmit={() => Promise.reject(new Error(""))} />,
      host,
    );
    try {
      const formEl = host.querySelector<HTMLFormElement>("form")!;
      const input = host.querySelector<HTMLInputElement>("input")!;
      formEl.requestSubmit();
      flush();
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("Enter an API key.");

      await setLocale("en-XA", "en");
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("ui.apiKeyForm.emptyError"));

      await setLocale("en", "en");
      input.value = "valid-key";
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      flush();
      formEl.requestSubmit();
      await settle();
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't save the key.");

      await setLocale("en-XA", "en");
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("ui.apiKeyForm.saveFailed"));
    } finally {
      cleanup();
    }
  });
});
