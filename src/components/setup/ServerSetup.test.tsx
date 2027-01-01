import { flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n/runtime";
import { SERVER_URL_KEY } from "../../lib/platform/platform";
import { RELEASES_URL, TESTFLIGHT_URL } from "../../lib/platform/appUpdateState";
import {
  decodeSetupError,
  isTransientSetupError,
  SetupCommandError,
} from "../../lib/platform/shellBridge";
import type * as ShellBridge from "../../lib/platform/shellBridge";

const onBlocked = vi.hoisted(() =>
  vi.fn<typeof ShellBridge.onNavigationBlocked>(async () => () => {}),
);
const probe = vi.hoisted(() => vi.fn<(url: string) => Promise<void>>());
const manage = vi.hoisted(() => vi.fn<typeof ShellBridge.manageLocalHost>());
const attachLocal = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock("../../lib/platform/shellBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof ShellBridge>();
  return {
    ...actual,
    attachLocalServer: attachLocal,
    manageLocalHost: manage,
    onNavigationBlocked: onBlocked,
    probeServer: probe,
  };
});

const { default: ServerSetup } = await import("./ServerSetup");

let dispose: (() => void) | null = null;
afterEach(async () => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  onBlocked.mockClear();
  probe.mockReset();
  attachLocal.mockReset();
  manage.mockReset();
  await setLocale("en", "en");
});

const mount = () => {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <ServerSetup screen="setup" />, root);
  const input = root.querySelector("input")!;
  const submit = (address: string) => {
    input.value = address;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    root
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
  };
  return {
    root,
    input,
    submit,
    help: () =>
      [...root.querySelectorAll('[aria-hidden="false"] li')].some((item) =>
        item.textContent.includes("the host is awake"),
      ),
  };
};

