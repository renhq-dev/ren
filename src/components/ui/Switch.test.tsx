import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Switch } from "./Switch";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("Switch", () => {
  it("toggles aria-checked on click and blocks toggling while disabled", () => {
    const [checked, setChecked] = createSignal(false);
    const [disabled, setDisabled] = createSignal(false);
    const onChange = vi.fn((next: boolean) => setChecked(next));
    const host = document.createElement("div");
    document.body.append(host);

    dispose = render(
      () => (
        <Switch
          checked={checked()}
          disabled={disabled()}
          aria-label="Enable notifications"
          onChange={onChange}
        />
      ),
      host,
    );

    const sw = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sw.getAttribute("aria-checked")).toBe("false");
    sw.click();
    flush();
    expect(onChange).toHaveBeenCalledWith(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");

    setDisabled(true);
    flush();
    sw.click();
    flush();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("blocks repeated Enter keydown while allowing deliberate Enter presses", () => {
    const onChange = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);

    dispose = render(
      () => <Switch checked={false} aria-label="Use API key" onChange={onChange} />,
      host,
    );

    const sw = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    sw.focus();
    const repeat = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    sw.dispatchEvent(repeat);
    expect(repeat.defaultPrevented).toBe(true);

    const fresh = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    sw.dispatchEvent(fresh);
    expect(fresh.defaultPrevented).toBe(false);
  });
});
