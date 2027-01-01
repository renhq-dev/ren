import { MiddleTruncate } from "../ui/MiddleTruncate";
import { FileChip } from "../shared/FileChip";
import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { clearCopyAnnouncement, copyAnnouncement } from "../../lib/copyFeedback";
import { setLocale, t } from "../../lib/i18n/runtime";
import { LOCAL_FILE_ORIGIN } from "../../lib/media/filePreview";
import { CopyPathButton, FileActionsMenu } from "./FileActions";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(async () => {
  clearCopyAnnouncement();
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  await setLocale("en", "en");
  vi.unstubAllGlobals();
});

describe("FileActionsMenu", () => {
  it("opens on closed ArrowDown/ArrowUp, focuses first/last menuitem, and maintains roving tabIndex", async () => {
    dispose = render(
      () => (
        <FileActionsMenu
          file={{ path: "/tmp/readme.md", origin: LOCAL_FILE_ORIGIN }}
          onError={() => {}}
        />
      ),
      document.body,
    );
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')!;
    trigger.focus();

    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
        ...init,
      });
      trigger.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    }

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    await new Promise((r) => requestAnimationFrame(r));
    const items = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    ];
    expect(items).toHaveLength(3);
    expect(document.getElementById(trigger.getAttribute("aria-controls")!)).toBe(
      items[0]?.closest('[role="menu"]'),
    );
    expect(document.activeElement).toBe(items[0]);
    expect(items.map((el) => el.tabIndex)).toEqual([0, -1, -1]);

    must(items[0], "first file action").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(items[1]);
    expect(items.map((el) => el.tabIndex)).toEqual([-1, 0, -1]);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flush();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.hasAttribute("aria-controls")).toBe(false);

    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
    flush();
    const reopened = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    ];
    const highlight = document.createElement("span");
    highlight.setAttribute("aria-hidden", "true");
    must(reopened.at(-1), "last file action").after(highlight);
    await new Promise((r) => requestAnimationFrame(r));
    expect(document.activeElement).toBe(reopened.at(-1));
    expect(reopened.map((el) => el.tabIndex)).toEqual([-1, -1, 0]);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flush();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
    flush();
    const first = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    first.focus();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(first);
  });

  it("announces localized copied feedback when copying a path", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    await setLocale("en-XA", "en");
    dispose = render(() => <CopyPathButton path="/tmp/readme.md" />, document.body);
    const btn = document.querySelector<HTMLButtonElement>("button")!;
    btn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copyAnnouncement()?.message).toBe(t("common.actions.copied"));
  });

  it("portals FileActionsMenu into its ancestor dialog root rather than an inner clipped wrapper", () => {
    dispose = render(
      () => (
        <div role="dialog" data-test-dialog="">
          <div data-test-body="">
            <FileActionsMenu
              file={{ path: "/tmp/readme.md", origin: LOCAL_FILE_ORIGIN }}
              onError={() => {}}
            />
          </div>
        </div>
      ),
      document.body,
    );
    const dialog = document.querySelector<HTMLElement>("[data-test-dialog]")!;
    const body = document.querySelector<HTMLElement>("[data-test-body]")!;
    const trigger = body.querySelector<HTMLButtonElement>('button[aria-label="File actions"]')!;
    trigger.click();
    flush();

    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="File actions"]')!;
    expect(menu.parentElement).toBe(dialog);
    expect(body.contains(menu)).toBe(false);
  });
});

describe("MiddleTruncate", () => {
  it("flattens embedded line breaks for single-line display while preserving raw copy and tooltip values", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const rawPath = "/demo/one\ntwo\r\nthree.txt";
    dispose = render(
      () => (
        <div>
          <MiddleTruncate text={rawPath} tooltip />
          <CopyPathButton path={rawPath} />
        </div>
      ),
      document.body,
    );

    const truncateEl = document.body.querySelector<HTMLElement>('[data-tooltip-overflow="true"]')!;
    expect(truncateEl.textContent).toBe("/demo/one two three.txt");
    expect(truncateEl.getAttribute("data-tooltip")).toBe(rawPath);

    const pathBtn = document.body.querySelector<HTMLButtonElement>("button")!;
    expect(pathBtn.getAttribute("aria-label")).toBe(`Copy path ${rawPath}`);
    expect(pathBtn.querySelector('[translate="no"]')?.textContent).toBe("/demo/one two three.txt");
    pathBtn.click();
    expect(writeText).toHaveBeenCalledWith(rawPath);
  });

  it("wires into CopyPathButton and FileChip with translate=no and full copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const fullPath = "/Users/alex/Developer/ren/src/components/ui/MiddleTruncate.tsx";
    dispose = render(
      () => (
        <div>
          <CopyPathButton path={fullPath} />
          <FileChip kind="file" label="very-long-attachment-filename-final-v2.pdf" />
        </div>
      ),
      document.body,
    );

    const pathBtn = document.body.querySelector<HTMLButtonElement>(
      `[aria-label="Copy path ${fullPath}"]`,
    )!;
    expect(pathBtn.querySelector('[translate="no"]')).not.toBeNull();
    pathBtn.click();
    expect(writeText).toHaveBeenCalledWith(fullPath);

    const chipTruncate = document.body.querySelector<HTMLElement>(
      '[data-tooltip="very-long-attachment-filename-final-v2.pdf"][data-tooltip-overflow="true"]',
    )!;
    expect(chipTruncate).not.toBeNull();
    expect(chipTruncate.getAttribute("translate")).toBe("no");
    expect(chipTruncate.textContent).toBe("very-long-attachment-filename-final-v2.pdf");
  });
});
