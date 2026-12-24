import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPY_FEEDBACK_MS, createCopyFeedback } from "../../lib/copyFeedback";
import { CopyButton } from "./CopyButton";

let host: HTMLDivElement;
let dispose: () => void;
let copiedTexts: string[];

beforeEach(() => {
  vi.useFakeTimers();
  copiedTexts = [];
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  host.remove();
  vi.useRealTimers();
});

describe("CopyButton", () => {
  it("copies text, updates labels and tooltip, and coordinates shared feedback keys", async () => {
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
            iconSize={13}
            reveal="hover"
            feedback={shared}
            copyKey="path"
          />
          <CopyButton
            text="feat/ds-buttons"
            label="Copy branch"
            copiedLabel="Copied branch"
            iconSize={13}
            reveal="hover"
            feedback={shared}
            copyKey="branch"
          />
        </>
      ),
      host,
    );

    const [pathBtn, branchBtn] = [...host.querySelectorAll("button")];
    expect(pathBtn.getAttribute("aria-label")).toBe("Copy path");
    expect(pathBtn.getAttribute("data-tooltip")).toBe("Copy path");
    expect(pathBtn.getAttribute("data-copied")).toBeNull();

    pathBtn.click();
    await Promise.resolve();
    expect(copiedTexts).toEqual(["/Users/dev/ren"]);
    expect(pathBtn.getAttribute("aria-label")).toBe("Copied path");
    expect(pathBtn.getAttribute("data-tooltip")).toBe("Copied");
    expect(pathBtn.getAttribute("data-copied")).toBe("true");
    expect(branchBtn.getAttribute("data-copied")).toBeNull();

    branchBtn.click();
    await Promise.resolve();
    expect(copiedTexts).toEqual(["/Users/dev/ren", "feat/ds-buttons"]);
    expect(pathBtn.getAttribute("data-copied")).toBeNull();
    expect(branchBtn.getAttribute("aria-label")).toBe("Copied branch");
    expect(branchBtn.getAttribute("data-tooltip")).toBe("Copied");
    expect(branchBtn.getAttribute("data-copied")).toBe("true");

    await vi.advanceTimersByTimeAsync(COPY_FEEDBACK_MS);
    expect(branchBtn.getAttribute("data-copied")).toBeNull();
    expect(branchBtn.getAttribute("aria-label")).toBe("Copy branch");
    expect(branchBtn.getAttribute("data-tooltip")).toBe("Copy branch");
  });
});
