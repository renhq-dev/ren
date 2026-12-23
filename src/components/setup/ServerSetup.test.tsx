import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";

const probe = vi.hoisted(() => vi.fn<(url: string) => Promise<void>>());
const attachLocal = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock("../../lib/platform/shellBridge", () => ({
  attachLocalServer: attachLocal,
  onNavigationBlocked: async () => () => {},
  probeServer: probe,
}));

const { default: ServerSetup } = await import("./ServerSetup");

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  probe.mockReset();
  attachLocal.mockReset();
});

const mount = () => {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <ServerSetup screen="setup" />, root);
  const input = root.querySelector("input")!;
  const submit = (address: string) => {
    input.value = address;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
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
    await vi.waitFor(() => expect(help()).toBe(true));
    expect(root.querySelector("#server-setup-error")!.textContent).toContain("Couldn't reach");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe("server-setup-error");
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("https://mac.tail0a1b2c.ts.net:5173");
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    expect(root.querySelector('[role="alert"]')!.textContent).toBe("");
    expect(help()).toBe(true);
  });

  it("doesn't blame the network for an address it can't read and focuses the input", () => {
    const { root, input, submit, help } = mount();
    const connectButton = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    connectButton.focus();
    submit("");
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
    expect(splash.querySelector("h1")?.textContent).toBe("Couldn't reach ren's web server");
    expect(splash.textContent).toContain("Make sure ren is running on this Mac, then retry.");
    expect(splash.textContent).toContain("probe failed: connect ECONNREFUSED 127.0.0.1:5173");
  });
});
