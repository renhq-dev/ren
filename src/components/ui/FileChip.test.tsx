import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileChip } from "./FileChip";
import { Kbd, ShortcutHint } from "./Kbd";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("FileChip", () => {
  it("renders interactive chips through BaseButton with disabled tooltip parity", () => {
    const onClick = vi.fn();
    const [disabled, setDisabled] = createSignal(false);
    dispose = render(
      () => (
        <FileChip
          interactive
          kind="file"
          label="report.pdf"
          detail="24 KB"
          disabled={disabled()}
          data-tooltip="Cannot open offline"
          onClick={onClick}
        />
      ),
      document.body,
    );

    const button = document.body.querySelector<HTMLButtonElement>("button")!;
    expect(button.type).toBe("button");
    expect(button.textContent).toBe("report.pdf 24 KB");
    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);

    setDisabled(true);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("wires removable chips with BaseButton disabled parity and swaps the icon when busy", () => {
    const onRemove = vi.fn();
    const [busy, setBusy] = createSignal(false);
    const [removeDisabled, setRemoveDisabled] = createSignal(false);
    dispose = render(
      () => (
        <FileChip
          kind="file"
          label="clip.mov"
          detail={busy() ? "Uploading…" : "1.2 MB"}
          busy={busy()}
          onRemove={onRemove}
          removeDisabled={removeDisabled()}
          removeTooltip="Cancel upload"
        />
      ),
      document.body,
    );

    const removeBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove clip.mov"]',
    )!;
    expect(removeBtn.getAttribute("data-tooltip")).toBe("Cancel upload");
    removeBtn.click();
    expect(onRemove).toHaveBeenCalledTimes(1);

    setRemoveDisabled(true);
    expect(removeBtn.disabled).toBe(false);
    expect(removeBtn.getAttribute("aria-disabled")).toBe("true");
    removeBtn.click();
    expect(onRemove).toHaveBeenCalledTimes(1);

    expect(document.body.querySelector("svg circle")).toBeNull();
    setBusy(true);
    expect(document.body.querySelector("svg circle")).not.toBeNull();
    expect(document.body.querySelector("svg")?.getAttribute("width")).toBe("13");
  });

  it("uses a 13px spinner for busy sm chips", () => {
    dispose = render(() => <FileChip size="sm" kind="file" label="clip.mov" busy />, document.body);
    expect(document.body.querySelector("svg")?.getAttribute("width")).toBe("13");
  });

  it("mounts a leading thumbnail once without duplicating the element", () => {
    let created = 0;
    const makeThumb = () => {
      created++;
      return <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="preview" />;
    };
    dispose = render(
      () => <FileChip size="sm" kind="image" label="shot.png" thumb={makeThumb()} />,
      document.body,
    );

    expect(created).toBe(1);
    expect(document.body.querySelectorAll("img")).toHaveLength(1);
  });
});

describe("Kbd and ShortcutHint", () => {
  it("renders keycap tokens for caps hints and plain text without <kbd> for plain hints", () => {
    dispose = render(
      () => (
        <div>
          <Kbd size="md">Esc</Kbd>
          <ShortcutHint variant="caps" size="sm" keys={["⌥", "Click"]} />
          <ShortcutHint variant="plain">↑↓ ↵</ShortcutHint>
        </div>
      ),
      document.body,
    );

    const caps = [...document.body.querySelectorAll("kbd")].map((el) => el.textContent);
    expect(caps).toEqual(["Esc", "⌥", "Click"]);
    expect(document.body.textContent).toContain("↑↓ ↵");
  });
});
