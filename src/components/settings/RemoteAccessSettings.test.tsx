import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteAccessResult, RemoteAccessStatus } from "../../lib/platform/remoteAccess";
import {
  createRemoteAccessStore,
  type RemoteAccessStore,
} from "../../lib/platform/remoteAccessStore";
import { RemoteAccessView } from "./RemoteAccessSettings";
import { mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const URL = "https://mac.tail0a1b2c.ts.net:5173";
const ENABLE = "tailscale serve --bg --https=5173 http://127.0.0.1:5173";
const base: RemoteAccessStatus = {
  state: "ready",
  signedOut: false,
  dnsName: "mac.tail0a1b2c.ts.net",
  url: null,
  servePort: 5173,
  conflict: null,
  exposure: "none",
  port: 5173,
  command: ENABLE,
  canManage: true,
  serverMode: "service",
  serviceInstalled: true,
  serviceCommand: null,
};
const active: Partial<RemoteAccessStatus> = {
  state: "active",
  url: URL,
  command: "tailscale serve --https=5173 off",
  exposure: "tailnet",
};

let view: MountedSettings | null = null;
afterEach(() => {
  view?.close();
  view = null;
});

const open = async (
  patch: Partial<RemoteAccessStatus>,
  answer: (action: string) => Partial<RemoteAccessResult> = () => ({}),
) => {
  const actions: string[] = [];
  const store = createRoot<RemoteAccessStore>(() =>
    createRemoteAccessStore({
      onWake: () => () => {},
      fetch: (async (_url: string, init: RequestInit) => {
        if (init.method !== "POST") return new Response(JSON.stringify({ ...base, ...patch }));
        const { action } = JSON.parse(init.body as string) as { action: string };
        actions.push(action);
        return new Response(
          JSON.stringify({
            status: { ...base, ...patch },
            error: null,
            adminUrl: null,
            ...answer(action),
          }),
        );
      }) as typeof fetch,
    }),
  );
  await store.load();
  view = mountSettings(() => <RemoteAccessView store={store} />);
  return { el: view.container, actions, store };
};
const button = (el: HTMLElement, label: string) =>
  [...el.querySelectorAll("button")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  );
const labels = (el: HTMLElement) =>
  [...el.querySelectorAll("button")].map((b) => b.textContent || b.getAttribute("aria-label"));

describe("RemoteAccessSettings", () => {
  it("turns on with one click, then off, keeping focus on the same button", async () => {
    const { el, actions, store } = await open({}, (action) => ({
      status: { ...base, ...(action === "enable" ? active : {}) },
    }));
    expect(el.textContent).toContain(ENABLE);
    expect(el.querySelector('[role="img"]')).toBeNull();
    const toggle = button(el, "Turn on")!;
    toggle.click();
    await vi.waitFor(() => expect(store.status()?.state).toBe("active"));
    expect(button(el, "Turn off")).toBe(toggle);
    expect(el.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(`QR code for ${URL}`);
    expect(button(el, `Copy ${URL}`)).toBeDefined();
    const disclosure = button(el, "Command to turn it off")!;
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(el.textContent).not.toContain("tailscale serve --https=5173 off");
    disclosure.click();
    flush();
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.getElementById(disclosure.getAttribute("aria-controls")!)?.textContent,
    ).toContain("tailscale serve --https=5173 off");
    toggle.click();
    await vi.waitFor(() => expect(store.status()?.state).toBe("ready"));
    expect(actions).toEqual(["enable", "disable"]);
  });

  it.each([
    ["missing", { state: "missing", command: null }],
    ["stopped", { state: "stopped", command: null }],
    [
      "conflict",
      { state: "conflict", conflict: "http://127.0.0.1:9000", command: "tailscale serve status" },
    ],
  ] as const)("offers another check but no switch while %s", async (_name, patch) => {
    const { el } = await open(patch);
    expect(button(el, "Check again")).toBeDefined();
    expect(button(el, "Turn on") ?? button(el, "Turn off")).toBeUndefined();
  });

  it("puts focus back after another check", async () => {
    const { el } = await open({ state: "stopped", command: null });
    const again = button(el, "Check again")!;
    again.focus();
    again.click();
    flush();
    expect(again.disabled).toBe(true);
    again.blur();
    await vi.waitFor(() => expect(document.activeElement).toBe(again));
  });

  it("warns when Funnel makes ren public", async () => {
    const on = await open({ ...active, exposure: "public" });
    expect(on.el.textContent).toContain("anyone on the internet");
    expect(on.el.textContent).not.toContain("Only devices on your Tailscale network");
    expect(on.el.textContent).toContain("tailscale serve --https=5173 off");
    expect(button(on.el, "Turn off")).toBeDefined();
    expect(on.el.querySelector('[role="img"]')).toBeNull();
    view!.close();
    const elsewhere = await open({
      state: "conflict",
      conflict: "http://127.0.0.1:5173",
      servePort: 443,
      exposure: "public",
      command: "tailscale serve status",
    });
    expect(elsewhere.el.textContent).toContain("may be public");
    expect(elsewhere.el.textContent).toContain("tailscale serve status");
  });

  it("points the admin link at the page Tailscale names", async () => {
    const adminUrl = "https://login.tailscale.com/f/serve?node=n1";
    const { el } = await open({ state: "no_https" }, () => ({ error: "Turn on HTTPS.", adminUrl }));
    expect(el.querySelector("a")!.href).toBe("https://login.tailscale.com/admin/dns");
    button(el, "Turn on")!.click();
    await vi.waitFor(() => expect(el.querySelector("a")!.href).toBe(adminUrl));
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("Turn on HTTPS.");
  });

  it("offers the background service only while ren runs in a terminal without one", async () => {
    const terminal = {
      serverMode: "terminal",
      serviceInstalled: false,
      serviceCommand: "ren service install",
    } as const;
    const { el, actions } = await open(terminal, () => ({
      status: { ...base, serverMode: "terminal" },
    }));
    expect(el.textContent).toContain("ren service install");
    expect(button(el, "Copy ren service install")).toBeDefined();
    const install = button(el, "Install")!;
    install.focus();
    install.click();
    install.blur();
    await vi.waitFor(() => expect(button(el, "Install")).toBeUndefined());
    expect(actions).toEqual(["install-service"]);
    expect(el.textContent).toContain("takes over");
    const service = el.querySelector('[data-access-row="service"]')!;
    expect(document.activeElement).toBe(service);
    expect(service.getAttribute("role")).toBe("group");
    expect(service.getAttribute("aria-label")).toBeTruthy();
    view!.close();
    const failed = await open(terminal, () => ({ error: "LaunchAgent failed." }));
    const retryInstall = button(failed.el, "Install")!;
    retryInstall.focus();
    retryInstall.click();
    retryInstall.blur();
    await vi.waitFor(() => expect(document.activeElement).toBe(retryInstall));
    view!.close();
    expect((await open({})).el.textContent).not.toContain("Background service");
  });

  it("shows another device the address and nothing that changes the host", async () => {
    const { el } = await open({
      ...active,
      canManage: false,
      serverMode: "terminal",
      serviceInstalled: false,
      serviceCommand: "ren service install",
    });
    expect(el.textContent).toContain(URL);
    expect(el.textContent).not.toContain("tailscale serve");
    expect(labels(el)).toEqual(["Copy address"]);
  });
});
