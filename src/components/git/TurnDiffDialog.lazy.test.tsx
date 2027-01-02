import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { expect, it, onTestFinished, vi } from "vitest";
import { defaultHostRuntime, HostRuntimeContext } from "../../lib/hostRuntime";
import { stubMatchMedia } from "../../test/domStubs";
import { TurnDiffDialog } from "./TurnDiffDialog";

const chunk = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock("./TurnDiffView", async (load) => {
  await chunk.promise;
  return load();
});

it("keeps the remote host visible in the desktop and phone headers while the diff loads", () => {
  stubMatchMedia((q) => q.includes("reduce"));
  const root = document.createElement("div");
  document.body.append(root);
  const [mobile, setMobile] = createSignal(false);
  const [path, setPath] = createSignal<string | null>(null);
  const dispose = render(
    () => (
      <HostRuntimeContext
        value={{ ...defaultHostRuntime, hostLabel: (id) => (id === "peer" ? "Build box" : null) }}
      >
        <TurnDiffDialog
          target={{
            diff: { key: "turn", files: [], added: 0, removed: 0 },
            path: path(),
            hostId: "peer",
            cwd: "/repo",
          }}
          isMobile={mobile()}
          onSelectPath={setPath}
          onClose={() => {}}
        />
      </HostRuntimeContext>
    ),
    root,
  );
  onTestFinished(async () => {
    dispose();
    root.remove();
    vi.unstubAllGlobals();
    chunk.resolve();
    await import("./TurnDiffView");
  });
  const label = () => document.querySelector('[role="dialog"] [data-host-tag]')?.textContent;
  flush();
  expect(label()).toBe("Build box");
  setMobile(true);
  flush();
  expect(label()).toBe("Build box");
  setPath("file");
  flush();
  expect(label()).toBeUndefined();
});
