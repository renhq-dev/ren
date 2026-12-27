import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCopyAnnouncement, copyAnnouncement } from "../../lib/copyFeedback";
import { buildHostDiagnostics } from "../../lib/daemon/hostsAdmin";
import HostDiagnosticsView from "./HostDiagnosticsView";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  clearCopyAnnouncement();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  clearCopyAnnouncement();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("HostDiagnosticsView", () => {
  it("announces diagnostics copy through copyFeedback and surfaces failure notice when clipboard fails", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const host = document.createElement("div");
    document.body.append(host);

    const report = buildHostDiagnostics(
      { version: "0.22.3", build: "fedcba987654", features: undefined },
      [],
      null,
      "  PATH: /Users/private",
    );
    dispose = render(
      () => <HostDiagnosticsView text={report} onBack={() => {}} onRegisterCloseGuard={() => {}} />,
      host,
    );

    const copyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Copy",
    )!;
    copyBtn.click();

    await vi.waitFor(() => expect(copyAnnouncement()?.message).toBe("Copied diagnostics"));
    expect(writeText).toHaveBeenCalledWith(host.querySelector("pre")?.textContent);
    expect(report).toContain("fedcba987654");
    expect(report).not.toMatch(/private|Remote|sidebar/);

    clearCopyAnnouncement();
    writeText.mockRejectedValueOnce(new Error("denied"));
    copyBtn.click();

    await vi.waitFor(() => expect(host.textContent).toContain("Couldn't copy"));
    expect(copyAnnouncement()).toBeNull();
  });
});
