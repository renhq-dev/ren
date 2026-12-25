import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANGELOG_URL, type CurrentReleaseNotes } from "../../lib/platform/changelog";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { WhatsNewDialog } from "./WhatsNewDialog";

const NOTES: CurrentReleaseNotes = {
  version: "0.2.0",
  date: "2026-12-24",
  intro: "Overview for `ren`.",
  groups: [
    {
      heading: "Added",
      items: [
        "**Markdown preview:** open [docs](https://renhq.dev/docs) with `ren`.",
        "Ignore [bad](javascript:alert(1)) links.",
      ],
    },
    {
      heading: "Changed",
      items: ["**Settings:** calm layout.\n\nSecond paragraph detail."],
    },
    {
      heading: "Fixed",
      items: ["Fixed scroll anchor."],
    },
    {
      heading: "Removed",
      items: ["Removed legacy flag."],
    },
  ],
};

let container: HTMLDivElement;
let dispose: (() => void) | null = null;
let frames: ReturnType<typeof stubFrames>;

beforeEach(() => {
  frames = stubFrames();
  stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("WhatsNewDialog", () => {
  it("renders 16px header with version pill and date, uncounted headings, inline bulleted entries, and footer controls", () => {
    const onClose = vi.fn();
    dispose = render(
      () => <WhatsNewDialog open notes={NOTES} isMobile={false} onClose={onClose} />,
      container,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("aria-label")).toBe("What's new");
    expect(dialog.querySelector("h2")?.textContent).toBe("What's new");
    expect(dialog.textContent).toContain("v0.2.0");
    expect(dialog.textContent).toContain("Dec 24, 2026");
    expect(dialog.textContent).not.toContain("v0.2.0, Dec 24, 2026");
    expect(dialog.textContent).not.toContain("·");
    expect(dialog.querySelector("select, [role='tablist'], [role='combobox']")).toBeNull();

    const headings = [...dialog.querySelectorAll("h3")].map((el) => el.textContent?.trim());
    expect(headings).toEqual(["Added", "Changed", "Fixed", "Removed"]);
    expect(dialog.querySelectorAll("h3 span")).toHaveLength(0);

    const items = [...dialog.querySelectorAll("li")];
    expect(items[0]?.textContent).toBe("Markdown preview: open docs with ren.");
    expect(items[0]?.querySelector("strong")?.textContent).toBe("Markdown preview:");
    expect(items[0]?.querySelectorAll("p")).toHaveLength(0);

    expect(items[1]?.textContent).toBe("Ignore bad links.");
    expect(items[1]?.querySelectorAll("p")).toHaveLength(0);

    const multiParagraphs = [...(items[2]?.querySelectorAll("p") ?? [])].map(
      (el) => el.textContent,
    );
    expect(multiParagraphs).toEqual(["Settings: calm layout.", "Second paragraph detail."]);
    expect(items[2]?.querySelector("strong")?.textContent).toBe("Settings:");

    expect([...dialog.querySelectorAll("code")].map((el) => el.textContent)).toEqual([
      "ren",
      "ren",
    ]);

    const docsLink = dialog.querySelector<HTMLAnchorElement>('a[href="https://renhq.dev/docs"]');
    expect(docsLink).not.toBeNull();
    expect(docsLink!.textContent).toBe("docs");
    expect(docsLink!.target).toBe("_blank");
    expect(docsLink!.rel).toBe("noopener noreferrer");
    expect(dialog.querySelector('a[href^="javascript:"]')).toBeNull();

    const footerLink = dialog.querySelector<HTMLAnchorElement>(`a[href="${CHANGELOG_URL}#v0.2.0"]`);
    expect(footerLink).not.toBeNull();
    expect(footerLink!.textContent).toContain("Full changelog");
    expect(footerLink!.target).toBe("_blank");

    const doneButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.textContent?.trim() === "Done",
    );
    expect(doneButton).toBeDefined();
    doneButton!.click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes on Done and Escape and restores focus to the trigger element", () => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.textContent = "Open what's new";
    Object.defineProperty(trigger, "offsetParent", { value: document.body, configurable: true });
    container.append(trigger);
    trigger.focus();

    const [open, setOpen] = createSignal(true);
    let closeCount = 0;
    dispose = render(
      () => (
        <WhatsNewDialog
          open={open()}
          notes={{ ...NOTES, date: null }}
          isMobile={false}
          getReturnFocusEl={() => trigger}
          onClose={() => {
            closeCount++;
            setOpen(false);
          }}
        />
      ),
      container,
    );
    frames.flush();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).not.toContain("Dec 24, 2026");
    expect(document.activeElement).toBe(dialog);

    dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(closeCount).toBe(1);
    frames.flush();
    expect(document.activeElement).toBe(trigger);

    setOpen(true);
    frames.flush();
    const reopened = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const doneButton = [...reopened.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.textContent?.trim() === "Done",
    )!;
    doneButton.click();
    expect(closeCount).toBe(2);
    frames.flush();
    expect(document.activeElement).toBe(trigger);
  });
});
