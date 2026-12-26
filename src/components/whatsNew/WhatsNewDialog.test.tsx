import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n, setLocale, t } from "../../lib/i18n/runtime";
import { createWhatsNewLoader, type LazyWhatsNewModule } from "../../lib/i18n/whats-new/loader";
import {
  CHANGELOG_URL,
  type LocalizedReleaseNotes,
  type ReleaseMetadata,
} from "../../lib/platform/changelog";
import { stubFrames, stubMatchMedia } from "../../test/domStubs";
import { WhatsNewDialog } from "./WhatsNewDialog";

const META: ReleaseMetadata = {
  version: "0.2.0",
  date: "2026-12-24",
  itemCount: 4,
  sourceDigest: "digest-020",
};

const NOTES: LocalizedReleaseNotes = {
  version: "0.2.0",
  locale: "en",
  date: "2026-12-24",
  sourceDigest: "digest-020",
  intro: [
    [
      { kind: "text", text: "Overview for " },
      { kind: "code", text: "ren" },
      { kind: "text", text: "." },
    ],
  ],
  groups: [
    {
      id: "added",
      heading: "Added",
      items: [
        {
          id: "added.markdown-preview",
          title: [{ kind: "text", text: "Markdown preview:" }],
          paragraphs: [
            [
              { kind: "text", text: "open " },
              {
                kind: "link",
                href: "https://renhq.dev/docs",
                children: [{ kind: "text", text: "docs" }],
              },
              { kind: "text", text: " with " },
              { kind: "code", text: "ren" },
              { kind: "text", text: "." },
            ],
          ],
        },
        {
          id: "added.plain",
          title: null,
          paragraphs: [[{ kind: "text", text: "Ignore bad links." }]],
        },
      ],
    },
    {
      id: "changed",
      heading: "Changed",
      items: [
        {
          id: "changed.settings",
          title: [{ kind: "text", text: "Settings:" }],
          paragraphs: [
            [{ kind: "text", text: "calm layout." }],
            [{ kind: "text", text: "Second paragraph detail." }],
          ],
        },
      ],
    },
    {
      id: "fixed",
      heading: "Fixed",
      items: [
        {
          id: "fixed.scroll",
          title: null,
          paragraphs: [[{ kind: "text", text: "Fixed scroll anchor." }]],
        },
      ],
    },
    {
      id: "removed",
      heading: "Removed",
      items: [
        {
          id: "removed.flag",
          title: null,
          paragraphs: [[{ kind: "text", text: "Removed legacy flag." }]],
        },
      ],
    },
  ],
};

let container: HTMLDivElement;
let dispose: (() => void) | null = null;
let frames: ReturnType<typeof stubFrames>;

beforeAll(async () => {
  await initI18n();
});

