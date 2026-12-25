import { afterEach, describe, expect, it } from "vitest";
import { focusablesInScope } from "./focusHandoff";

afterEach(() => {
  document.body.replaceChildren();
});

describe("focusablesInScope", () => {
  it("delegates to tabbableIn so video[controls], audio[controls], and iframe are included while focus-edge sentinels and aria-disabled controls are excluded", () => {
    const scope = document.createElement("div");
    const sentinel = document.createElement("span");
    sentinel.setAttribute("data-focus-edge", "start");
    sentinel.tabIndex = 0;

    const btn = document.createElement("button");
    btn.textContent = "OK";

    const disabledBtn = document.createElement("button");
    disabledBtn.setAttribute("aria-disabled", "true");

    const video = document.createElement("video");
    video.controls = true;

    const audio = document.createElement("audio");
    audio.controls = true;

    const bareVideo = document.createElement("video");

    const iframe = document.createElement("iframe");
    iframe.tabIndex = 0;

    scope.append(sentinel, btn, disabledBtn, video, audio, bareVideo, iframe);
    document.body.append(scope);

    expect(focusablesInScope(scope)).toEqual([btn, video, audio, iframe]);
  });
});
