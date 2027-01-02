import { For } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { FileName } from "./EntityTags";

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
      {
        name: "Dockerfile.production-linux-amd64-cuda12",
        parts: ["Dockerfile.production-linux-amd64-cuda12"],
      },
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
      expect(
        Array.from(el.querySelectorAll("[aria-hidden=true]"), (child) =>
          child.getAttribute("data-text"),
        ),
      ).toEqual(sample.parts);
    }
  });

  it("flattens embedded line breaks so filenames stay single-line under white-space pre", () => {
    const samples = [
      { name: "one\ntwo.txt", display: "one two.txt", parts: ["one two", ".txt"] },
      { name: "one\r\n.txt", display: "one .txt", parts: ["one ", ".txt"] },
      { name: "report.\rmd", display: "report. md", parts: ["report", ". md"] },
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
      expect(el.textContent).toBe(sample.display);
      expect(
        Array.from(el.querySelectorAll("[aria-hidden=true]"), (child) =>
          child.getAttribute("data-text"),
        ),
      ).toEqual(sample.parts);
    }
  });
});
