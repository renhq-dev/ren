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
  it("keeps host tab SVG icons mounted across host selection changes", () => {
    const hosts = buildHostOptions({
      primaryLabel: "Mac Studio",
      remoteHosts: [{ serverId: "srv_gpu", label: "GPU Box" }],
    });
    const [selectedHost, setSelectedHost] = createSignal(PRIMARY_HOST_VALUE);
    dispose = render(
      () => (
        <TerminalLocationMenu
          sections={emptySections}
          hosts={hosts}
          selectedHost={selectedHost()}
          onHostChange={setSelectedHost}
          disabled={false}
          autofocus={false}
          onPick={() => {}}
        />
      ),
      document.body,
    );

    const picker = document.querySelector<HTMLElement>("[data-terminal-host-picker]")!;
    const svgsBefore = [...picker.querySelectorAll("svg")];
    expect(svgsBefore).toHaveLength(2);

    const radios = [...picker.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    radios[1].click();
    expect(radios[1].getAttribute("aria-checked")).toBe("true");

    const svgsAfter = [...picker.querySelectorAll("svg")];
    expect(svgsAfter).toHaveLength(2);
    expect(svgsAfter[0]).toBe(svgsBefore[0]);
    expect(svgsAfter[1]).toBe(svgsBefore[1]);
  });
});
