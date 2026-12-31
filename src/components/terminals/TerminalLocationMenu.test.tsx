import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { buildHostOptions, PRIMARY_HOST_VALUE } from "../../lib/daemon/hostOptions";
import type { TerminalLocationSections } from "../../lib/terminals/terminalLocations";
import { stubMatchMedia } from "../../test/domStubs";
import { TerminalLocationMenu } from "./TerminalLocationMenu";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const emptySections: TerminalLocationSections = {
  current: null,
  worktrees: [],
  home: {
    key: "home",
    kind: "directory",
    label: "~",
    detail: null,
    path: "/home/me",
    scope: { locationId: null, cwd: "/home/me" },
  },
};

describe("TerminalLocationMenu", () => {
  it("memoizes host tab items across Tabs reads and preserves SVG icons across selection and host updates", () => {
    const initialHosts = buildHostOptions({
      primaryLabel: "Mac Studio",
      remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
    });
    const mapSpy = vi.spyOn(initialHosts, "map");
    const [hosts, setHosts] = createSignal(initialHosts);
    const [selectedHost, setSelectedHost] = createSignal(PRIMARY_HOST_VALUE);
    dispose = render(
      () => (
        <TerminalLocationMenu
          sections={emptySections}
          hosts={hosts()}
          selectedHost={selectedHost()}
          onHostChange={setSelectedHost}
          disabled={false}
          autofocus={false}
          onPick={() => {}}
        />
      ),
      document.body,
    );

    expect(mapSpy).toHaveBeenCalledTimes(1);

    const picker = document.querySelector<HTMLElement>("[data-terminal-host-picker]")!;
    const svgsBefore = [...picker.querySelectorAll('[role="radio"] svg')];
    expect(svgsBefore).toHaveLength(2);

    const radios = [...picker.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const secondRadio = must(radios[1], "second host radio");
    secondRadio.click();
    flushSync();
    expect(secondRadio.getAttribute("aria-checked")).toBe("true");
    expect(mapSpy).toHaveBeenCalledTimes(1);

    const renamedHosts = buildHostOptions({
      primaryLabel: "Mac Studio",
      remoteHosts: [{ serverId: "srv_gpu", label: "GPU Server" }],
    });
    const renamedMapSpy = vi.spyOn(renamedHosts, "map");
    setHosts(renamedHosts);
    flushSync();
    expect(renamedMapSpy).toHaveBeenCalledTimes(1);

    const pickerAfter = document.querySelector<HTMLElement>("[data-terminal-host-picker]")!;
    expect(pickerAfter).toBe(picker);
    const svgsAfter = [...pickerAfter.querySelectorAll('[role="radio"] svg')];
    expect(svgsAfter).toHaveLength(2);
    expect(svgsAfter[0]).toBe(svgsBefore[0]);
    expect(svgsAfter[1]).toBe(svgsBefore[1]);
    expect(svgsAfter.every((svg) => svg.isConnected)).toBe(true);
  });

  it("scopes letter typeahead and roving tabIndex to role=menu so Host radiogroup keys never jump into locations", async () => {
    const hosts = buildHostOptions({
      primaryLabel: "Mac Studio",
      remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
    });
    const sections: TerminalLocationSections = {
      current: {
        key: "cur",
        kind: "main",
        label: "Alpha repo",
        detail: "main",
        path: "/tmp/alpha",
        scope: { locationId: "loc-1", cwd: "/tmp/alpha" },
      },
      worktrees: [
        {
          key: "wt",
          kind: "worktree",
          label: "Beta branch",
          detail: "feat",
          path: "/tmp/beta",
          scope: { locationId: "loc-2", cwd: "/tmp/beta" },
        },
      ],
      home: emptySections.home,
    };
    dispose = render(
      () => (
        <TerminalLocationMenu
          sections={sections}
          hosts={hosts}
          selectedHost={PRIMARY_HOST_VALUE}
          onHostChange={() => {}}
          disabled={false}
          autofocus={false}
          onPick={() => {}}
        />
      ),
      document.body,
    );
    await Promise.resolve();

    const radios = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items.map((el) => el.tabIndex)).toEqual([0, -1, -1]);

    const firstRadio = must(radios[0], "first host radio");
    firstRadio.focus();
    firstRadio.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(firstRadio);

    const firstItem = must(items[0], "first menuitem");
    firstItem.focus();
    firstItem.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", bubbles: true, cancelable: true }),
    );
    flushSync();
    expect(document.activeElement).toBe(items[1]);
    expect(items.map((el) => el.tabIndex)).toEqual([-1, 0, -1]);
  });
});
