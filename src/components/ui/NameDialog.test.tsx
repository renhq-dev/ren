import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestName } from "../../lib/interaction/namePrompt";
import { NameDialogHost } from "./NameDialog";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <NameDialogHost sheet={false} />, host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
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
};

describe("NameDialog", () => {
  it("closes on Escape when nothing was typed", async () => {
    await open("Work");
    escape();
    await new Promise((resolve) => setTimeout(resolve, 400));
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
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(dialog()).toBeNull();
  });

  it("submits without creating computations outside a root", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await open("Work");
    type("Clients");
    document.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit();
    await new Promise((resolve) => setTimeout(resolve, 400));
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
});
