import { ShellContext, type ShellRuntime } from "../../lib/shell/shellContext";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBootBarrier } from "../../lib/bootBarrier";
import { createHostConfigStore, setPrimaryHostConfigStore } from "../../lib/daemon/hostConfigStore";
import { getRemoteAccessStore } from "../../lib/platform/remoteAccessStore";
import { DEFAULT_DICTATION_CONFIG_VIEW } from "../../lib/dictation/dictationConfig";
import { getDictationConfigStore } from "../../lib/dictation/dictationConfigStore";
import { must } from "../../test/assert";
import type { HostSetupStep } from "../../lib/threads/hostSetup";
import HostSetupCard, { HostSetupCardView } from "./HostSetupCard";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  setPrimaryHostConfigStore(null);
  vi.restoreAllMocks();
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
    flushSync();
    expect(onAddProject).toHaveBeenCalledOnce();

    setSteps([harness, { id: "project", done: true }, { id: "remote-access", done: false }]);
    flushSync();
    expect(addProjectRef).toHaveBeenLastCalledWith(undefined);
    expect(root.textContent).toContain("2 of 3");
    const buttons = root.querySelectorAll("button");
    const dismiss = must(buttons[0], "dismiss button");
    const remote = must(buttons[1], "remote button");
    const doneToggle = must(buttons[2], "completed steps disclosure toggle");
    expect(doneToggle.getAttribute("aria-expanded")).toBe("false");
    doneToggle.click();
    flushSync();
    expect(doneToggle.getAttribute("aria-expanded")).toBe("true");
    expect(root.textContent).toContain("Codex");
    remote.click();
    flushSync();
    expect(onOpen).toHaveBeenCalledWith("remote-access", remote);
    dismiss.click();
    flushSync();
    expect(onDismiss).toHaveBeenCalledOnce();

    setSteps([harness, { id: "project", done: true }, { id: "remote-access", done: true }]);
    flushSync();
    expect(root.querySelector("section")).toBeNull();
  });

  it("holds its boot gate until primaryHostConfigStore settles before computing dictation steps", async () => {
    const configDeferred = Promise.withResolvers<{
      config: { features: { dictation: { enabled: boolean } } };
    }>();
    const hostConfig = createHostConfigStore({
      config: {
        get: () => configDeferred.promise as never,
        patch: vi.fn() as never,
      },
    });
    setPrimaryHostConfigStore(hostConfig);
    void hostConfig.forceRefresh().catch(() => {});

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/remote-access")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              state: "active",
              signedOut: false,
              dnsName: "studio.ts.net",
              url: "https://studio.ts.net",
              servePort: 5173,
              conflict: null,
              exposure: "tailnet",
              port: 5173,
              command: null,
              canManage: true,
              serverMode: "service",
              serviceInstalled: true,
              serviceCommand: null,
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      if (url.includes("/api/voice-config")) {
        return Promise.resolve(
          new Response(JSON.stringify(DEFAULT_DICTATION_CONFIG_VIEW), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch ${url}`));
    });

    void getDictationConfigStore().load();
    const barrier = createBootBarrier(() => true);
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <ShellContext value={{ bootBarrier: barrier } as ShellRuntime}>
          <HostSetupCard
            needsProject={false}
            hostLabel="studio"
            harnessLabel="Claude"
            onAddProject={vi.fn()}
            onOpen={vi.fn()}
            onDismiss={vi.fn()}
          />
        </ShellContext>
      ),
      root,
    );

    await vi.waitFor(() => {
      expect(getRemoteAccessStore().status()).not.toBeNull();
      expect(getDictationConfigStore().loaded()).toBe(true);
    });
    flushSync();

    expect(barrier.settled()).toBe(false);
    expect(barrier.pending()).toContain("host-setup");
    expect(root.querySelector("section")).toBeNull();

    configDeferred.resolve({ config: { features: { dictation: { enabled: false } } } });
    await vi.waitFor(() => expect(hostConfig.loaded()).toBe(true));
    flushSync();

    expect(barrier.settled()).toBe(true);
    expect(root.querySelector("section")).not.toBeNull();
  });
});
