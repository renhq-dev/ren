import { afterEach, describe, expect, it, vi } from "vitest";
import { asHostId } from "../daemon/hostRef";
import { LOCAL_FILE_ORIGIN } from "../media/filePreview";
import { createContentClicks } from "./contentClicks";
import { must } from "../../test/assert";

afterEach(() => document.body.replaceChildren());

const press = (
  html: string,
  selector: string,
  handler: "onMainClick" | "onDialogClick" = "onMainClick",
  detail = 1,
) => {
  document.body.innerHTML = html;
  const openFilePreview = vi.fn();
  const openMediaViewer = vi.fn();
  const clicks = createContentClicks({
    stageHostId: () => "stage",
    openFilePreview,
    openMediaViewer,
  });
  const target = document.body.querySelector(selector)!;
  target.addEventListener("click", (e) => {
    clicks[handler](e as MouseEvent);
    e.preventDefault();
  });
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
  return { openFilePreview, openMediaViewer };
};

describe("createContentClicks", () => {
  it("reads a file from the host its content came from, or the open thread's host when nothing says", () => {
    const chip =
      '<span data-file-path="/a.ts" data-file-line="3" data-file-line-end="9"><b>a.ts</b></span>';
    const lines = { path: "/a.ts", line: 3, endLine: 9 };
    expect(
      press(`<div data-host-id="gpu">${chip}</div>`, "b").openFilePreview,
    ).toHaveBeenCalledWith({
      ...lines,
      origin: { kind: "remote", hostId: asHostId("gpu") },
    });
    expect(press(`<div data-host-id="">${chip}</div>`, "b").openFilePreview).toHaveBeenCalledWith({
      ...lines,
      origin: LOCAL_FILE_ORIGIN,
    });
    expect(press(chip, "b").openFilePreview).toHaveBeenCalledWith({
      ...lines,
      origin: { kind: "unresolved", readHostId: asHostId("stage") },
    });
  });

  it("opens image file links in the media viewer from the main pane and dialogs, with their own host", () => {
    const chip = (path: string) => `<button data-file-path="${path}"><b>file</b></button>`;
    const open = (path: string, host: string | null, handler: "onMainClick" | "onDialogClick") =>
      press(
        host === null ? chip(path) : `<div data-host-id="${host}">${chip(path)}</div>`,
        "b",
        handler,
      );
    for (const handler of ["onMainClick", "onDialogClick"] as const) {
      for (const name of ["a.png", "a.JPG", "a.jpeg", "a.gif", "a.webp", "a.svg"]) {
        const { openFilePreview, openMediaViewer } = open(`/shots/${name}`, "", handler);
        expect(openFilePreview).not.toHaveBeenCalled();
        expect(openMediaViewer).toHaveBeenCalledWith({
          items: [
            {
              src: "",
              alt: name,
              file: { path: `/shots/${name}`, origin: LOCAL_FILE_ORIGIN },
            },
          ],
          index: 0,
        });
      }
      const fileOf = (host: string | null) =>
        must(open("/a.png", host, handler).openMediaViewer.mock.calls[0])[0].items[0].file;
      expect(fileOf("gpu")).toEqual({
        path: "/a.png",
        origin: { kind: "remote", hostId: asHostId("gpu") },
      });
      expect(fileOf(null)).toEqual({
        path: "/a.png",
        origin: { kind: "unresolved", readHostId: asHostId("stage") },
      });
      for (const path of ["/a.avif", "/a.bmp", "/a.mp4", "/a.ts", "/png", "/.png"]) {
        const { openFilePreview, openMediaViewer } = open(path, "", handler);
        expect(openFilePreview).toHaveBeenCalledTimes(1);
        expect(openMediaViewer).not.toHaveBeenCalled();
      }
    }
  });

  it("opens zoomable and message images from the main pane and dialogs, and leaves linked ones to the link", () => {
    const zoomable = '<img src="/a.png" data-zoomable="true">';
    for (const handler of ["onMainClick", "onDialogClick"] as const) {
      expect(press(zoomable, "img", handler).openMediaViewer).toHaveBeenCalledTimes(1);
      expect(
        press('<p data-selectable="true"><img src="/a.png"></p>', "img", handler).openMediaViewer,
      ).toHaveBeenCalledTimes(1);
      expect(
        press(
          '<p data-selectable="true"><img src="/a.png" data-image-state="loading"></p>',
          "img",
          handler,
        ).openMediaViewer,
      ).not.toHaveBeenCalled();
      expect(
        press(
          '<p data-selectable="true"><img src="/a.png" data-image-state="error"></p>',
          "img",
          handler,
        ).openMediaViewer,
      ).not.toHaveBeenCalled();
      expect(
        press(
          '<button data-file-path="/a.png"><span data-image-state="error"><span>err</span></span></button>',
          "span span",
          handler,
        ).openMediaViewer,
      ).not.toHaveBeenCalled();
      expect(press('<img src="/a.png">', "img", handler).openMediaViewer).not.toHaveBeenCalled();
      expect(
        press(`<a href="https://example.com">${zoomable}</a>`, "img", handler).openMediaViewer,
      ).not.toHaveBeenCalled();
      const trigger = press(
        `<button type="button" data-zoom-trigger="true">${zoomable}</button>`,
        "button",
        handler,
      );
      expect(trigger.openMediaViewer).toHaveBeenCalledTimes(1);
      expect(must(trigger.openMediaViewer.mock.calls[0])[0].items[0].sourceEl).toBeInstanceOf(
        HTMLImageElement,
      );
    }
  });
});
