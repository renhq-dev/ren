import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
import { DialogHeader } from "./DialogHeader";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("DialogHeader title stack", () => {
  it("shows meta and a rich subtitle together, builds each slot once, and drops them with their content", () => {
    let built = 0;
    const [subtitle, setSubtitle] = createSignal<string | null>("worker / main");
    const [host, setHost] = createSignal<string | null>("buildbox");
    const Path = () => {
      built += 1;
      return <button type="button">{subtitle()}</button>;
    };
    dispose = render(
      () => (
        <DialogHeader
          title="Queue fix"
          leading={<button type="button">Back</button>}
          meta={<Show when={host()}>{(name) => <span data-host="">{name()}</span>}</Show>}
          subtitle={
            <Show when={subtitle()}>
              <div>
                <Path />
              </div>
            </Show>
          }
          closeLabel="Close peek"
          onClose={() => {}}
        />
      ),
      document.body,
    );
    const heading = () => document.body.querySelector("h2")!.parentElement!;
    expect(document.body.textContent).toBe("BackQueue fixbuildboxworker / main");
    expect(heading().querySelector("[data-host]")).not.toBeNull();
    expect(document.body.querySelector("p div, p p")).toBeNull();
    expect(built).toBe(1);

    setSubtitle("worker / dev");
    expect(document.body.textContent).toBe("BackQueue fixbuildboxworker / dev");
    expect(built).toBe(1);

    setSubtitle(null);
    setHost(null);
    expect(document.body.textContent).toBe("BackQueue fix");
  });

  it("keeps the subtitle under the breadcrumb trail while drilled in", () => {
    const [drilled, setDrilled] = createSignal(false);
    dispose = render(
      () => (
        <DialogHeader
          title="Current"
          leading={<span>Icon</span>}
          subtitle="Details"
          trail={drilled() ? [{ label: "Root", onSelect: () => {} }] : undefined}
          closeLabel="Close"
          onClose={() => {}}
        />
      ),
      document.body,
    );
    expect(document.body.textContent).toBe("IconCurrentDetails");
    setDrilled(true);
    expect(document.body.textContent).toBe("Root/CurrentDetails");
    setDrilled(false);
    expect(document.body.textContent).toBe("IconCurrentDetails");
  });
});

describe("DialogHeader file title", () => {
  it("keeps the extension apart and reveals the full path on tap until the file changes", () => {
    const [path, setPath] = createSignal("src/components/thread/AVeryLongComponentName.module.css");
    const name = () => path().slice(path().lastIndexOf("/") + 1);
    dispose = render(
      () => (
        <DialogHeader
          title={name()}
          titlePath={path()}
          trail={[{ label: "Changes", onSelect: () => {} }]}
          closeLabel="Close Git"
          onClose={() => {}}
        />
      ),
      document.body,
    );
    const toggle = () => document.body.querySelector<HTMLButtonElement>("h2 button")!;
    expect([...toggle().firstElementChild!.children].map((part) => part.textContent)).toEqual([
      "AVeryLongComponentName.module",
      ".css",
    ]);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");

    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().textContent).toBe(path());

    setPath("src/lib/other.ts");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().textContent).toBe("other.ts");
  });

  it("leaves a plain title as text", () => {
    dispose = render(
      () => (
        <DialogHeader
          title="abc1234"
          trail={[{ label: "Commits", onSelect: () => {} }]}
          closeLabel="Close Git"
          onClose={() => {}}
        />
      ),
      document.body,
    );
    expect(document.body.querySelector("h2")!.textContent).toBe("abc1234");
    expect(document.body.querySelector("h2 button")).toBeNull();
  });
});
