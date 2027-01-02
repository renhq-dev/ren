import { Errored } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../lib/i18n/runtime";
import { clearCrashLog, readCrashLog } from "../../lib/platform/crashLog";

import { MessageSegmentView } from "./MessageSegmentView";
const visualMock = vi.hoisted(() => ({ fail: false }));
vi.mock("./VisualFrame", () => ({
  VisualFrame() {
    if (visualMock.fail) throw new Error("visual render crashed");
    return document.createElement("figure");
  },
}));

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeAll(async () => {
  await initI18n();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host?.remove();
  visualMock.fail = false;
  clearCrashLog();
  vi.restoreAllMocks();
});

describe("MessageSegmentView inline visuals", () => {
  it("mounts the visual immediately without a loading pane", async () => {
    host = document.createElement("div");
    document.body.append(host);

    dispose = render(
      () => (
        <div data-segments="">
          <MessageSegmentView
            segment={{ kind: "visual", key: "v1", title: "Latency", path: "/tmp/latency.html" }}
            hostId={null}
            draftThreadId={null}
            readFile={null}
            connected
          />
        </div>
      ),
      host,
    );

    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    await vi.waitFor(() => expect(host.querySelector("figure")).not.toBeNull());
  });

  it("retains LazyBoundary crash logging and reload recovery on failure without crashing siblings", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    visualMock.fail = true;
    host = document.createElement("div");
    document.body.append(host);

    dispose = render(
      () => (
        <Errored fallback={<div data-outer-crash="" />}>
          <div data-segments="">
            <MessageSegmentView
              segment={{ kind: "visual", key: "v2", title: "Broken", path: "/tmp/broken.html" }}
              hostId={null}
              draftThreadId={null}
              readFile={null}
              connected
            />
            <MessageSegmentView
              segment={{ kind: "markdown", key: "m1", text: "Sibling paragraph intact" }}
              hostId={null}
              draftThreadId={null}
              readFile={null}
              connected
            />
          </div>
        </Errored>
      ),
      host,
    );

    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(host.querySelector("[data-outer-crash]")).toBeNull();
    expect(host.textContent).toContain("Sibling paragraph intact");
    expect(readCrashLog()).toEqual([
      expect.objectContaining({
        source: "lazy-boundary",
        message: expect.stringContaining("visual render crashed"),
      }),
    ]);
  });
});
