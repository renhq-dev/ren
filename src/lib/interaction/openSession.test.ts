import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { createOpenSession, type OpenSession } from "./openSession";

type Source = { id: string } | null | undefined | false;

function withSession(
  initial: Source,
  run: (session: OpenSession<{ id: string }>, set: (next: Source) => void) => void,
) {
  const { session, setSource, dispose } = createRoot((dispose) => {
    const [source, setSource] = createSignal<Source>(initial);
    return { session: createOpenSession(source), setSource, dispose };
  });
  try {
    run(session, (next) => {
      setSource(next);
      flush();
    });
  } finally {
    dispose();
  }
}

describe("createOpenSession", () => {
  it("treats every empty value as closed", () => {
    for (const empty of [null, undefined, false] as const) {
      withSession(empty, (session, set) => {
        expect(session.isOpen()).toBe(false);
        expect(session.id()).toBe(0);
        expect(session.value).toThrow(TypeError);
        set({ id: "a" });
        expect(session.isOpen()).toBe(true);
        set(empty);
        expect(session.isOpen()).toBe(false);
      });
    }
  });

  it("starts a fresh session on every open, even with the same value", () => {
    const a = { id: "a" };
    withSession(a, (session, set) => {
      const first = session.id();
      expect(first).toBeGreaterThan(0);
      set(null);
      expect(session.id()).toBe(first);
      set(a);
      expect(session.id()).toBe(first + 1);
    });
  });

  it("follows a value change without starting a new session", () => {
    withSession({ id: "a" }, (session, set) => {
      const first = session.id();
      set({ id: "b" });
      expect(session.value()).toEqual({ id: "b" });
      expect(session.id()).toBe(first);
    });
  });

  it("keeps the last value while closed so the exit can render it", () => {
    withSession({ id: "a" }, (session, set) => {
      set({ id: "b" });
      set(null);
      expect(session.value()).toEqual({ id: "b" });
    });
  });
});
