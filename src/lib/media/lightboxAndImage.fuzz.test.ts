import { afterEach, describe, expect, it, vi } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng";
import { stripImageRetryParam } from "../platform/edgeContract";
import {
  isLocalImageUrl,
  isLocalVideoUrl,
  resolveImageSrc,
  withImageRetryParam,
  withLightboxImageParam,
} from "./imageLoad";
import {
  carouselBoundaryVelocity,
  carouselOffset,
  carouselStride,
  containRect,
  dismissDragPose,
  fallbackDismissRect,
  flightFrameFromValues,
  flightImgLayerPose,
  gestureOnDrag,
  gestureOnPointerDown,
  hasClipInset,
  insetClip,
  invertCarouselOffset,
  isRectVisible,
  lightboxWheel,
  planCarouselSnap,
  poseToSpringRect,
  poseTransform,
  rectFromValues,
  shouldDismissLightboxDrag,
  sourceFitOf,
  sourceSpringRect,
  springRectToPose,
  swipeDismissPose,
  swipeProgress,
  targetSpringRect,
  transformSpringRect,
  visibleSlideIndices,
  type Rect,
  type Size,
} from "./lightboxGeometry";
import {
  clampPan,
  clampScale,
  elasticPan,
  elasticScale,
  panByKey,
  pinchZoomElastic,
  pinchZoomFromStart,
  planPanRelease,
  settleView,
} from "./zoom";

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`lightboxAndImage fuzz invariant failed (${context}): ${detail}`);
  }
}

const DEGENERATE_DIMS = [
  0,
  -0,
  -1,
  -100,
  -1e6,
  0.0001,
  0.5,
  1,
  1.5,
  37.25,
  100,
  100_000,
  1e12,
  1e-308,
  1e308,
  -1e308,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
] as const;

function pickDim(rng: SeededPrng): number {
  if (rng.bool(0.7)) return rng.pick(DEGENERATE_DIMS);
  return (rng.bool(0.25) ? -1 : 1) * rng.next() * 10 ** (rng.int(7) - 2);
}

function assertFiniteRect(rect: Rect, ctx: string): void {
  assertInvariant(
    Number.isFinite(rect.left) &&
      Number.isFinite(rect.top) &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height),
    ctx,
    `non-finite Rect: ${JSON.stringify(rect)}`,
  );
  assertInvariant(
    rect.width >= 0 && rect.height >= 0,
    ctx,
    `negative Rect dimensions: ${JSON.stringify(rect)}`,
  );
}

function assertFiniteSpringRect(
  r: { x: number; y: number; w: number; h: number; radius: number },
  ctx: string,
): void {
  assertInvariant(
    Number.isFinite(r.x) &&
      Number.isFinite(r.y) &&
      Number.isFinite(r.w) &&
      Number.isFinite(r.h) &&
      Number.isFinite(r.radius),
    ctx,
    `non-finite SpringRect: ${JSON.stringify(r)}`,
  );
  assertInvariant(
    r.w >= 0 && r.h >= 0 && r.radius >= 0,
    ctx,
    `negative SpringRect fields: ${JSON.stringify(r)}`,
  );
}

function assertFinitePan(p: { x: number; y: number; scale: number }, ctx: string): void {
  assertInvariant(
    Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.scale) && p.scale >= 0,
    ctx,
    `invalid PanState: ${JSON.stringify(p)}`,
  );
}

