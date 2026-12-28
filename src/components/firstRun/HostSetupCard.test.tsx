import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import type { HostSetupStep } from "../../lib/threads/hostSetup";
import { HostSetupCardView } from "./HostSetupCard";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

const mount = (initial: readonly HostSetupStep[]) => {
  const [steps, setSteps] = createSignal(initial);
  const addProjectRef = vi.fn();
  const onAddProject = vi.fn();
  const onOpen = vi.fn();
  const onDismiss = vi.fn();
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <HostSetupCardView
        steps={steps()}
        hostLabel="studio"
        harnessLabel="Codex"
        addProjectRef={addProjectRef}
        onAddProject={onAddProject}
        onOpen={onOpen}
        onDismiss={onDismiss}
      />
    ),
    root,
  );
  const labels = () =>
    [...root.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
  return { root, setSteps, labels, addProjectRef, onAddProject, onOpen, onDismiss };
};

const harness: HostSetupStep = { id: "harness", done: true };

describe("HostSetupCard", () => {
  it("leads from the first project to the optional steps, then leaves", () => {
    const { root, setSteps, labels, addProjectRef, onAddProject, onOpen, onDismiss } = mount([
      harness,
      { id: "project", done: false },
    ]);
    expect(labels()).toEqual(["Add project"]);
    expect(addProjectRef).toHaveBeenLastCalledWith(root.querySelector("button"));
    root.querySelector("button")!.click();
    expect(onAddProject).toHaveBeenCalledOnce();

    setSteps([harness, { id: "project", done: true }, { id: "remote-access", done: false }]);
    expect(addProjectRef).toHaveBeenLastCalledWith(undefined);
    expect(root.textContent).toContain("2 of 3");
    const buttons = root.querySelectorAll("button");
    const dismiss = must(buttons[0], "dismiss button");
    const remote = must(buttons[1], "remote button");
    remote.click();
    expect(onOpen).toHaveBeenCalledWith("remote-access", remote);
    dismiss.click();
    expect(onDismiss).toHaveBeenCalledOnce();

    setSteps([harness, { id: "project", done: true }, { id: "remote-access", done: true }]);
    expect(root.querySelector("section")).toBeNull();
  });
});