describe("ServerSetup", () => {
  it("offers checks and focuses the address input once the host doesn't answer", async () => {
    probe.mockRejectedValue(new Error("Couldn't reach mac.tail0a1b2c.ts.net."));
    const { root, input, submit, help } = mount();
    const connectButton = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(help()).toBe(false);
    connectButton.focus();
    submit("https://mac.tail0a1b2c.ts.net:5173");
    flushSync();
    await vi.waitFor(() => expect(help()).toBe(true));
    expect(root.querySelector("#server-setup-error")!.textContent).toContain("Couldn't reach");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("server-setup-error");
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("https://mac.tail0a1b2c.ts.net:5173");
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flushSync();
    expect(root.querySelector('[role="alert"]')!.textContent).toBe("");
    expect(help()).toBe(true);
  });

  it("returns to the address field and forgets the saved origin when navigation is blocked", async () => {
    const replace = vi.fn();
    const saved = "https://mac.example";
    vi.stubGlobal("location", { replace, search: "" });
    try {
      probe.mockResolvedValue(undefined);
      const { input, submit, help } = mount();
      submit(saved);
      await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(saved));
      expect(localStorage.getItem(SERVER_URL_KEY)).toBe(saved);
      onBlocked.mock.calls[0]![0]("https://other.example");
      flushSync();
      expect(localStorage.getItem(SERVER_URL_KEY)).toBeNull();
      expect(help()).toBe(true);
      expect(input.value).toBe(saved);
      expect(document.activeElement).toBe(input);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("doesn't blame the network for an address it can't read and focuses the input", () => {
    const { root, input, submit, help } = mount();
    const connectButton = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    connectButton.focus();
    submit("");
    flushSync();
    expect(root.querySelector('[role="alert"]')!.textContent).not.toBe("");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect([help(), probe.mock.calls.length]).toEqual([false, 0]);
  });

  it("keeps a calm heading and moves raw probe failures into the diagnostic block on Mac local startup", async () => {
    document.body.innerHTML = `
      <div id="ren-boot-splash" role="status" aria-busy="true">
        <div class="ren-boot-anchor"><span class="ren-boot-mark">ren</span></div>
      </div>
      <div id="root"></div>`;
    attachLocal.mockRejectedValue(new Error("probe failed: connect ECONNREFUSED 127.0.0.1:5173"));
    dispose = render(() => <ServerSetup screen="local" />, document.getElementById("root")!);
    const splash = document.getElementById("ren-boot-splash")!;
    await vi.waitFor(() => expect(splash.dataset.phase).toBe("error"));
    expect(splash.querySelector("h1")?.textContent).toBe("Couldn't reach ren");
    expect(splash.textContent).toContain("Make sure ren is running on this Mac, then retry.");
    expect(splash.textContent).toContain("probe failed: connect ECONNREFUSED 127.0.0.1:5173");
  });

  it("shows Mac setup instructions only on request and pairs by HTTPS without starting a local host", async () => {
    attachLocal.mockRejectedValue(
      decodeSetupError({
        code: "local_server_not_installed",
        params: { installCommand: "install ren", serviceCommand: "start ren" },
      }),
    );
    const replace = vi.fn();
    vi.stubGlobal("location", { replace });
    try {
      localStorage.setItem(SERVER_URL_KEY, "https://other.example");
      dispose = render(() => <ServerSetup screen="local" />, document.body);
      const button = (label: string) =>
        [...document.querySelectorAll("button")].find((el) => el.textContent.includes(label))!;
      await vi.waitFor(() => expect(button("Use this Mac")).toBeDefined());
      expect(document.querySelector("code")).toBeNull();
      button("Use this Mac").click();
      flushSync();
      expect([...document.querySelectorAll("code")].map((el) => el.textContent)).toEqual([
        "install ren",
        "start ren",
      ]);
      button("Back").click();
      flushSync();
      button("Connect to another computer").click();
      flushSync();
      const input = document.querySelector("input")!;
      expect(document.activeElement).toBe(input);
      const submit = (address: string) => {
        input.value = address;
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
        flushSync();
        document
          .querySelector("form")!
          .dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      };
      submit("http://studio.local");
      expect(probe).not.toHaveBeenCalled();
      submit("https://studio.local:5181/");
      await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("https://studio.local:5181"));
      expect(probe.mock.calls).toEqual([["https://studio.local:5181"]]);
      expect(localStorage.getItem(SERVER_URL_KEY)).toBe("https://other.example");
      expect(attachLocal.mock.calls).toEqual([[false]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("requires a click before installing, retries after approval and attaches the new host", async () => {
    const replace = vi.fn();
    vi.stubGlobal("location", { replace, search: "" });
    try {
      attachLocal
        .mockRejectedValueOnce(decodeSetupError({ code: "host_available" }))
        .mockResolvedValueOnce("http://127.0.0.1:5199");
      const pending = Promise.withResolvers<void>();
      manage
        .mockImplementationOnce((_, progress) => {
          progress("downloading");
          return pending.promise;
        })
        .mockResolvedValue(undefined);
      dispose = render(() => <ServerSetup screen="local" />, document.body);
      const button = (label: string) =>
        [...document.querySelectorAll("main button")].find((el) =>
          el.textContent.includes(label),
        ) as HTMLButtonElement;
      await vi.waitFor(() => expect(button("Use this Mac")).toBeDefined());
      expect(manage).not.toHaveBeenCalled();
      button("Use this Mac").click();
      flushSync();
      expect(manage.mock.calls[0]?.[0]).toBe("install");
      expect(document.querySelector("[data-spinner]")).not.toBeNull();
      pending.reject(decodeSetupError({ code: "host_approval" }));
      await vi.waitFor(() => expect(button("Open System Settings")).toBeDefined());
      button("Open System Settings").click();
      await vi.waitFor(() => expect(manage.mock.calls[1]?.[0]).toBe("settings"));
      expect(attachLocal).toHaveBeenCalledOnce();
      await Promise.resolve();
      flushSync();
      button("Retry").click();
      await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("http://127.0.0.1:5199"));
      expect(manage.mock.calls.map(([action]) => action)).toEqual([
        "install",
        "settings",
        "install",
      ]);
      expect(attachLocal.mock.calls).toEqual([[false], [true]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["npm", "migrate", "Switch to managed host"],
    ["managed", "tools", "Install command-line tools"],
  ])(
    "does not mutate the %s host when opening its settings confirmation",
    async (kind, action, label) => {
      vi.stubGlobal("location", { search: "?host=" + kind });
      try {
        manage.mockRejectedValue(new Error("offline"));
        dispose = render(() => <ServerSetup screen="local" />, document.body);
        flushSync();
        const button = [...document.querySelectorAll<HTMLButtonElement>("main button")].find((el) =>
          el.textContent.includes(label),
        );
        expect(manage).not.toHaveBeenCalled();
        expect(attachLocal).not.toHaveBeenCalled();
        button?.click();
        await vi.waitFor(() =>
          expect(document.querySelector('[role="alert"]')?.textContent).toContain("offline"),
        );
        expect(manage.mock.calls.map(([value]) => value)).toEqual([action]);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("retries the saved Mac primary and returns to the local service only on request", async () => {
    document.body.innerHTML = '<div id="ren-boot-splash"><div class="ren-boot-anchor"></div></div>';
    const unavailable = decodeSetupError({
      code: "unreachable",
      params: { host: "mac.example", primaryHost: "mac.example" },
    });
    attachLocal
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce("http://127.0.0.1:5173");
    const replace = vi.fn();
    vi.stubGlobal("location", { replace });
    try {
      dispose = render(() => <ServerSetup screen="local" />, document.body);
      const buttons = () => document.querySelectorAll<HTMLButtonElement>("main button");
      await vi.waitFor(() => expect(buttons()).toHaveLength(3));
      buttons()[1]!.click();
      flushSync();
      expect(document.activeElement).toBe(document.querySelector("input"));
      document.querySelector<HTMLButtonElement>("form button")!.click();
      flushSync();
      expect(attachLocal).toHaveBeenCalledOnce();
      buttons()[0]!.click();
      flushSync();
      await vi.waitFor(() => expect(buttons()[2]?.disabled).toBe(false));
      buttons()[2]!.click();
      await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("http://127.0.0.1:5173"));
      expect(attachLocal.mock.calls).toEqual([[false], [false], [true]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not navigate when the local server attaches after setup is disposed", async () => {
    const local = Promise.withResolvers<string>();
    attachLocal.mockReturnValueOnce(local.promise);
    const replace = vi.fn();
    vi.stubGlobal("location", { replace });
    try {
      const stop = render(() => <ServerSetup screen="local" />, document.createElement("div"));
      expect(attachLocal).toHaveBeenCalledOnce();
      stop();
      local.resolve("http://localhost:5173");
      await local.promise;
      expect(replace).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["null", "https:/mac.local", "https://mac\n.local"])(
    "shows pairing without probing a damaged saved origin %j",
    (saved) => {
      localStorage.setItem(SERVER_URL_KEY, saved);
      flushSync();
      const { input } = mount();
      expect(probe).not.toHaveBeenCalled();
      expect(input.value).toBe("");
    },
  );

  it("retries once behind the splash screen when a saved host transiently fails on cold launch", async () => {
    vi.useFakeTimers();
    const saved = "https://mac.tail0a1b2c.ts.net:5173";
    localStorage.setItem(SERVER_URL_KEY, saved);
    flushSync();
    const replace = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: Object.create(originalLocation, {
        search: { value: "" },
        replace: { value: replace },
      }),
    });
    try {
      probe
        .mockRejectedValueOnce(new Error("Couldn't reach mac.tail0a1b2c.ts.net."))
        .mockResolvedValueOnce(undefined);
      const root = document.createElement("div");
      document.body.append(root);
      dispose = render(() => <ServerSetup screen="setup" />, root);

      await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
      expect(root.querySelector("form")).toBeNull();
      expect(replace).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1_500);
      await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
      expect(replace).toHaveBeenCalledWith(saved);
      expect(root.querySelector("form")).toBeNull();
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it("falls back to the pairing form after the cold-launch transient retry also fails", async () => {
    vi.useFakeTimers();
    const saved = "https://mac.tail0a1b2c.ts.net:5173";
    localStorage.setItem(SERVER_URL_KEY, saved);
    probe
      .mockRejectedValueOnce(new Error("Couldn't reach mac.tail0a1b2c.ts.net."))
      .mockRejectedValueOnce(new Error("Couldn't reach mac.tail0a1b2c.ts.net."));
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <ServerSetup screen="setup" />, root);

    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    expect(root.querySelector("form")).toBeNull();

    await vi.advanceTimersByTimeAsync(1_500);
    await vi.waitFor(() => expect(root.querySelector("form")).not.toBeNull());
    expect(probe).toHaveBeenCalledTimes(2);
    expect(root.querySelector("#server-setup-error")!.textContent).toContain("Couldn't reach");
    expect(root.querySelector<HTMLInputElement>("input")!.value).toBe(saved);
  });

  it("opens only the probed origin when a saved host requires a newer app", async () => {
    vi.useFakeTimers();
    const saved = "https://studio.local:5181";
    localStorage.setItem(SERVER_URL_KEY, saved);
    flushSync();
    const error = decodeSetupError({
      code: "native_update_required",
      params: { url: "javascript:alert(1)" },
    });
    expect(isTransientSetupError(error)).toBe(false);
    probe.mockRejectedValue(error);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { root } = mount();
    await vi.advanceTimersByTimeAsync(2000);
    expect(probe).toHaveBeenCalledExactlyOnceWith(saved);
    const action = (name: string) =>
      [...root.querySelectorAll("button")].find((el) => el.textContent === name)!;
    expect(document.activeElement).toBe(action("Open in Safari"));
    action("Open in Safari").click();
    flushSync();
    expect(open).toHaveBeenLastCalledWith(saved + "/", "_blank", "noopener,noreferrer");
    action("TestFlight").click();
    flushSync();
    expect(open).toHaveBeenLastCalledWith(TESTFLIGHT_URL, "_blank", "noopener,noreferrer");
    action("Change host").click();
    flushSync();
    expect(document.activeElement).toBe(root.querySelector("input"));
    expect(localStorage.getItem(SERVER_URL_KEY)).toBe(saved);
  });

  it("keeps Releases and local recovery available for a newer saved Mac host", async () => {
    document.body.innerHTML = '<div id="ren-boot-splash"><div class="ren-boot-anchor"></div></div>';
    attachLocal
      .mockRejectedValueOnce(
        decodeSetupError({
          code: "native_update_required",
          params: { primaryHost: "mac.example" },
        }),
      )
      .mockRejectedValueOnce(new Error("Unavailable"));
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    dispose = render(() => <ServerSetup screen="local" />, document.body);
    const buttons = () => document.querySelectorAll<HTMLButtonElement>("main button");
    await vi.waitFor(() => expect(buttons()).toHaveLength(3));
    buttons()[0]!.click();
    expect(open).toHaveBeenCalledWith(RELEASES_URL, "_blank", "noopener,noreferrer");
    buttons()[2]!.click();
    expect(attachLocal).toHaveBeenLastCalledWith(true);
  });

  it("offers Releases instead of a connection retry on an incompatible Mac", async () => {
    attachLocal.mockRejectedValue(decodeSetupError({ code: "native_update_required" }));
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    dispose = render(() => <ServerSetup screen="local" />, document.body);
    await vi.waitFor(() => expect(document.activeElement?.tagName).toBe("BUTTON"));
    document.querySelector<HTMLButtonElement>("main button:focus")!.click();
    flushSync();
    expect(open).toHaveBeenCalledWith(RELEASES_URL, "_blank", "noopener,noreferrer");
    expect(attachLocal).toHaveBeenCalledOnce();
  });

  it("skips the cold-launch retry for non-transient server errors", async () => {
    vi.useFakeTimers();
    const saved = "https://mac.tail0a1b2c.ts.net:5173";
    localStorage.setItem(SERVER_URL_KEY, saved);
    probe.mockRejectedValueOnce(new Error("mac.tail0a1b2c.ts.net isn't running ren."));
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <ServerSetup screen="setup" />, root);

    await vi.waitFor(() => expect(root.querySelector("form")).not.toBeNull());
    expect(probe).toHaveBeenCalledTimes(1);
    expect(root.querySelector("#server-setup-error")!.textContent).toContain("isn't running ren");
  });

  it("cancels a pending cold-launch retry if unmounted during backoff", async () => {
    vi.useFakeTimers();
    const saved = "https://mac.tail0a1b2c.ts.net:5173";
    localStorage.setItem(SERVER_URL_KEY, saved);
    probe.mockRejectedValue(new Error("Couldn't reach mac.tail0a1b2c.ts.net."));
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <ServerSetup screen="setup" />, root);

    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    dispose();
    dispose = null;

    await vi.advanceTimersByTimeAsync(2_000);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("retries structured transient errors even when the localized message is non-English", async () => {
    vi.useFakeTimers();
    await setLocale("en-XA", "en");
    const saved = "https://mac.tail0a1b2c.ts.net:5173";
    localStorage.setItem(SERVER_URL_KEY, saved);
    flushSync();
    const localizedErr = new SetupCommandError("ホストに接続できませんでした。", {
      code: "unreachable",
      transient: true,
    });
    expect(isTransientSetupError(localizedErr)).toBe(true);
    probe.mockRejectedValueOnce(localizedErr).mockRejectedValueOnce(localizedErr);

    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <ServerSetup screen="setup" />, root);

    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.waitFor(() => expect(root.querySelector("form")).not.toBeNull());
    expect(probe).toHaveBeenCalledTimes(2);
    expect(root.querySelector("h1")?.textContent?.startsWith("[")).toBe(true);
  });

  it("surfaces retained bundled crash diagnostics on the setup screen and clears them cleanly", async () => {
    const { clearCrashLog, readCrashLog, recordClientCrash } =
      await import("../../lib/platform/crashLog");
    clearCrashLog();
    recordClientCrash("lazy-boundary", new Error("boot_timeout:8000ms"), {
      boundary: "boot:setup",
      log: false,
    });
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <ServerSetup screen="setup" />, root);

    const toggle = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Technical details",
    );
    expect(toggle).toBeDefined();
    toggle!.click();
    await vi.waitFor(() => expect(root.querySelector("pre")).not.toBeNull());
    expect(root.querySelector("pre")?.textContent).toContain("boot_timeout:8000ms");

    const clearBtn = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Clear",
    );
    expect(clearBtn).toBeDefined();
    clearBtn!.click();
    flushSync();
    expect(readCrashLog()).toEqual([]);
    expect(
      [...root.querySelectorAll<HTMLButtonElement>("button")].find(
        (btn) => btn.textContent?.trim() === "Technical details",
      ),
    ).toBeUndefined();
  });
});
