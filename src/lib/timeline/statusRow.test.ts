import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { expect, it } from "vitest";
import { createStatusSwap } from "./statusRow";

it("fades live replacements immediately but skips first paint and thread switches", () => {
  const [thread, setThread] = createSignal("a");
  const [label, setLabel] = createSignal("Starting");
  const { current, dispose } = createRoot((dispose) => ({
    current: createStatusSwap(label, thread),
    dispose,
  }));
  expect(current().animate).toBe(false);
  setLabel("Working");
  flushSync();
  expect(current()).toMatchObject({ value: "Working", animate: true });

  setThread("b");
  setLabel("Waiting");

  flushSync();
  expect(current()).toMatchObject({ value: "Waiting", animate: false });
  setLabel("Reading");
  flushSync();
  expect(current()).toMatchObject({ value: "Reading", animate: true });
  dispose();
});
