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
      items: ["**Settings:** calm layout."],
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
  it("renders current version groups and inline markdown without a version picker and links to Full changelog", () => {
    const onClose = vi.fn();
    dispose = render(
      () => <WhatsNewDialog open notes={NOTES} isMobile={false} onClose={onClose} />,
      container,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("aria-label")).toBe("What's new");
    expect(dialog.textContent).toContain("What's new");
    expect(dialog.textContent).toContain("v0.2.0, Dec 24, 2026");
    expect(dialog.textContent).not.toContain("·");
    expect(dialog.querySelector("select, [role='tablist'], [role='combobox']")).toBeNull();

    const headings = [...dialog.querySelectorAll("h3")].map((el) => el.textContent?.trim());
    expect(headings).toEqual(["Added", "Changed", "Fixed", "Removed"]);
    expect(dialog.querySelector("strong")?.textContent).toBe("Markdown preview:");
    expect([...dialog.querySelectorAll("code")].map((el) => el.textContent)).toEqual([
      "ren",
      "ren",
    ]);

    const docsLink = dialog.querySelector<HTMLAnchorElement>('a[href="https://renhq.dev/docs"]');
    expect(docsLink).not.toBeNull();
    expect(docsLink!.textContent).toBe("docs");
    expect(dialog.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(dialog.textContent).toContain("Ignore bad links.");

    const footerLink = dialog.querySelector<HTMLAnchorElement>(
      `footer a[href="${CHANGELOG_URL}#v0.2.0"]`,
    );
    expect(footerLink).not.toBeNull();
    expect(footerLink!.textContent).toContain("Full changelog");
    expect(footerLink!.target).toBe("_blank");
  });

  it("closes on Escape and restores focus to the trigger element", () => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.textContent = "Open what's new";
    Object.defineProperty(trigger, "offsetParent", { value: document.body, configurable: true });
    container.append(trigger);
    trigger.focus();

    const [open, setOpen] = createSignal(true);
    let closed = false;
    dispose = render(
      () => (
        <WhatsNewDialog
          open={open()}
          notes={NOTES}
          isMobile={false}
          getReturnFocusEl={() => trigger}
          onClose={() => {
            closed = true;
            setOpen(false);
          }}
        />
      ),
      container,
    );
    frames.flush();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(document.activeElement).toBe(dialog);

    dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(closed).toBe(true);
    frames.flush();
    expect(document.activeElement).toBe(trigger);
  });
});
