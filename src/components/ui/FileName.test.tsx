import { For } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
import { FileName } from "./FileName";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("FileName", () => {
  it("preserves boundary and consecutive spaces across stem and extension spans", () => {
    const samples = [
      { name: "report .md", parts: ["report ", ".md"] },
      { name: "my  notes.txt", parts: ["my  notes", ".txt"] },
      { name: "draft. final", parts: ["draft", ". final"] },
      { name: "plain  notes", parts: ["plain  notes"] },
    ];

    dispose = render(
      () => (
        <div>
          <For each={samples}>{(sample) => <FileName name={sample.name} />}</For>
        </div>
      ),
      document.body,
    );

    const items = Array.from(document.body.firstElementChild!.children) as HTMLElement[];
    expect(items).toHaveLength(samples.length);
    for (const [index, sample] of samples.entries()) {
      const el = items[index]!;
      expect(el.getAttribute("translate")).toBe("no");
      expect(el.textContent).toBe(sample.name);
      expect(Array.from(el.children, (child) => child.textContent)).toEqual(sample.parts);
    }
  });
});
