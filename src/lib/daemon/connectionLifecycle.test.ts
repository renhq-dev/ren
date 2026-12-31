import { flush, createRoot } from "solid-js";
import { expect, it, vi } from "vitest";
import { createConnectionLifecycle } from "./connectionLifecycle";

const wake = vi.hoisted(() => ({ handlers: new Set<() => void>() }));
vi.mock("../platform/wake", () => ({
  onWake: (handler: () => void) => {
    wake.handlers.add(handler);
    return () => wake.handlers.delete(handler);
  },
}));

it("connects on mount, recovers on wake, and stops recovering before it disposes the stores", () => {
  const log: string[] = [];
  const store = (name: string) => ({
    connect: () => void log.push(`connect ${name}`),
    dispose: () => void log.push(`dispose ${name} (${wake.handlers.size} waking)`),
  });
  const dispose = createRoot((d) => {
    createConnectionLifecycle({
      daemon: {
        ...store("daemon"),
        connect: async () => void log.push("connect daemon"),
        connState: () => "connected",
        verifyConnection: () => void log.push("verify"),
      },
      disposables: [store("usage")],
    });
    return d;
  });
  flush();
  expect(log.splice(0)).toEqual(["connect daemon"]);

  for (const handler of wake.handlers) handler();
  expect(log.splice(0)).toEqual(["verify"]);

  dispose();
  flush();
  expect(log).toEqual(["dispose daemon (0 waking)", "dispose usage (0 waking)"]);
});