describe("lightboxGeometry and zoom numerical fuzz", () => {
  it("never throws or produces NaN, Infinity, or negative dimensions across degenerate/extreme geometry inputs", async () => {
    const objectFits = ["cover", "contain", "scale-down", "fill", "none", "", "CONTAIN", "weird"];
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Escape", ""];

    let checked = 0;

    await runSeeded("lightboxGeometry", 0x1164_0001, (rng) => {
      const explicitPairs: Array<[Size, Rect]> = [
        [
          { width: 0, height: 0 },
          { left: 0, top: 0, width: 0, height: 0 },
        ],
        [
          { width: 0, height: 100 },
          { left: 0, top: 0, width: 100, height: 100 },
        ],
        [
          { width: 100, height: 0 },
          { left: 0, top: 0, width: 100, height: 100 },
        ],
        [
          { width: 1, height: 100_000 },
          { left: 0, top: 0, width: 1440, height: 900 },
        ],
        [
          { width: 100_000, height: 1 },
          { left: 0, top: 0, width: 390, height: 844 },
        ],
        [
          { width: Number.NaN, height: 100 },
          { left: Number.NaN, top: 0, width: -50, height: Number.POSITIVE_INFINITY },
        ],
        [
          { width: Number.POSITIVE_INFINITY, height: 100 },
          { left: 0, top: 0, width: 100, height: 100 },
        ],
        [
          { width: 1e-308, height: 1e-308 },
          { left: 0, top: 0, width: 100, height: 100 },
        ],
      ];

      for (const [idx, [natural, box]] of explicitPairs.entries()) {
        for (const upscale of [false, true]) {
          assertFiniteRect(
            containRect(natural, box, upscale),
            `explicit=${idx} upscale=${upscale}`,
          );
        }
      }

      for (let i = 0; i < 500; i++) {
        checked++;
        const natural: Size = { width: pickDim(rng), height: pickDim(rng) };
        const box: Rect = {
          left: pickDim(rng),
          top: pickDim(rng),
          width: pickDim(rng),
          height: pickDim(rng),
        };
        const viewport: Size = { width: pickDim(rng), height: pickDim(rng) };
        const upscale = rng.bool(0.5);
        const fit = sourceFitOf(rng.pick(objectFits));
        const radius = pickDim(rng);
        const ctx = `case=${i} nat=${JSON.stringify(natural)} box=${JSON.stringify(box)}`;

        assertInvariant(fit === "cover" || fit === "contain", ctx, `unexpected sourceFit=${fit}`);

        const contained = containRect(natural, box, upscale);
        assertFiniteRect(contained, `${ctx} containRect`);

        const visible = isRectVisible(box, viewport);
        assertInvariant(typeof visible === "boolean", ctx, "isRectVisible non-boolean");

        const sRect = sourceSpringRect({ rect: box, fit, radius }, natural);
        assertFiniteSpringRect(sRect, `${ctx} sourceSpringRect`);

        const tRect = targetSpringRect(contained, radius);
        assertFiniteSpringRect(tRect, `${ctx} targetSpringRect`);

        const pose = { scale: pickDim(rng), x: pickDim(rng), y: pickDim(rng) };
        const basePose = { scale: pickDim(rng), x: pickDim(rng), y: pickDim(rng) };
        const pRect = poseToSpringRect(pose, box, radius);
        assertFiniteSpringRect(pRect, `${ctx} poseToSpringRect`);

        const xformRect = transformSpringRect(sRect, basePose, pose);
        assertFiniteSpringRect(xformRect, `${ctx} transformSpringRect`);

        const fPose = springRectToPose(sRect, box);
        assertFinitePan(fPose, `${ctx} springRectToPose`);
        assertInvariant(
          Number.isFinite(fPose.insetX) &&
            Number.isFinite(fPose.insetY) &&
            Number.isFinite(fPose.radius) &&
            fPose.insetX >= 0 &&
            fPose.insetY >= 0 &&
            fPose.radius >= 0,
          ctx,
          `invalid FlightPose: ${JSON.stringify(fPose)}`,
        );

        const fb = fallbackDismissRect(sRect, pickDim(rng));
        assertFiniteSpringRect(fb, `${ctx} fallbackDismissRect`);

        const tStr = poseTransform(pose);
        const cStr = insetClip(fPose.insetX, fPose.insetY, fPose.radius);
        assertInvariant(
          !tStr.includes("NaN") && !tStr.includes("Infinity"),
          ctx,
          `bad poseTransform: ${tStr}`,
        );
        assertInvariant(
          !cStr.includes("NaN") && !cStr.includes("Infinity"),
          ctx,
          `bad insetClip: ${cStr}`,
        );
        hasClipInset(fPose);

        const dy = pickDim(rng);
        const dx = pickDim(rng);
        const height = pickDim(rng);
        const prog = swipeProgress(dy, height);
        assertInvariant(
          Number.isFinite(prog) && prog >= 0 && prog <= 1,
          ctx,
          `bad swipeProgress=${prog}`,
        );

        const grab = { pose, anchorX: pickDim(rng), anchorY: pickDim(rng) };
        assertFinitePan(swipeDismissPose(grab, dx, dy, height), `${ctx} swipeDismissPose`);
        const dragRes = dismissDragPose(grab, dx, dy, height, pickDim(rng));
        assertFinitePan(dragRes.pose, `${ctx} dismissDragPose`);
        assertInvariant(
          Number.isFinite(dragRes.scrim) && dragRes.scrim >= 0 && dragRes.scrim <= 1,
          ctx,
          `bad scrim=${dragRes.scrim}`,
        );

        shouldDismissLightboxDrag(dy, pickDim(rng), height);

        const stride = carouselStride(box.width);
        assertInvariant(Number.isFinite(stride) && stride > 0, ctx, `bad stride=${stride}`);
        const count = pickDim(rng);
        const index = pickDim(rng);
        const cOff = carouselOffset(dx, index, count, stride);
        assertInvariant(Number.isFinite(cOff), ctx, `bad carouselOffset=${cOff}`);
        const invOff = invertCarouselOffset(cOff, index, count, stride);
        assertInvariant(Number.isFinite(invOff), ctx, `bad invertCarouselOffset=${invOff}`);
        const bVel = carouselBoundaryVelocity(dx, pickDim(rng), index, count, stride);
        assertInvariant(Number.isFinite(bVel), ctx, `bad carouselBoundaryVelocity=${bVel}`);
        const snap = planCarouselSnap(dx, pickDim(rng), stride, index, count);
        assertInvariant(snap === -1 || snap === 0 || snap === 1, ctx, `bad snap=${snap}`);
        const slides = visibleSlideIndices(index, count);
        assertInvariant(
          slides.length <= 3 && slides.every((n) => Number.isInteger(n) && n >= 0),
          ctx,
          `bad visibleSlideIndices=${JSON.stringify(slides)}`,
        );

        const values = Array.from({ length: 7 }, () => pickDim(rng));
        assertFiniteSpringRect(rectFromValues(values), `${ctx} rectFromValues`);
        const frame = flightFrameFromValues(values, box, rng.bool(0.5));
        assertFinitePan(frame.pose, `${ctx} flightFrameFromValues`);
        assertInvariant(
          Number.isFinite(frame.scrim) &&
            frame.scrim >= 0 &&
            frame.scrim <= 1 &&
            Number.isFinite(frame.opacity) &&
            frame.opacity >= 0 &&
            frame.opacity <= 1,
          ctx,
          `bad flightFrame=${JSON.stringify(frame)}`,
        );
        const layerPose = flightImgLayerPose(values, box, rng.bool(0.5));
        for (const [k, v] of Object.entries(layerPose)) {
          assertInvariant(
            !v.includes("NaN") && !v.includes("Infinity"),
            ctx,
            `bad flightImgLayerPose.${k}=${v}`,
          );
        }

        gestureOnPointerDown(rng.int(4), "pending", rng.bool(0.5));
        gestureOnDrag("pending", {
          dx,
          dy,
          zoomed: rng.bool(0.5),
          revealed: rng.bool(0.5),
          hasMultiple: rng.bool(0.5),
        });

        const vp = {
          vw: pickDim(rng),
          vh: pickDim(rng),
          cw: pickDim(rng),
          ch: pickDim(rng),
        };
        const scale = clampScale(pickDim(rng));
        assertInvariant(
          Number.isFinite(scale) && scale >= 1 && scale <= 5,
          ctx,
          `bad clampScale=${scale}`,
        );
        const cp = clampPan(dx, dy, pickDim(rng), vp.vw, vp.vh, vp.cw, vp.ch);
        assertInvariant(
          Number.isFinite(cp.x) && Number.isFinite(cp.y),
          ctx,
          `bad clampPan=${JSON.stringify(cp)}`,
        );
        const ep = elasticPan(dx, dy, pickDim(rng), vp);
        assertInvariant(
          Number.isFinite(ep.x) && Number.isFinite(ep.y),
          ctx,
          `bad elasticPan=${JSON.stringify(ep)}`,
        );
        const es = elasticScale(pickDim(rng));
        assertInvariant(Number.isFinite(es) && es > 0, ctx, `bad elasticScale=${es}`);
        assertFinitePan(
          pinchZoomFromStart(
            pose,
            dx,
            dy,
            pickDim(rng),
            pickDim(rng),
            pickDim(rng),
            vp.vw,
            vp.vh,
            vp.cw,
            vp.ch,
          ),
          `${ctx} pinchZoomFromStart`,
        );
        assertFinitePan(
          pinchZoomElastic(pose, dx, dy, pickDim(rng), pickDim(rng), pickDim(rng), vp),
          `${ctx} pinchZoomElastic`,
        );
        assertFinitePan(settleView(pose, vp), `${ctx} settleView`);
        const keyed = panByKey(pose, rng.pick(keys), vp);
        if (keyed) assertFinitePan(keyed, `${ctx} panByKey`);
        const rel = planPanRelease(
          { x: dx, y: dy },
          { x: pickDim(rng), y: pickDim(rng) },
          pickDim(rng),
          vp,
          0.1,
        );
        if (rel.kind === "coast") {
          assertInvariant(
            Number.isFinite(rel.vx) && Number.isFinite(rel.vy),
            ctx,
            `non-finite planPanRelease coast: ${JSON.stringify(rel)}`,
          );
        }
        const wheel = lightboxWheel(
          {
            deltaX: dx,
            deltaY: dy,
            deltaMode: rng.pick([0, 1, 2]),
            ctrlKey: rng.bool(0.5),
            metaKey: rng.bool(0.3),
          },
          rng.bool(0.5),
          rng.bool(0.8),
        );
        if (wheel.kind === "pinch" || wheel.kind === "step") {
          assertInvariant(
            Number.isFinite(wheel.factor) && wheel.factor > 0,
            ctx,
            `bad wheel factor=${wheel.factor}`,
          );
        } else if (wheel.kind === "pan") {
          assertInvariant(
            Number.isFinite(wheel.dx) && Number.isFinite(wheel.dy),
            ctx,
            `bad wheel pan=${JSON.stringify(wheel)}`,
          );
        }
      }
    });
    expect(checked).toBe(500);
  });
});

