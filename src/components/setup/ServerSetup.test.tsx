import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";

const probe = vi.hoisted(() => vi.fn<(url: string) => Promise<void>>());
vi.mock("../../lib/platform/shellBridge", () => ({
  attachLocalServer: vi.fn(),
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
  it("offers checks once the host doesn't answer, and keeps them while the address is edited", async () => {
    probe.mockRejectedValue(new Error("Couldn't reach mac.tail0a1b2c.ts.net."));
    const { root, input, submit, help } = mount();
    expect(help()).toBe(false);
    submit("https://mac.tail0a1b2c.ts.net:5173");
    await vi.waitFor(() => expect(help()).toBe(true));
    expect(root.querySelector('[role="alert"]')!.textContent).toContain("Couldn't reach");
    expect(input.value).toBe("https://mac.tail0a1b2c.ts.net:5173");
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    expect(root.querySelector('[role="alert"]')!.textContent).toBe("");
    expect(help()).toBe(true);
  });

  it("doesn't blame the network for an address it can't read", () => {
    const { root, submit, help } = mount();
    submit("");
    expect(root.querySelector('[role="alert"]')!.textContent).not.toBe("");
    expect([help(), probe.mock.calls.length]).toEqual([false, 0]);
  });
});
