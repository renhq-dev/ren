import { OBSERVE, type DiagnosticCode, type DiagnosticEvent } from "solid-js";
import { assert, beforeEach } from "vitest";

const allowed = new WeakSet<DiagnosticEvent>();

beforeEach(() => {
  const capture = OBSERVE?.diagnostics.capture();
  assert.isDefined(capture);
  return () => {
    const unexpected = capture.stop().filter((event) => !allowed.has(event));
    if (unexpected.length) {
      throw new Error(
        unexpected
          .map(({ code, message, ownerPath, loc }) =>
            JSON.stringify({ code, message, ownerPath, loc }),
          )
          .join("\n"),
      );
    }
  };
});

export async function allowSolidDiagnostics<T>(codes: readonly DiagnosticCode[], fn: () => T) {
  const stop = OBSERVE?.diagnostics.subscribe((event) => {
    if (codes.includes(event.code)) allowed.add(event);
  });
  try {
    const result = fn();
    return result instanceof Promise ? await result : result;
  } finally {
    stop?.();
  }
}
