import { expect, it } from "vitest";
import { runSeeded } from "../../test/prng";
import { asHostId } from "../daemon/hostRef";
import { fileOriginFromContentHost, toLocalFileRef } from "./filePreview";
import { imageFileGallery } from "./mediaViewerGallery";
import { extractLocalMediaPath } from "./remoteMedia";

it("keeps decoded attachment paths and their host together through the viewer", () =>
  runSeeded("media", 0x1a56, (rng) => {
    for (let i = 0; i < 160; i++) {
      const name =
        Array.from({ length: 6 }, () =>
          rng.pick(["?", "#", "%xx", "%2f", "🦊", " ", "__proto__", "\0"]),
        ).join("") + ".png";
      const path = "/tmp/" + name;
      const encoded = "/tmp/" + encodeURIComponent(name);
      expect(extractLocalMediaPath("file://" + encoded + "#L10")).toBe(path);
      expect(
        extractLocalMediaPath(
          rng.pick(["https://cdn.test", "file://other", "//cdn.test", "blob:https://cdn.test"]) +
            encoded,
        ),
      ).toBeNull();
      expect(extractLocalMediaPath("file:///tmp/%ZZ" + name.split(/[?#]/)[0])).toMatch(
        /^\/tmp\/%ZZ/,
      );
      const host = rng.pick(["", "srv_build", "__proto__", "constructor"]);
      const origin = fileOriginFromContentHost(host ? asHostId(host) : null);
      const gallery = imageFileGallery({ path, origin });
      expect(gallery.items[gallery.index]).toMatchObject({ alt: name, file: { path, origin } });
      expect(toLocalFileRef({ path, origin })).toEqual(host ? null : { path, origin });
    }
  }));
