import { batch, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RELEASES_URL,
  TESTFLIGHT_URL,
  type AppUpdateNotice,
  type ManualCheckFeedback,
} from "../../lib/platform/appUpdateState";
import { CHANGELOG_URL, type ReleaseMetadata } from "../../lib/platform/changelog";
import type { NativeShell, NativeUpdateStatus } from "../../lib/platform/platform";
import { SidebarUpdateCard, type SidebarUpdateCardProps } from "./SidebarUpdateCard";

const IOS_SHELL: NativeShell = {
  platform: "ios",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.28.3",
};

const MAC_SHELL: NativeShell = {
  platform: "macos",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.28.3",
  commands: ["native_update_status", "check_native_update", "relaunch_app"],
};

const MAC_LEGACY_SHELL: NativeShell = {
  platform: "macos",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.28.3",
};

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.unstubAllGlobals();
});

const mount = (props: SidebarUpdateCardProps) => {
  dispose?.();
  dispose = render(() => <SidebarUpdateCard {...props} />, host);
};

const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent)?.trim() === label,
  );

describe("SidebarUpdateCard", () => {
  it("renders nothing when idle and announces transient checking, up-to-date, and error states", () => {
    const onRetryCheck = vi.fn();
    const onDismissError = vi.fn();
    const [feedback, setFeedback] = createSignal<ManualCheckFeedback>({ kind: "idle" });
    const [checking, setChecking] = createSignal(false);
    const [checkPending, setCheckPending] = createSignal(false);
    dispose = render(
      () => (
        <SidebarUpdateCard
          floating
          notice={null}
          shell={null}
          feedback={feedback()}
          checking={checking()}
          checkPending={checkPending()}
          onRetryCheck={onRetryCheck}
          onDismissError={onDismissError}
        />
      ),
      host,
    );

    expect(host.firstElementChild).toBeNull();

    setFeedback({ kind: "checking" });
    const checkingOverlay = host.querySelector<HTMLElement>("[data-sidebar-update-status]");
    expect(checkingOverlay?.dataset.sidebarUpdateStatus).toBe("checking");
    expect(checkingOverlay?.dataset.floating).toBe("true");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Checking for updates…");
    expect(button("Dismiss update")).toBeUndefined();
    expect(button("Dismiss update status")).toBeUndefined();

    setFeedback({ kind: "up-to-date" });
    const upToDateOverlay = host.querySelector<HTMLElement>("[data-sidebar-update-status]");
    expect(upToDateOverlay?.dataset.sidebarUpdateStatus).toBe("up-to-date");
    expect(upToDateOverlay?.dataset.floating).toBe("true");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Up to date");
    expect(button("Dismiss update status")).toBeUndefined();

    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    expect(host.querySelector("[data-sidebar-update-status]")).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't check for updates",
    );
    expect(host.textContent).toContain("HTTP 502");
    const retryBtn = button("Retry") as HTMLButtonElement;
    retryBtn.click();
    expect(onRetryCheck).toHaveBeenCalledOnce();

    setFeedback({ kind: "checking" });
    setChecking(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't check for updates",
    );
    expect(host.querySelector("[data-sidebar-update-status]")).toBeNull();
    expect((button("Retry") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Retry") as HTMLButtonElement).getAttribute("aria-busy")).toBeNull();

    setCheckPending(true);
    expect((button("Retry") as HTMLButtonElement).getAttribute("aria-busy")).toBe("true");

    setCheckPending(false);
    setChecking(false);
    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    const liveAnnounce = () =>
      document.querySelector<HTMLElement>("[data-live-announce]")?.textContent ?? "";
    expect(liveAnnounce().trim()).toBe("Couldn't check for updates. HTTP 502");
    const firstAnnouncement = liveAnnounce();

    setFeedback({ kind: "checking" });
    setChecking(true);
    setChecking(false);
    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    expect(liveAnnounce()).not.toBe(firstAnnouncement);
    expect(liveAnnounce().trim()).toBe("Couldn't check for updates. HTTP 502");

    setFeedback({ kind: "up-to-date" });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Up to date");

    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 503",
    });
    button("Dismiss update status")!.click();
    expect(onDismissError).toHaveBeenCalledOnce();
  });

  it("retains a native notice inline error during manual re-checks and announces repeated identical failures", () => {
    const [notice, setNotice] = createSignal<AppUpdateNotice | null>("native-update-required");
    const [feedback, setFeedback] = createSignal<ManualCheckFeedback>({ kind: "idle" });
    const [checking, setChecking] = createSignal(false);
    const [nativeError, setNativeError] = createSignal<string | null>(
      "Signature verification failed",
    );

    dispose = render(
      () => (
        <SidebarUpdateCard
          floating
          notice={notice()}
          shell={MAC_SHELL}
          hostVersion="0.29.0"
          nativeStatus={{ status: "error", message: "Signature verification failed" }}
          nativeError={nativeError()}
          feedback={feedback()}
          checking={checking()}
        />
      ),
      host,
    );

    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Signature verification failed");

    setFeedback({ kind: "checking" });
    setChecking(true);
    setNativeError(null);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Signature verification failed");

    batch(() => {
      setNativeError("Signature verification failed");
      setChecking(false);
    });
    setFeedback({ kind: "idle" });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Signature verification failed");
    expect(document.querySelector("[data-live-announce]")?.textContent?.trim()).toBe(
      "Signature verification failed",
    );

    setFeedback({ kind: "checking" });
    setChecking(true);
    setNativeError(null);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Signature verification failed");

    setChecking(false);
    setFeedback({ kind: "idle" });
    expect(host.querySelector('[role="alert"]')).toBeNull();

    setNativeError("Couldn't restart ren.");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't restart ren.");
    batch(() => {
      setNotice("native-update-ready");
      setChecking(true);
      setNativeError(null);
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("does not let an occluded native error override or emit announcements during manual host error retries", () => {
    const [feedback, setFeedback] = createSignal<ManualCheckFeedback>({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    const [checking, setChecking] = createSignal(false);
    const [nativeError, setNativeError] = createSignal<string | null>("Download failed");
    const liveAnnounce = () =>
      document.querySelector<HTMLElement>("[data-live-announce]")?.textContent ?? "";

    dispose = render(
      () => (
        <SidebarUpdateCard
          floating
          notice="native-update-required"
          shell={MAC_SHELL}
          hostVersion="0.29.0"
          nativeStatus={{ status: "error", message: "Download failed" }}
          nativeError={nativeError()}
          feedback={feedback()}
          checking={checking()}
        />
      ),
      host,
    );

    batch(() => {
      setFeedback({ kind: "checking" });
      setChecking(true);
      setNativeError(null);
    });
    batch(() => {
      setNativeError("Download failed");
      setChecking(false);
    });
    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    expect(liveAnnounce().trim()).toBe("Couldn't check for updates. HTTP 502");

    const afterRepeat = liveAnnounce();
    batch(() => {
      setFeedback({ kind: "checking" });
      setChecking(true);
      setNativeError(null);
    });
    batch(() => {
      setNativeError("Download failed");
      setChecking(false);
    });
    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 503",
    });
    expect(liveAnnounce()).toBe(afterRepeat);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("HTTP 503");

    batch(() => {
      setFeedback({ kind: "checking" });
      setChecking(true);
      setNativeError(null);
    });
    batch(() => {
      setNativeError("Download failed");
      setChecking(false);
    });
    setFeedback({ kind: "idle" });
    expect(liveAnnounce()).toBe(afterRepeat);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Download failed");
  });

  it("keeps transient status in flow when rendered standalone outside the sidebar", () => {
    mount({
      notice: null,
      shell: null,
      feedback: { kind: "checking" },
    });
    const statusWrap = host.querySelector<HTMLElement>("[data-sidebar-update-status]");
    expect(statusWrap?.dataset.sidebarUpdateStatus).toBe("checking");
    expect(statusWrap?.dataset.floating).toBeUndefined();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Checking for updates…");
  });

  it("keeps notice cards mounted during re-checks with inline button state or floating status", () => {
    const [feedback, setFeedback] = createSignal<ManualCheckFeedback>({ kind: "idle" });
    const [checking, setChecking] = createSignal(false);
    const [checkPending, setCheckPending] = createSignal(false);

    dispose = render(
      () => (
        <SidebarUpdateCard
          floating
          notice="release-available"
          shell={IOS_SHELL}
          latestVersion="0.28.4"
          hostLabel="studio"
          feedback={feedback()}
          checking={checking()}
          checkPending={checkPending()}
        />
      ),
      host,
    );

    setFeedback({ kind: "checking" });
    setChecking(true);
    setCheckPending(true);
    expect(host.textContent).toContain("ren server v0.28.4");
    expect(host.querySelector("[data-sidebar-update-status]")).toBeNull();
    const checkAgainBtn = button("Check again") as HTMLButtonElement;
    expect(checkAgainBtn.disabled).toBe(true);
    expect(checkAgainBtn.getAttribute("aria-busy")).toBe("true");

    dispose?.();
    setFeedback({ kind: "idle" });
    setChecking(false);
    setCheckPending(false);

    dispose = render(
      () => (
        <SidebarUpdateCard
          floating
          notice="release-available"
          shell={null}
          latestVersion="0.28.4"
          feedback={feedback()}
          checking={checking()}
          checkPending={checkPending()}
        />
      ),
      host,
    );

    setFeedback({ kind: "checking" });
    setChecking(true);
    expect(host.textContent).toContain("ren server v0.28.4");
    expect(host.querySelector("code")?.textContent).toBe("ren update");
    const floatingStatus = host.querySelector<HTMLElement>("[data-sidebar-update-status]");
    expect(floatingStatus?.dataset.sidebarUpdateStatus).toBe("checking");
    expect(floatingStatus?.dataset.floating).toBe("true");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Checking for updates…");
  });

  it("shows manual check error ahead of a cached notice and reveals the notice after dismissing the error", () => {
    const [feedback, setFeedback] = createSignal<ManualCheckFeedback>({
      kind: "error",
      title: "Couldn't reach npm",
      detail: null,
    });
    dispose = render(
      () => (
        <SidebarUpdateCard
          notice="release-available"
          shell={null}
          latestVersion="0.28.4"
          feedback={feedback()}
          onDismissError={() => setFeedback({ kind: "idle" })}
        />
      ),
      host,
    );
    expect(host.textContent).toContain("Couldn't reach npm");
    button("Dismiss update status")!.click();
    expect(host.textContent).toContain("ren server v0.28.4");
  });

  it("handles update-ready reload and dismiss, and native-update-ready restart and inline error", () => {
    const onReload = vi.fn();
    const onDismiss = vi.fn();
    mount({
      notice: "update-ready",
      shell: null,
      hostVersion: "0.28.4",
      onReload,
      onDismiss,
    });
    expect(host.textContent).toContain("Update ready");
    expect(host.textContent).toContain("ren server is on v0.28.4. Reload to finish.");
    button("Reload ren")!.click();
    expect(onReload).toHaveBeenCalledOnce();
    button("Dismiss update")!.click();
    expect(onDismiss).toHaveBeenCalledOnce();

    const onRelaunch = vi.fn();
    mount({
      notice: "native-update-ready",
      shell: MAC_SHELL,
      nativeStatus: { status: "ready", version: "0.29.0" },
      nativeVersion: "0.29.0",
      nativeError: "Couldn't restart ren.",
      onRelaunch,
      onDismiss,
    });
    expect(host.textContent).toContain("ren client ready");
    expect(host.textContent).toContain("ren client v0.29.0 downloaded. Threads keep running.");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't restart ren.");
    button("Restart app")!.click();
    expect(onRelaunch).toHaveBeenCalledOnce();
  });

  it("copies ren update on desktop release-available and runs Check again on iOS", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onDismiss = vi.fn();
    mount({
      notice: "release-available",
      shell: null,
      latestVersion: "0.28.4",
      onDismiss,
    });
    expect(host.textContent).toContain("ren server v0.28.4");
    expect(host.querySelector("code")?.textContent).toBe("ren update");
    button("Copy command")!.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("ren update");

    const onCheckAgain = vi.fn();
    mount({
      notice: "release-available",
      shell: IOS_SHELL,
      latestVersion: "0.28.4",
      hostLabel: "studio",
      onCheckAgain,
      onDismiss,
    });
    expect(host.textContent).toContain("ren server v0.28.4");
    expect(host.textContent).toContain("Run ren update on studio, then check again.");
    expect(host.querySelector("code")).toBeNull();
    button("Check again")!.click();
    expect(onCheckAgain).toHaveBeenCalledOnce();
  });

  it("renders all native-update-required and native-update-available variants", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const onRelaunch = vi.fn();
    const onInstallNative = vi.fn();

    mount({
      notice: "native-update-required",
      shell: IOS_SHELL,
      hostVersion: "0.29.0",
    });
    expect(host.textContent).toContain("Update in TestFlight");
    expect(host.textContent).toContain("ren server requires a newer iOS client (v0.29.0).");
    button("Open TestFlight")!.click();
    expect(open).toHaveBeenCalledWith(TESTFLIGHT_URL, "_blank", "noopener,noreferrer");

    mount({
      notice: "native-update-required",
      shell: MAC_SHELL,
      nativeStatus: { status: "ready", version: "0.29.0" },
      onRelaunch,
    });
    expect(host.textContent).toContain("Update ren client");
    button("Restart app")!.click();
    expect(onRelaunch).toHaveBeenCalledOnce();
    button("Open Releases ↗")!.click();
    expect(open).toHaveBeenCalledWith(RELEASES_URL, "_blank", "noopener,noreferrer");

    const [nativeStatus, setNativeStatus] = createSignal<NativeUpdateStatus>({ status: "idle" });
    const [nativeBusy, setNativeBusy] = createSignal(false);
    const [notice] = createSignal<AppUpdateNotice>("native-update-required");
    dispose?.();
    dispose = render(
      () => (
        <SidebarUpdateCard
          notice={notice()}
          shell={MAC_SHELL}
          nativeStatus={nativeStatus()}
          nativeBusy={nativeBusy()}
          nativeError="No newer app build is published yet."
          onInstallNative={onInstallNative}
        />
      ),
      host,
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "No newer app build is published yet.",
    );
    button("Install & restart")!.click();
    expect(onInstallNative).toHaveBeenCalledOnce();

    setNativeStatus({ status: "installing", version: "0.29.0" });
    setNativeBusy(true);
    expect(host.textContent).toContain("Downloading…");
    expect((button("Install & restart") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Open Releases ↗") as HTMLButtonElement).disabled).toBe(false);

    mount({
      notice: "native-update-required",
      shell: MAC_LEGACY_SHELL,
    });
    expect(button("Install & restart")).toBeUndefined();
    expect(button("Restart app")).toBeUndefined();
    button("Open Releases ↗")!.click();
    expect(open).toHaveBeenCalledTimes(3);

    mount({
      notice: "native-update-available",
      shell: IOS_SHELL,
      nativeAvailableVersion: "0.29.0",
    });
    expect(host.textContent).toContain("ren client v0.29.0");
    expect(host.textContent).toContain("Update in TestFlight to match ren server.");
    button("Open TestFlight")!.click();
    expect(open).toHaveBeenLastCalledWith(TESTFLIGHT_URL, "_blank", "noopener,noreferrer");

    mount({
      notice: "native-update-available",
      shell: MAC_LEGACY_SHELL,
      nativeAvailableVersion: "0.29.0",
    });
    expect(host.textContent).toContain("ren client v0.29.0");
    expect(host.textContent).toContain("Quit and reopen ren to update, or download v0.29.0.");
    button("Open Releases ↗")!.click();
    expect(open).toHaveBeenLastCalledWith(RELEASES_URL, "_blank", "noopener,noreferrer");
    open.mockRestore();
  });

  it("opens the public changelog from pre-update What's new secondary actions", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);

    mount({
      notice: "release-available",
      shell: null,
      latestVersion: "0.2.0",
    });
    button("What's new")!.click();
    expect(open).toHaveBeenLastCalledWith(
      `${CHANGELOG_URL}#v0.2.0`,
      "_blank",
      "noopener,noreferrer",
    );

    mount({
      notice: "update-ready",
      shell: null,
      hostVersion: null,
    });
    button("What's new")!.click();
    expect(open).toHaveBeenLastCalledWith(CHANGELOG_URL, "_blank", "noopener,noreferrer");

    mount({
      notice: "native-update-required",
      shell: MAC_SHELL,
      nativeStatus: { status: "ready", version: "0.29.0" },
    });
    expect(button("What's new")).toBeUndefined();
    expect(button("Open Releases ↗")).toBeDefined();
    open.mockRestore();
  });

  it("keeps the post-update What's new card mounted during transient checks and yields to active notices", () => {
    const notes: ReleaseMetadata = {
      version: "0.2.0",
      date: "2026-12-24",
      itemCount: 2,
      sourceDigest: "digest-020",
    };
    const [notice, setNotice] = createSignal<AppUpdateNotice | null>(null);
    const [feedback, setFeedback] = createSignal<ManualCheckFeedback>({ kind: "idle" });
    const onOpenWhatsNew = vi.fn();
    const onDismissWhatsNew = vi.fn();

    dispose?.();
    dispose = render(
      () => (
        <SidebarUpdateCard
          floating
          notice={notice()}
          shell={null}
          feedback={feedback()}
          whatsNew={notes}
          hostVersion="0.3.0"
          onOpenWhatsNew={onOpenWhatsNew}
          onDismissWhatsNew={onDismissWhatsNew}
        />
      ),
      host,
    );

    expect(host.textContent).toContain("Updated to v0.2.0");
    expect(host.textContent).toContain("2 changes");
    const viewButton = button("View")!;
    expect(viewButton).toBeDefined();
    viewButton.click();
    expect(onOpenWhatsNew).toHaveBeenCalledOnce();
    expect(onOpenWhatsNew).toHaveBeenCalledWith(viewButton);
    button("Dismiss what's new")!.click();
    expect(onDismissWhatsNew).toHaveBeenCalledOnce();

    setFeedback({ kind: "checking" });
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Checking for updates…");
    expect(host.querySelector<HTMLElement>("[data-sidebar-update-status]")?.dataset.floating).toBe(
      "true",
    );
    expect(host.textContent).toContain("Updated to v0.2.0");

    setFeedback({ kind: "up-to-date" });
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Up to date");
    expect(host.textContent).toContain("Updated to v0.2.0");

    setFeedback({ kind: "idle" });
    setNotice("update-ready");
    expect(host.textContent).toContain("Update ready");
    expect(host.textContent).not.toContain("Updated to v0.2.0");

    setNotice(null);
    expect(host.textContent).toContain("Updated to v0.2.0");

    mount({
      notice: null,
      shell: null,
      whatsNew: {
        version: "0.2.1",
        date: null,
        itemCount: 1,
        sourceDigest: "digest-021",
      },
    });
    expect(host.textContent).toContain("Updated to v0.2.1");
    expect(host.textContent).toContain("1 change");
    expect(host.textContent).not.toContain("1 changes");

    mount({
      notice: null,
      shell: null,
      whatsNew: {
        version: "0.2.2",
        date: null,
        itemCount: 0,
        sourceDigest: "digest-022",
      },
    });
    expect(host.textContent).toContain("Updated to v0.2.2");
    expect(host.textContent).toContain("Release notes");
  });
});
