import { batch, createRoot, createSignal } from "solid-js";
import { expect, it } from "vitest";
import { createStatusSwap } from "./statusRow";

it("fades live replacements immediately but skips first paint and thread switches", () => {
  createRoot((dispose) => {
    const [thread, setThread] = createSignal("a");
    const [label, setLabel] = createSignal("Starting");
    const current = createStatusSwap(label, thread);
    expect(current().animate).toBe(false);
    setLabel("Working");
    expect(current()).toMatchObject({ value: "Working", animate: true });
    batch(() => {
      setThread("b");
      setLabel("Waiting");
    });
    expect(current()).toMatchObject({ value: "Waiting", animate: false });
    setLabel("Reading");
    expect(current()).toMatchObject({ value: "Reading", animate: true });
    dispose();
  });
});
