import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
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
    expect(grads[0]?.id).not.toBe(grads[1]?.id);
    expect(paths[0]?.getAttribute("stroke")).toBe(`url(#${grads[0]?.id})`);
    expect(paths[1]?.getAttribute("stroke")).toBe(`url(#${grads[1]?.id})`);
  });
});
