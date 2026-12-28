import { afterEach, describe, expect, it } from "vitest";
import { asHostId } from "../daemon/hostRef";
import { fileOriginFromDom, LOCAL_FILE_ORIGIN } from "./filePreview";
import { collectMediaViewerGallery, resolveZoomableMedia } from "./mediaViewerGallery";
import { must } from "../../test/assert";

afterEach(() => {
  document.body.replaceChildren();
});

function mountVideoTrigger(options: {
  hostAttr: string | null;
  src: string;
  path?: string;
  label?: string;
}) {
  const host = document.createElement("div");
  if (options.hostAttr !== null) host.setAttribute("data-host-id", options.hostAttr);
  const gallery = document.createElement("div");
  gallery.setAttribute("data-media-viewer-gallery", "");
  const btn = document.createElement("button");
  btn.type = "button";
  btn.dataset.mediaViewerVideoSrc = options.src;
  if (options.path) btn.dataset.mediaViewerVideoPath = options.path;
  if (options.label) btn.dataset.mediaViewerVideoLabel = options.label;
  gallery.append(btn);
  host.append(gallery);
  document.body.append(host);
  return btn;
}

describe("mediaViewerGallery video provenance", () => {
  it("attaches a local file target and allows /local-video only when data-host-id is explicitly empty", () => {
    const trigger = mountVideoTrigger({
      hostAttr: "",
      src: "/local-video?path=%2FUsers%2Fme%2Fclip.mp4",
      path: "/Users/me/clip.mp4",
      label: "clip.mp4",
    });

    expect(resolveZoomableMedia(trigger)).toBe(trigger);
    expect(collectMediaViewerGallery(trigger)).toEqual({
      items: [
        {
          kind: "video",
          src: "/local-video?path=%2FUsers%2Fme%2Fclip.mp4",
          alt: "clip.mp4",
          file: { path: "/Users/me/clip.mp4", origin: LOCAL_FILE_ORIGIN },
        },
      ],
      index: 0,
    });
  });

  it("blocks /local-video and omits local file targets for remote host scopes", () => {
    const localRoute = mountVideoTrigger({
      hostAttr: "srv_b",
      src: "/local-video?path=%2Fhome%2Fdev%2Fclip.mp4",
      path: "/home/dev/clip.mp4",
      label: "clip.mp4",
    });
    expect(resolveZoomableMedia(localRoute)).toBeNull();
    expect(collectMediaViewerGallery(localRoute)).toEqual({
      items: [{ kind: "video", src: "", alt: "clip.mp4" }],
      index: 0,
    });

    const external = mountVideoTrigger({
      hostAttr: "srv_b",
      src: "https://cdn.example.com/clip.mp4",
      path: "/home/dev/clip.mp4",
      label: "clip.mp4",
    });
    expect(resolveZoomableMedia(external)).toBe(external);
    expect(collectMediaViewerGallery(external)).toEqual({
      items: [{ kind: "video", src: "https://cdn.example.com/clip.mp4", alt: "clip.mp4" }],
      index: 0,
    });
  });

  it("never marks a video node without a data-host-id ancestor as local and blocks /local-video", () => {
    const localRoute = mountVideoTrigger({
      hostAttr: null,
      src: "/local-video?path=%2FUsers%2Fme%2Fclip.mp4",
      path: "/Users/me/clip.mp4",
      label: "clip.mp4",
    });
    expect(resolveZoomableMedia(localRoute)).toBeNull();
    expect(collectMediaViewerGallery(localRoute)).toEqual({
      items: [{ kind: "video", src: "", alt: "clip.mp4" }],
      index: 0,
    });

    const external = mountVideoTrigger({
      hostAttr: null,
      src: "https://cdn.example.com/clip.mp4",
      path: "/Users/me/clip.mp4",
      label: "clip.mp4",
    });
    expect(resolveZoomableMedia(external)).toBe(external);
    const gallery = collectMediaViewerGallery(external);
    expect(gallery).toEqual({
      items: [{ kind: "video", src: "https://cdn.example.com/clip.mp4", alt: "clip.mp4" }],
      index: 0,
    });
    expect(must(gallery.items[0]).file).toBeUndefined();
  });

  it("blocks same-origin absolute, protocol-relative, and relative /local-video URLs for remote and unresolved nodes", () => {
    const origin = window.location.origin;
    const host = window.location.host;
    const bypassUrls = [
      `${origin}/local-video?path=%2FUsers%2Fme%2Fclip.mp4`,
      `//${host}/local-video?path=%2FUsers%2Fme%2Fclip.mp4`,
      "./local-video?path=%2FUsers%2Fme%2Fclip.mp4",
      "local-video?path=%2FUsers%2Fme%2Fclip.mp4",
      "/nested/../local-video?path=%2FUsers%2Fme%2Fclip.mp4",
    ];
    for (const hostAttr of ["srv_b", null] as const) {
      for (const src of bypassUrls) {
        const trigger = mountVideoTrigger({
          hostAttr,
          src,
          path: "/Users/me/clip.mp4",
          label: "clip.mp4",
        });
        expect(resolveZoomableMedia(trigger)).toBeNull();
        expect(collectMediaViewerGallery(trigger)).toEqual({
          items: [{ kind: "video", src: "", alt: "clip.mp4" }],
          index: 0,
        });
      }
    }
  });

  it("resolves DOM data-host-id provenance into local, remote, and unresolved FileOrigin values", () => {
    const local = mountVideoTrigger({ hostAttr: "", src: "/local-video?path=%2Fa.mp4" });
    const remote = mountVideoTrigger({ hostAttr: "srv_b", src: "https://cdn.example.com/a.mp4" });
    const unresolved = mountVideoTrigger({ hostAttr: null, src: "https://cdn.example.com/a.mp4" });

    expect(fileOriginFromDom(local, "stage")).toEqual(LOCAL_FILE_ORIGIN);
    expect(fileOriginFromDom(remote, "stage")).toEqual({
      kind: "remote",
      hostId: asHostId("srv_b"),
    });
    expect(fileOriginFromDom(unresolved, "stage")).toEqual({
      kind: "unresolved",
      readHostId: asHostId("stage"),
    });
    expect(fileOriginFromDom(unresolved)).toEqual({ kind: "unresolved", readHostId: null });
  });
});
