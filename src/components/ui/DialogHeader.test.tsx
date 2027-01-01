import { flush, createSignal, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { AccountTag } from "./AccountTag";
import { DialogHeader } from "./DialogHeader";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("DialogHeader title stack", () => {
  it("updates mixed subtitle tooltips without replacing the account tag or losing focus", () => {
    const [activity, setActivity] = createSignal("Working");
    dispose = render(
      () => (
        <DialogHeader
          title="Review"
          subtitle={
            <>
              {activity()} <AccountTag label="Work" />
              <button type="button">Copy path</button>
            </>
          }
          closeLabel="Close"
          onClose={() => {}}
        />
      ),
      document.body,
    );
    const tag = document.querySelector("[data-account-tag]")!;
    const text = tag.previousElementSibling!;
    const copy = tag.nextElementSibling as HTMLButtonElement;
    copy.focus();
    expect(text.getAttribute("data-tooltip")).toBe("Working");
    const next = "Reading the project instructions";
    setActivity(next);
    flush();
    expect(tag.isConnected).toBe(true);
    expect(tag.previousElementSibling).toBe(text);
    expect(text.textContent).toBe(next);
    expect(text.getAttribute("data-tooltip")).toBe(next);
    expect(text.getAttribute("data-tooltip-overflow")).toBe("true");
    expect(tag.getAttribute("data-tooltip")).toBe("Work");
    expect(document.activeElement).toBe(copy);

    setActivity(" ");
    flush();
    expect(tag.previousElementSibling).toBeNull();
    expect(document.activeElement).toBe(copy);
  });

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
    const title = document.body.querySelector("h2")!;
    const heading = () => title.parentElement!;
    expect(document.body.textContent).toBe("BackQueue fixbuildboxworker / main");
    expect(heading().querySelector("[data-host]")).not.toBeNull();
    expect(document.body.querySelector("p div, p p")).toBeNull();
    expect(built).toBe(1);

    setSubtitle("worker / dev");
    flush();
    expect(document.body.textContent).toBe("BackQueue fixbuildboxworker / dev");
    expect(built).toBe(1);

    setSubtitle(null);
    setHost(null);
    flush();
    expect(document.body.textContent).toBe("BackQueue fix");
    expect(document.querySelector("h2")).toBe(title);
    setHost("other");
    flush();
    expect(document.querySelector("h2")).toBe(title);
    expect(heading().textContent).toContain("other");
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
    const subtitle = () => document.querySelector("p")!;
    expect(subtitle().dataset.tooltip).toBe(subtitle().textContent);
    expect(subtitle().dataset.tooltipOverflow).toBe("true");
    expect(document.body.textContent).toBe("IconCurrentDetails");
    setDrilled(true);
    flush();
    expect(document.body.textContent).toBe("Root/CurrentDetails");
    setDrilled(false);
    flush();
    expect(document.body.textContent).toBe("IconCurrentDetails");
  });
});

describe("DialogHeader custom title content", () => {
  it.each([false, true])("leaves tooltips to custom title content (drilled: %s)", (drilled) => {
    const [label, setLabel] = createSignal("AVeryLongComponentName.module.css");
    dispose = render(
      () => (
        <DialogHeader
          title={label()}
          titleContent={<button type="button">{label()}</button>}
          trail={drilled ? [{ label: "Changes", onSelect: () => {} }] : undefined}
          closeLabel="Close Git"
          onClose={() => {}}
        />
      ),
      document.body,
    );
    const heading = document.querySelector("h2")!;
    expect(heading.hasAttribute("data-tooltip")).toBe(false);
    expect(heading.hasAttribute("data-tooltip-overflow")).toBe(false);
    const toggle = () => document.body.querySelector<HTMLButtonElement>("h2 button")!;
    expect(toggle().textContent).toBe("AVeryLongComponentName.module.css");
    setLabel("other.ts");
    flush();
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

  it("truncates single-line titles with overflow tooltips and marks the close button with data-dialog-close", () => {
    dispose = render(
      () => (
        <DialogHeader title="Workspace Preferences" closeLabel="Close dialog" onClose={() => {}} />
      ),
      document.body,
    );
    const title = document.body.querySelector("h2")!;
    expect(title.getAttribute("data-tooltip")).toBe("Workspace Preferences");
    expect(title.getAttribute("data-tooltip-overflow")).toBe("true");
    const close = document.body.querySelector<HTMLButtonElement>("[data-dialog-close]")!;
    expect(close.getAttribute("aria-label")).toBe("Close dialog");
  });
});