describe("imageLoad URL rewriting and safety fuzz", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fuzzes resolveImageSrc, retry/lightbox params, and local media classifiers across adversarial URLs", async () => {
    const origin = "https://ren.local:5173";
    vi.stubGlobal("window", { location: { origin, href: `${origin}/` } });
    const safeRemoteUrls = [
      "https://cdn.example.com/a.png",
      "https://cdn.example.com/img%201.png?sig=abc&r=1#top",
      "https://images.example.org/api/thumbnail/11.png?width=360#top",
      "http://images.example.org/pic.webp?w=800#frag",
      "data:image/png;base64,iVBORw0KGgo=",
      "data:image/webp;base64,UklGRh4=",
      "blob:https://ren.local:5173/1234-5678",
    ];
    const dangerousInputs = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "  javascript:alert(1) ",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "vbscript:msgbox(1)",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "data:text/html,<script>alert(1)</script>",
      "/api/daemon",
      "/api/restart",
      "/%61pi/daemon",
      "\\api\\daemon",
      "/local-video?path=%2Ftmp%2Fa.mp4",
      "/local-visual?path=%2Ftmp%2Fa.html",
      "C:\\Users\\me\\shot.png",
      "file://evil.example.com/share/a.png",
      "/tmp/a%00.png",
      "/Users/me/a\0b.png",
      "https://example.com/a\nb.png",
      "/tmp/\ud800.png",
      "file:///tmp/\ud800.png",
    ];
    const localPaths = [
      "/Users/dev/my shot #1.png",
      "/home/alice/dir%20a/photo.webp",
      "/tmp/screenshot.png",
      "file:///Users/dev/pic%201.png#frag",
      "file://localhost/tmp/pic.png?foo=bar#L10",
      "sandbox:/tmp/out.png",
    ];
    const localMediaCandidates = [
      "/local-image?path=%2Ftmp%2Fshot.png",
      "/local-image?path=%2Ftmp%2Fmy%20pic.png&_r=1#section",
      "/local-image?path=%2Ftmp%2Fa.png&_r=1&_r=2&view=thumb#top",
      `${origin}/local-image?path=%2Ftmp%2Fshot.png&_r=3#frag`,
      `//ren.local:5173/local-image?path=%2Ftmp%2Fshot.png#h`,
      "./local-image?path=%2Ftmp%2Fshot.png",
      "/local-video?path=%2Ftmp%2Fclip.mp4#t=1",
      `${origin}/local-video?path=%2Ftmp%2Fclip.mp4`,
      "https://evil.example.com/local-image?path=%2Ftmp%2Fa.png&_r=keep#h",
      "https://evil.example.com/local-video?path=%2Ftmp%2Fa.mp4",
      "\\\\evil.example.com/local-image?path=%2Ftmp%2Fa.png",
      "/\\evil.example.com/local-image?path=%2Ftmp%2Fa.png",
      "",
      "   ",
    ];
    const adversarialFragments = [
      "",
      "#frag",
      "#a?b=c",
      "?path=%2Ftmp%2Fa.png",
      "&_r=1",
      "&_r=2&_r=3",
      "&view=lightbox",
      " ",
      "%20",
      "%23",
      "%00",
      "\\",
      "javascript:",
      "data:",
      "blob:",
      "file://",
      "C:\\Users\\a.png",
      "../local-image",
      "/local-image",
      "/local-video",
      "\ud800",
      "\udfff",
    ];

    await runSeeded("imageLoad-urls", 0x1164_0002, (rng) => {
      for (const safe of safeRemoteUrls) {
        expect(resolveImageSrc(safe, false)).toBe(safe);
        expect(resolveImageSrc(safe, true)).toBe(safe);
        expect(isLocalImageUrl(safe, origin)).toBe(false);
        expect(isLocalVideoUrl(safe, origin)).toBe(false);
        expect(withImageRetryParam(safe, 2, origin)).toBe(safe);
        expect(withLightboxImageParam(safe, origin)).toBe(safe);
      }

      for (const danger of dangerousInputs) {
        expect(resolveImageSrc(danger, false), `local danger=${JSON.stringify(danger)}`).toBe("");
        expect(resolveImageSrc(danger, true), `remote danger=${JSON.stringify(danger)}`).toBe("");
      }

      for (const local of localPaths) {
        const localResolved = resolveImageSrc(local, false);
        assertInvariant(
          localResolved.startsWith("/local-image?path="),
          `local=${local}`,
          `expected /local-image?path=..., got ${localResolved}`,
        );
        expect(resolveImageSrc(local, true), `remote blocked local=${local}`).toBe("");
        expect(resolveImageSrc(`  ${local}  `, true), `remote blocked padded=${local}`).toBe("");
      }

      for (let i = 0; i < 400; i++) {
        let candidate: string;
        if (i < localMediaCandidates.length) {
          candidate = localMediaCandidates[i]!;
        } else if (rng.bool(0.35)) {
          const base = rng.pick(localMediaCandidates);
          candidate = `${base}${rng.pick(adversarialFragments)}`;
        } else {
          const parts = 1 + rng.int(5);
          candidate = "";
          for (let j = 0; j < parts; j++) candidate += rng.pick(adversarialFragments);
        }
        const originChoice = rng.bool(0.7)
          ? origin
          : rng.pick(["__undef__", null, "null", "not-a-url"]);
        const usedOrigin = originChoice === "__undef__" ? undefined : originChoice;
        const attempt = rng.pick([
          0,
          -1,
          1,
          2,
          5,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
        ]);
        const ctx = `case=${i} url=${JSON.stringify(candidate)} origin=${String(usedOrigin)} attempt=${attempt}`;

        const isImg = isLocalImageUrl(candidate, usedOrigin);
        const isVid = isLocalVideoUrl(candidate, usedOrigin);
        assertInvariant(
          !(isImg && isVid),
          ctx,
          "URL classified as both local image and local video",
        );

        const rLocal = resolveImageSrc(candidate, false);
        const rRemote = resolveImageSrc(candidate, true);
        for (const resolved of [rLocal, rRemote]) {
          assertInvariant(
            !/^\s*(?:javascript|vbscript):/i.test(resolved),
            ctx,
            `dangerous scheme survived resolveImageSrc: ${resolved}`,
          );
          assertInvariant(
            !/^\s*data:(?:image\/svg|text\/html)/i.test(resolved),
            ctx,
            `unsafe data URI survived resolveImageSrc: ${resolved}`,
          );
        }
        if (rRemote) {
          assertInvariant(
            !isLocalImageUrl(rRemote, origin),
            ctx,
            `remote resolveImageSrc leaked local-image URL: ${rRemote}`,
          );
        }

        const retried = withImageRetryParam(candidate, attempt, usedOrigin);
        const lightbox = withLightboxImageParam(candidate, usedOrigin);

        assertInvariant(
          !retried.includes("_r=NaN") && !retried.includes("_r=Infinity"),
          ctx,
          `non-finite retry param injected: ${retried}`,
        );

        if (!isImg) {
          assertInvariant(
            retried === candidate && lightbox === candidate,
            ctx,
            `non-local URL was mutated: retried=${retried} lightbox=${lightbox}`,
          );
        } else {
          const lightboxAgain = withLightboxImageParam(lightbox, usedOrigin);
          assertInvariant(
            lightboxAgain === lightbox,
            ctx,
            `withLightboxImageParam not idempotent: ${lightbox} -> ${lightboxAgain}`,
          );

          const r1 = withImageRetryParam(candidate, 1, usedOrigin);
          const r2 = withImageRetryParam(r1, 2, usedOrigin);
          const r3 = withImageRetryParam(r2, 3, usedOrigin);
          const parsedR3 = new URL(r3, `${origin}/`);
          assertInvariant(
            parsedR3.searchParams.getAll("_r").length === 1 &&
              parsedR3.searchParams.get("_r") === "3",
            ctx,
            `duplicate or wrong _r params in ${r3}`,
          );

          const originalParsed = new URL(candidate.trim(), `${origin}/`);
          assertInvariant(
            parsedR3.searchParams.get("path") === originalParsed.searchParams.get("path") &&
              parsedR3.hash === originalParsed.hash,
            ctx,
            `path or hash corrupted: before=${candidate} after=${r3}`,
          );

          const stripped = stripImageRetryParam(r3, usedOrigin);
          const parsedStripped = new URL(stripped, `${origin}/`);
          assertInvariant(
            !parsedStripped.searchParams.has("_r") &&
              parsedStripped.searchParams.get("path") === originalParsed.searchParams.get("path") &&
              parsedStripped.hash === originalParsed.hash,
            ctx,
            `stripImageRetryParam corrupted URL: ${stripped}`,
          );
        }
      }
    });
  });

  it("pins regressions for non-finite retry attempt, degenerate containRect, and unsafe image URLs", () => {
    const appOrigin = "https://ren.local:5173";
    vi.stubGlobal("window", { location: { origin: appOrigin, href: `${appOrigin}/` } });
    const local = "/local-image?path=%2Ftmp%2Fshot.png#top";
    expect(withImageRetryParam(local, Number.NaN)).toBe(local);
    expect(withImageRetryParam(local, Number.POSITIVE_INFINITY)).toBe(local);
    expect(withImageRetryParam(local, -3)).toBe(local);
    expect(resolveImageSrc("javascript:alert(1)")).toBe("");
    expect(resolveImageSrc("data:image/svg+xml,<svg onload=alert(1)>")).toBe("");
    expect(resolveImageSrc("  /Users/me/secret.png", true)).toBe("");
    expect(resolveImageSrc("  /etc/passwd", true)).toBe("");
    expect(resolveImageSrc(`${appOrigin}/api/daemon`, false)).toBe("");
    expect(resolveImageSrc(`${appOrigin}/local-image?path=%2Ftmp%2Fa.png`, true)).toBe("");
    expect(
      resolveImageSrc("https://images.example.org/api/thumbnail/11.png?width=360#top", false),
    ).toBe("https://images.example.org/api/thumbnail/11.png?width=360#top");
    expect(
      resolveImageSrc("https://images.example.org/api/thumbnail/11.png?width=360#top", true),
    ).toBe("https://images.example.org/api/thumbnail/11.png?width=360#top");
    expect(resolveImageSrc("/tmp/\ud800.png")).toBe("");
    expect(resolveImageSrc("file:///tmp/\ud800.png")).toBe("");

    expect(
      planPanRelease(
        { x: 0, y: 0 },
        { x: Number.POSITIVE_INFINITY, y: Number.NaN },
        2,
        { vw: 800, vh: 600, cw: 800, ch: 600 },
        0.1,
      ),
    ).toEqual({ kind: "rest" });
    expect(
      planPanRelease(
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        Number.NaN,
        { vw: 800, vh: 600, cw: 800, ch: 600 },
        0.1,
      ),
    ).toEqual({ kind: "settle" });

    expect(
      containRect(
        { width: Number.POSITIVE_INFINITY, height: 100 },
        { left: 0, top: 0, width: 100, height: 100 },
        false,
      ),
    ).toEqual({ left: 0, top: 0, width: 100, height: 100 });
    expect(
      containRect(
        { width: 100, height: 100 },
        { left: 10, top: 20, width: -100, height: 200 },
        false,
      ),
    ).toEqual({ left: 10, top: 120, width: 0, height: 0 });
    expect(visibleSlideIndices(Number.NaN, 3)).toEqual([0, 1]);
    expect(
      settleView({ scale: Number.NaN, x: 10, y: 20 }, { vw: 800, vh: 600, cw: 800, ch: 600 }),
    ).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
    expect(elasticScale(-1e308)).toBeGreaterThan(0);
    expect(Number.isFinite(elasticScale(-1e308))).toBe(true);
  });
});
