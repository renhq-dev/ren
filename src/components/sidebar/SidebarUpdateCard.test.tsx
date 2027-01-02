import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import {
  RELEASES_URL,
  TESTFLIGHT_URL,
  type AppUpdateNotice,
  type ManualCheckFeedback,
} from "../../lib/platform/appUpdateState";
import type { HostUpdateView } from "../../lib/platform/hostUpdates";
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
  commands: [
    "native_update_status",
    "check_native_update",
    "install_native_update",
    "relaunch_app",
  ],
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

const waitingUpdate = (activeAgents: number, act: HostUpdateView["act"]): HostUpdateView => ({
  phase: "waiting",
  version: "0.7.0",
  failed: false,
  error: null,
  sending: false,
  work: {
    activeAgents,
    activeWorkflows: 1,
    activeSchedules: 0,
    activeSwarms: 0,
    incompatibleTerminals: 0,
    blocking: true,
  },
  act,
  refresh: vi.fn(),
  reload: vi.fn(),
});

describe("SidebarUpdateCard", () => {
  it("arms interruption, disarms on Escape or a work change, and keeps cancellation direct", () => {
    const act = vi.fn(async () => {});
    const [agents, setAgents] = createSignal(2);
    dispose = render(
      () => (
        <SidebarUpdateCard
          shell={null}
          notice="release-available"
          hostUpdate={waitingUpdate(agents(), act)}
        />
      ),
      host,
    );
    const interrupt = () => host.querySelector<HTMLButtonElement>("[data-arm]")!;
    interrupt().focus();
    interrupt().click();
    flushSync();
    expect(interrupt().dataset.armed).toBe("true");
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(interrupt().dataset.armed).toBeUndefined();
    interrupt().click();
    flushSync();
    setAgents(3);
    flushSync();
    expect(interrupt().dataset.armed).toBeUndefined();
    expect(act).not.toHaveBeenCalled();
    interrupt().click();
    flushSync();
    interrupt().click();
    flushSync();
    expect(act).toHaveBeenCalledExactlyOnceWith("apply-now");
    button("Cancel")!.click();
    expect(act).toHaveBeenLastCalledWith("cancel");
  });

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
    flushSync();
    const checkingOverlay = host.querySelector<HTMLElement>("[data-sidebar-update-status]");
    expect(checkingOverlay?.dataset.sidebarUpdateStatus).toBe("checking");
    expect(checkingOverlay?.dataset.floating).toBe("true");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Checking for updates…");
    expect(button("Dismiss update")).toBeUndefined();
    expect(button("Dismiss update status")).toBeUndefined();

    setFeedback({ kind: "up-to-date" });
    flushSync();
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
    flushSync();
    expect(host.querySelector("[data-sidebar-update-status]")).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't check for updates",
    );
    expect(host.textContent).toContain("HTTP 502");
    const retryBtn = button("Retry") as HTMLButtonElement;
    retryBtn.click();
    expect(onRetryCheck).toHaveBeenCalledOnce();

    setFeedback({ kind: "checking" });
    flushSync();
    setChecking(true);
    flushSync();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't check for updates",
    );
    expect(host.querySelector("[data-sidebar-update-status]")).toBeNull();
    expect((button("Retry") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Retry") as HTMLButtonElement).getAttribute("aria-busy")).toBeNull();

    setCheckPending(true);
    flushSync();
    expect((button("Retry") as HTMLButtonElement).getAttribute("aria-busy")).toBe("true");

    setCheckPending(false);
    flushSync();
    setChecking(false);
    flushSync();
    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    flushSync();
    const liveAnnounce = () =>
      document.querySelector<HTMLElement>("[data-live-announce]")?.textContent ?? "";
    expect(liveAnnounce().trim()).toBe("Couldn't check for updates. HTTP 502");
    const firstAnnouncement = liveAnnounce();

    setFeedback({ kind: "checking" });
    flushSync();
    setChecking(true);
    flushSync();
    setChecking(false);
    flushSync();
    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    flushSync();
    expect(liveAnnounce()).not.toBe(firstAnnouncement);
    expect(liveAnnounce().trim()).toBe("Couldn't check for updates. HTTP 502");

    setFeedback({ kind: "up-to-date" });
    flushSync();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Up to date");

    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 503",
    });
    flushSync();
    button("Dismiss update status")!.click();
    flushSync();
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
    flushSync();
    setChecking(true);
    flushSync();
    setNativeError(null);
    flushSync();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Signature verification failed");

    setNativeError("Signature verification failed");
    setChecking(false);

    flushSync();
    setFeedback({ kind: "idle" });
    flushSync();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Signature verification failed");
    expect(document.querySelector("[data-live-announce]")?.textContent?.trim()).toBe(
      "Signature verification failed",
    );

    setFeedback({ kind: "checking" });
    flushSync();
    setChecking(true);
    flushSync();
    setNativeError(null);
    flushSync();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Signature verification failed");

    setChecking(false);
    flushSync();
    setFeedback({ kind: "idle" });
    flushSync();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    setNativeError("Couldn't restart ren.");
    flushSync();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't restart ren.");

    setNotice("native-update-ready");
    setChecking(true);
    setNativeError(null);

    flushSync();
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

    setFeedback({ kind: "checking" });
    setChecking(true);
    setNativeError(null);

    flushSync();

    setNativeError("Download failed");
    setChecking(false);

    flushSync();
    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    flushSync();
    expect(liveAnnounce().trim()).toBe("Couldn't check for updates. HTTP 502");

    const afterRepeat = liveAnnounce();

    setFeedback({ kind: "checking" });
    setChecking(true);
    setNativeError(null);

    flushSync();

    setNativeError("Download failed");
    setChecking(false);

    flushSync();
    setFeedback({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 503",
    });
    flushSync();
    expect(liveAnnounce()).toBe(afterRepeat);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("HTTP 503");

    setFeedback({ kind: "checking" });
    setChecking(true);
    setNativeError(null);

    flushSync();

    setNativeError("Download failed");
    setChecking(false);

    flushSync();
    setFeedback({ kind: "idle" });
    flushSync();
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
          notice="update-ready"
          shell={IOS_SHELL}
          hostVersion="0.28.4"
          feedback={feedback()}
          checking={checking()}
          checkPending={checkPending()}
        />
      ),
      host,
    );

    setFeedback({ kind: "checking" });
    flushSync();
    setChecking(true);
    flushSync();
    setCheckPending(true);
    flushSync();
    expect(host.querySelector("[data-sidebar-update-status]")).toBeNull();
    const reloadBtn = button("Reload ren") as HTMLButtonElement;
    expect(reloadBtn.disabled).toBe(true);
    expect(reloadBtn.getAttribute("aria-busy")).toBe("true");

    dispose?.();
    setFeedback({ kind: "idle" });
    flushSync();
    setChecking(false);
    flushSync();
    setCheckPending(false);
    flushSync();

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
    flushSync();
    setChecking(true);
    flushSync();
    expect(host.textContent).toContain("Host update – v0.28.4");
    expect(host.querySelector("code")?.textContent).toBe("ren update");
    const floatingStatus = host.querySelector<HTMLElement>("[data-sidebar-update-status]");
    expect(floatingStatus?.dataset.sidebarUpdateStatus).toBe("checking");
    expect(floatingStatus?.dataset.floating).toBe("true");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Checking for updates…");
  });

  it("shows a manual check error and Retry over a local update until dismissal", () => {
    const [feedback, setFeedback] = createSignal<ManualCheckFeedback>({ kind: "idle" });
    const act = vi.fn(async () => {});
    const retry = vi.fn();
    dispose = render(
      () => (
        <SidebarUpdateCard
          notice="release-available"
          shell={null}
          hostUpdate={waitingUpdate(2, act)}
          feedback={feedback()}
          onRetryCheck={retry}
          onDismissError={() => setFeedback({ kind: "idle" })}
        />
      ),
      host,
    );
    expect(button("Cancel")).toBeDefined();
    setFeedback({ kind: "error", title: "Couldn't reach npm", detail: null });
    flushSync();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't reach npm");
    expect(button("Cancel")).toBeUndefined();
    button("Retry")!.click();
    expect(retry).toHaveBeenCalledOnce();
    button("Dismiss update status")!.click();
    flushSync();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button("Cancel")).toBeDefined();
    expect(act).not.toHaveBeenCalled();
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
    flushSync();
    expect(host.textContent).toContain("Host update – v0.28.4");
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
    expect(host.textContent).toContain("Reload to use ren v0.28.4.");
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
    expect(host.textContent).toContain("Mac app ready");
    expect(host.textContent).toContain("Restart to use v0.29.0. Threads keep running.");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't restart ren.");
    button("Restart app")!.click();
    expect(onRelaunch).toHaveBeenCalledOnce();
  });

  it("only installs an available Mac update on request and keeps retry available after failure", () => {
    const onInstallNative = vi.fn();
    const onRelaunch = vi.fn();
    mount({
      notice: "native-update-available",
      shell: MAC_SHELL,
      nativeStatus: { status: "available", version: "0.7.0" },
      nativeAvailableVersion: "0.7.0",
      nativeError: "Download interrupted",
      onInstallNative,
      onRelaunch,
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Download interrupted");
    expect(onInstallNative).not.toHaveBeenCalled();
    button("Install and restart")!.click();
    expect(onInstallNative).toHaveBeenCalledOnce();
    expect(onRelaunch).not.toHaveBeenCalled();
  });

  it("copies ren update on desktop release-available", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onDismiss = vi.fn();
    mount({
      notice: "release-available",
      shell: null,
      latestVersion: "0.28.4",
      onDismiss,
    });
    expect(host.textContent).toContain("Host update – v0.28.4");
    expect(host.querySelector("code")?.textContent).toBe("ren update");
    button("Copy command")!.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("ren update");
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
    button("Open in Safari")!.click();
    expect(open).toHaveBeenCalledWith(
      window.location.origin + "/",
      "_blank",
      "noopener,noreferrer",
    );
    button("TestFlight")!.click();
    expect(open).toHaveBeenCalledWith(TESTFLIGHT_URL, "_blank", "noopener,noreferrer");

    mount({
      notice: "native-update-required",
      shell: MAC_SHELL,
      nativeStatus: { status: "ready", version: "0.29.0" },
      onRelaunch,
    });
    expect(host.textContent).toContain("Update the Mac app");
    button("Restart app")!.click();
    expect(onRelaunch).toHaveBeenCalledOnce();
    button("Open Releases")!.click();
    expect(open).toHaveBeenCalledWith(RELEASES_URL, "_blank", "noopener,noreferrer");

    const [nativeStatus, setNativeStatus] = createSignal<NativeUpdateStatus>({ status: "idle" });
    const [nativeBusy, setNativeBusy] = createSignal(false);
    const notice = (): AppUpdateNotice => "native-update-required";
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
    button("Install and restart")!.click();
    expect(onInstallNative).toHaveBeenCalledOnce();

    setNativeStatus({ status: "installing", version: "0.29.0" });
    flushSync();
    setNativeBusy(true);
    flushSync();
    expect(host.textContent).toContain("Downloading…");
    expect((button("Install and restart") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Open Releases") as HTMLButtonElement).disabled).toBe(false);

    mount({
      notice: "native-update-required",
      shell: MAC_LEGACY_SHELL,
    });
    expect(button("Install and restart")).toBeUndefined();
    expect(button("Restart app")).toBeUndefined();
    button("Open Releases")!.click();
    expect(open).toHaveBeenCalledTimes(4);

    mount({
      notice: "native-update-available",
      shell: MAC_LEGACY_SHELL,
      nativeAvailableVersion: "0.29.0",
    });
    expect(host.textContent).toContain("Mac app v0.29.0");
    expect(host.textContent).toContain("Threads keep running while the app restarts.");
    button("Open Releases")!.click();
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
    expect(button("Open Releases")).toBeDefined();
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
    flushSync();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Checking for updates…");
    expect(host.querySelector<HTMLElement>("[data-sidebar-update-status]")?.dataset.floating).toBe(
      "true",
    );
    expect(host.textContent).toContain("Updated to v0.2.0");

    setFeedback({ kind: "up-to-date" });
    flushSync();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Up to date");
    expect(host.textContent).toContain("Updated to v0.2.0");

    setFeedback({ kind: "idle" });
    flushSync();
    setNotice("update-ready");
    flushSync();
    expect(host.textContent).toContain("Update ready");
    expect(host.textContent).not.toContain("Updated to v0.2.0");

    setNotice(null);
    flushSync();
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
    expect(host.textContent).toContain("What's new");
  });

  it("names the primary host on HostUpdateCard only in multi-host mode", () => {
    const [multiHost, setMultiHost] = createSignal(false);
    const update: HostUpdateView = {
      phase: "idle",
      version: "0.8.0",
      failed: false,
      error: null,
      sending: false,
      work: null,
      act: vi.fn(async () => {}),
      refresh: vi.fn(),
      reload: vi.fn(),
    };
    dispose = render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: multiHost,
            hostLabel: () => "Mac Mini",
          }}
        >
          <SidebarUpdateCard shell={null} notice="release-available" hostUpdate={update} />
        </HostRuntimeContext>
      ),
      host,
    );

    expect(host.textContent).toContain("Host update – v0.8.0");

    setMultiHost(true);
    flushSync();
    expect(host.textContent).toContain("Mac Mini update – v0.8.0");
  });
});
