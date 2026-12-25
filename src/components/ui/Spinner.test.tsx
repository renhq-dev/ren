import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
import { must } from "../../test/assert";
import { Spinner } from "./Spinner";

let host: HTMLDivElement | null = null;
let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  host?.remove();
  host = null;
});

function mount(view: () => ReturnType<typeof Spinner> | ReturnType<typeof Spinner>[]) {
  host = document.createElement("div");
  document.body.appendChild(host);
  dispose = render(view, host);
  return host;
}

describe("Spinner", () => {
  it("strokes each arc with its own gradient", () => {
    const el = mount(() => [Spinner({ size: 14 }), Spinner({ size: 20 })]);
    const grads = [...el.querySelectorAll("linearGradient")];
    const paths = [...el.querySelectorAll("path")];

    expect(grads).toHaveLength(2);
    const firstGrad = must(grads[0], "first gradient");
    const secondGrad = must(grads[1], "second gradient");
    expect(firstGrad.id).not.toBe(secondGrad.id);
    expect(must(paths[0], "first path").getAttribute("stroke")).toBe(`url(#${firstGrad.id})`);
    expect(must(paths[1], "second path").getAttribute("stroke")).toBe(`url(#${secondGrad.id})`);
  });
});