beforeEach(() => {
  frames = stubFrames();
  stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  await setLocale("en");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("WhatsNewDialog", () => {
  it("mounts shell immediately, renders loading then structured notes, and fires onDisplayed only once ready", async () => {
    const pending = Promise.withResolvers<LazyWhatsNewModule>();
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: () => pending.promise,
    });
    const onClose = vi.fn();
    const onDisplayed = vi.fn();

    dispose = render(
      () => (
        <WhatsNewDialog
          open
          meta={META}
          loader={loader}
          isMobile={false}
          onDisplayed={onDisplayed}
          onClose={onClose}
        />
      ),
      container,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute("aria-label")).toBe("What's new");
    expect(dialog.querySelector("h2")?.textContent).toBe("What's new");
    expect(dialog.textContent).toContain("v0.2.0");
    expect(dialog.textContent).toContain("Dec 24, 2026");
    expect(dialog.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(onDisplayed).not.toHaveBeenCalled();

    pending.resolve({ notes: NOTES });
    await vi.waitFor(() =>
      expect(dialog.querySelector('[role="region"][aria-label="Release notes"]')).not.toBeNull(),
    );
    expect(onDisplayed).toHaveBeenCalledOnce();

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

  it("shows error state with Retry without marking seen on failure, and recovers on Retry", async () => {
    let fail = true;
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async () => {
        if (fail) throw new Error("network down");
        return { notes: NOTES };
      },
    });
    const onDisplayed = vi.fn();

    dispose = render(
      () => (
        <WhatsNewDialog
          open
          meta={META}
          loader={loader}
          isMobile={false}
          onDisplayed={onDisplayed}
          onClose={() => {}}
        />
      ),
      container,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    await vi.waitFor(() => expect(dialog.querySelector('[role="alert"]')).not.toBeNull());
    expect(dialog.textContent).toContain("Couldn't load release notes");
    expect(onDisplayed).not.toHaveBeenCalled();

    const retryBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.textContent?.trim() === "Retry",
    )!;
    expect(retryBtn).toBeDefined();
    retryBtn.focus();
    fail = false;
    retryBtn.click();

    await vi.waitFor(() =>
      expect(dialog.querySelector('[role="region"][aria-label="Release notes"]')).not.toBeNull(),
    );
    expect(onDisplayed).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(
      dialog.querySelector('[role="region"][aria-label="Release notes"]'),
    );
  });

  it("renders Japanese full-width colon titles without extra ASCII space and ignores stale responses on close", async () => {
    const pending = Promise.withResolvers<LazyWhatsNewModule>();
    const jaNotes: LocalizedReleaseNotes = {
      ...NOTES,
      locale: "ja",
      intro: [],
      groups: [
        {
          id: "added",
          heading: "追加",
          items: [
            {
              id: "added.ja",
              title: [{ kind: "text", text: "機能：" }],
              paragraphs: [[{ kind: "text", text: "詳細です。" }]],
            },
          ],
        },
      ],
    };
    const loader = createWhatsNewLoader({
      enabledLocales: ["en", "ja"],
      loadModule: () => pending.promise,
    });
    await setLocale("ja");
    const onDisplayed = vi.fn();
    const [open, setOpen] = createSignal(true);

    dispose = render(
      () => (
        <WhatsNewDialog
          open={open()}
          meta={META}
          loader={loader}
          isMobile={false}
          onDisplayed={onDisplayed}
          onClose={() => setOpen(false)}
        />
      ),
      container,
    );

    setOpen(false);
    pending.resolve({ notes: jaNotes });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onDisplayed).not.toHaveBeenCalled();

    setOpen(true);
    await vi.waitFor(() =>
      expect(document.querySelector('[role="region"]')?.getAttribute("aria-label")).toBe(
        t("ui.releaseNotes.regionLabel"),
      ),
    );
    expect(document.querySelector("li")?.textContent).toBe("機能：詳細です。");
    expect(onDisplayed).toHaveBeenCalledOnce();
  });

  it("does not mark seen when release notes resolve while mobile sheet swipe dismissal is in progress", async () => {
    const pending = Promise.withResolvers<LazyWhatsNewModule>();
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: () => pending.promise,
    });
    const onDisplayed = vi.fn();

    dispose = render(
      () => (
        <WhatsNewDialog
          open
          meta={META}
          loader={loader}
          isMobile
          onDisplayed={onDisplayed}
          onClose={() => {}}
        />
      ),
      container,
    );

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    dialog.dataset.catchable = "true";
    pending.resolve({ notes: NOTES });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dialog.querySelector('[role="region"][aria-label="Release notes"]')).not.toBeNull();
    expect(onDisplayed).not.toHaveBeenCalled();

    delete dialog.dataset.catchable;
    await vi.waitFor(() => expect(onDisplayed).toHaveBeenCalledOnce());

    dispose?.();
    dispose = null;
    const cachedOnDisplayed = vi.fn();
    dispose = render(
      () => (
        <WhatsNewDialog
          open
          meta={META}
          loader={loader}
          isMobile={false}
          onDisplayed={cachedOnDisplayed}
          onClose={() => {}}
        />
      ),
      container,
    );
    expect(document.querySelector('[role="region"][aria-label="Release notes"]')).not.toBeNull();
    expect(cachedOnDisplayed).toHaveBeenCalledOnce();
  });

  it("closes on Done and Escape and restores focus to the trigger element", async () => {
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async () => ({ notes: { ...NOTES, date: null } }),
    });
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
          meta={{ ...META, date: null }}
          loader={loader}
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

  it("forwards byKeyboard and motion to Dialog", async () => {
    stubMatchMedia((q) => q === "(pointer: coarse)");
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async () => ({ notes: NOTES }),
    });
    const trigger = document.createElement("button");
    trigger.type = "button";
    Object.defineProperty(trigger, "offsetParent", { value: document.body, configurable: true });
    container.append(trigger);
    trigger.focus();

    const [open, setOpen] = createSignal(true);
    dispose = render(
      () => (
        <WhatsNewDialog
          open={open()}
          meta={META}
          loader={loader}
          isMobile={false}
          byKeyboard
          getReturnFocusEl={() => trigger}
          onClose={() => setOpen(false)}
        />
      ),
      container,
    );
    frames.flush();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.dataset.motion).toBe("none");

    const doneButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => el.textContent?.trim() === "Done",
    )!;
    doneButton.click();
    frames.flush();
    expect(document.activeElement).toBe(trigger);
  });
});
