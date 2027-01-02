import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCopyAnnouncement,
  COPY_FEEDBACK_MS,
  COPY_REANNOUNCE_DELAY_MS,
  createCopyFeedback,
} from "../../lib/copyFeedback";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { must } from "../../test/assert";
import { CopyButton } from "./CopyButton";
import { CopyIcon } from "./CopyIcon";

let host: HTMLDivElement;
let dispose: () => void;
let copiedTexts: string[];

beforeEach(() => {
  vi.useFakeTimers();
  clearCopyAnnouncement();
  copiedTexts = [];
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  clearCopyAnnouncement();
  dispose?.();
  host.remove();
  vi.useRealTimers();
});

describe("CopyButton", () => {
  it("copies text, updates labels and tooltip, coordinates shared keys, and announces politely", async () => {
    const shared = createCopyFeedback(async (text) => {
      copiedTexts.push(text);
      return true;
    });
    dispose = render(
      () => (
        <>
          <CopyButton
            text="/Users/dev/ren"
            label="Copy path"
            copiedLabel="Copied path"
            feedback={shared}
            copyKey="path"
          />
          <CopyButton
            text="feat/ds-buttons"
            label="Copy branch"
            copiedLabel="Copied branch"
            feedback={shared}
            copyKey="branch"
          />
        </>
      ),
      host,
    );

    const announcers = document.body.querySelectorAll<HTMLElement>("[data-live-announce]");
    expect(announcers).toHaveLength(1);
    const announcer = must(announcers[0], "announcer");
    expect(announcer.getAttribute("aria-live")).toBe("polite");
    expect(announcer.getAttribute("role")).toBe("status");
    expect(announcer.textContent).toBe("");

    const buttons = [...host.querySelectorAll("button")];
    const pathBtn = must(buttons[0], "pathBtn");
    const branchBtn = must(buttons[1], "branchBtn");
    expect(pathBtn.getAttribute("aria-label")).toBe("Copy path");
    expect(pathBtn.getAttribute("data-tooltip")).toBe("Copy path");
    expect(pathBtn.getAttribute("data-copied")).toBeNull();

    pathBtn.focus();
    pathBtn.click();
    await Promise.resolve();
    flush();
    expect(copiedTexts).toEqual(["/Users/dev/ren"]);
    expect(pathBtn.getAttribute("aria-label")).toBe("Copied path");
    expect(pathBtn.getAttribute("data-tooltip")).toBe("Copied");
    expect(pathBtn.getAttribute("data-copied")).toBe("true");
    expect(branchBtn.getAttribute("data-copied")).toBeNull();
    expect(announcer.textContent).toBe("Copied path");
    expect(document.activeElement).toBe(pathBtn);

    branchBtn.click();
    await Promise.resolve();
    flush();
    expect(copiedTexts).toEqual(["/Users/dev/ren", "feat/ds-buttons"]);
    expect(pathBtn.getAttribute("data-copied")).toBeNull();
    expect(branchBtn.getAttribute("aria-label")).toBe("Copied branch");
    expect(branchBtn.getAttribute("data-tooltip")).toBe("Copied");
    expect(branchBtn.getAttribute("data-copied")).toBe("true");
    expect(announcer.textContent).toBe("Copied branch");

    branchBtn.click();
    await Promise.resolve();
    flush();
    expect(announcer.textContent).toBe("");
    await vi.advanceTimersByTimeAsync(COPY_REANNOUNCE_DELAY_MS);
    flush();
    expect(announcer.textContent).toBe("Copied branch");

    await vi.advanceTimersByTimeAsync(COPY_FEEDBACK_MS);
    flush();
    expect(branchBtn.getAttribute("data-copied")).toBeNull();
    expect(branchBtn.getAttribute("aria-label")).toBe("Copy branch");
    expect(branchBtn.getAttribute("data-tooltip")).toBe("Copy branch");
    expect(announcer.textContent).toBe("");

    branchBtn.click();
    await Promise.resolve();
    flush();
    branchBtn.click();
    await Promise.resolve();
    flush();
    expect(announcer.textContent).toBe("");
    announcePolite("Confirm remove", Symbol("arm"));
    flush();
    expect(announcer.textContent).toBe("Confirm remove");
    await vi.advanceTimersByTimeAsync(COPY_REANNOUNCE_DELAY_MS);
    flush();
    expect(announcer.textContent).toBe("Confirm remove");
  });

  it("swaps CopyIcon between idle, pending spinner, and copied check states", async () => {
    const [pending, setPending] = createSignal(false);
    const [copied, setCopied] = createSignal(false);
    dispose = render(() => <CopyIcon copied={copied()} pending={pending()} size={14} />, host);
    const wrap = must(host.querySelector<HTMLElement>("[data-copied]") ?? undefined, "wrap");
    expect(wrap.getAttribute("data-copied")).toBe("false");
    expect(wrap.getAttribute("data-pending")).toBeNull();

    setPending(true);
    flush();
    await vi.advanceTimersByTimeAsync(32);
    flush();
    expect(wrap.getAttribute("data-pending")).toBe("true");
    expect(wrap.getAttribute("data-copied")).toBe("false");
    expect(wrap.querySelector("svg")).not.toBeNull();

    setPending(false);
    setCopied(true);
    flush();
    await vi.advanceTimersByTimeAsync(32);
    flush();
    expect(wrap.getAttribute("data-pending")).toBeNull();
    expect(wrap.getAttribute("data-copied")).toBe("true");
  });
});
