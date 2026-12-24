import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    const svgsBefore = [...picker.querySelectorAll("svg")];
    expect(svgsBefore).toHaveLength(2);

    const radios = [...picker.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    radios[1].click();
    expect(radios[1].getAttribute("aria-checked")).toBe("true");
    expect(mapSpy).toHaveBeenCalledTimes(1);

    const renamedHosts = buildHostOptions({
      primaryLabel: "Mac Studio",
      remoteHosts: [{ serverId: "srv_gpu", label: "GPU Server" }],
    });
    const renamedMapSpy = vi.spyOn(renamedHosts, "map");
    setHosts(renamedHosts);
    expect(renamedMapSpy).toHaveBeenCalledTimes(1);

    const pickerAfter = document.querySelector<HTMLElement>("[data-terminal-host-picker]")!;
    expect(pickerAfter).toBe(picker);
    const svgsAfter = [...pickerAfter.querySelectorAll("svg")];
    expect(svgsAfter).toHaveLength(2);
    expect(svgsAfter[0]).toBe(svgsBefore[0]);
    expect(svgsAfter[1]).toBe(svgsBefore[1]);
    expect(svgsAfter.every((svg) => svg.isConnected)).toBe(true);
  });
});
