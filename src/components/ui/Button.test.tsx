import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { Button, ButtonLink } from "./Button";
import { InlineAction } from "./InlineLink";

let host: HTMLDivElement;
let dispose: () => void;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  host.remove();
});

describe("Button, ButtonLink, and InlineAction", () => {
  it("renders ButtonLink with button styling, label wrapper, and external link attributes", () => {
    dispose = render(
      () => (
        <ButtonLink variant="primary" size="md" external href="https://example.com/admin">
          Open admin
        </ButtonLink>
      ),
      host,
    );
    const link = must(host.querySelector<HTMLAnchorElement>("a") ?? undefined, "link");
    expect(link.getAttribute("href")).toBe("https://example.com/admin");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toContain("Open admin");
    const svg = must(link.querySelector("svg") ?? undefined, "external icon");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
  });

  it("appends an external mark on external text Buttons and supports xs text size", () => {
    dispose = render(
      () => (
        <>
          <Button variant="secondary" size="sm" external>
            What's new
          </Button>
          <Button variant="ghost" size="xs" external>
            Choose
          </Button>
        </>
      ),
      host,
    );
    const buttons = host.querySelectorAll<HTMLButtonElement>("button");
    expect(buttons.length).toBe(2);
    for (const btn of buttons) {
      const svg = must(btn.querySelector("svg") ?? undefined, "external icon");
      expect(svg.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("preserves focusability and blocks clicks on disabled InlineAction with data-tooltip", () => {
    const onClick = vi.fn();
    dispose = render(
      () => (
        <InlineAction disabled data-tooltip="Unavailable offline" onClick={onClick}>
          Reset
        </InlineAction>
      ),
      host,
    );
    const btn = must(host.querySelector<HTMLButtonElement>("button") ?? undefined, "btn");
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    btn.click();
    expect(onClick).not.toHaveBeenCalled();
  });
});
