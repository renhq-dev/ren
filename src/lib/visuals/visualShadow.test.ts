import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVisualDocs } from "./visualDocs";
import { must } from "../../test/assert";

interface Jsdom {
  window: Window & typeof globalThis;
}

const { JSDOM } = (await import("jsdom")) as {
  JSDOM: new (html: string, options: { url: string }) => Jsdom;
};

const openExternalUrl = vi.fn((_url: string) => true);
vi.mock("../links", () => ({ openExternalUrl: (url: string) => openExternalUrl(url) }));

const {
  analyzeVisual,
  detectVisualMode,
  mountVisualShadow,
  sanitizeVisual,
  shadowSelectionActive,
  verifyCss,
  visualPathOpens,
} = await import("./visualShadow");
const { safeImageSrc, safeLinkHref } = await import("./visualShadowPolicy");
const { stripVisualBridge } = await import("./visualBridge");

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const TOKEN = "fetch-token-1";
const BRIDGE = `<style id="ren-visual-fit">html,body{max-width:none!important}</style><script id="ren-visual-bridge">(function(){var T="${TOKEN}",CAP=4000;window.parent.postMessage({type:"ren-visual:ready",token:T},"*");})();</script>`;
const LINKS =
  '<script id="ren-visual-links">document.addEventListener("click",function(){});</script>';

let dom: Jsdom;
const parse = (html: string) => new dom.window.DOMParser().parseFromString(html, "text/html");
const served = (body: string, head = "") =>
  `<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1b1f22}</style>${LINKS}${head}</head><body>${body}${BRIDGE}</body></html>`;

const page = (body: string, head = "") => parse(stripVisualBridge(served(body, head), TOKEN) ?? "");

function render(body: string, head = "") {
  const visual = sanitizeVisual(page(body, head), dom.window.document);
  const holder = dom.window.document.createElement("div");
  holder.appendChild(visual.content.cloneNode(true));
  return { html: holder.innerHTML, css: visual.css, holder };
}

beforeEach(() => {
  dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
    url: "https://ren.test/?thread=t1",
  });
  openExternalUrl.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  dom.window.close();
});

describe("visual mode detection", () => {
  it("keeps sanitized peer fragments inline without allowing relative links in srcdoc", async () => {
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    vi.stubGlobal("document", dom.window.document);
    const docs = createVisualDocs(4, undefined, analyzeVisual);
    const remote = {
      hostId: "peer",
      readFile: async (_dir: string, name: string) => ({
        kind: "text",
        bytes: new TextEncoder().encode(
          `<!doctype html><body><a href="#notes">Notes</a>${name === "interactive.html" ? "<canvas></canvas>" : ""}</body>`,
        ),
      }),
    };
    const doc = await docs.fetchDoc("/chart.html", undefined, remote);
    expect(doc?.visual?.content.querySelector("a")?.getAttribute("href")).toBe("#notes");
    expect(doc?.template).toBeNull();
    await docs.fetchDoc("/interactive.html", undefined, remote);
    expect(docs.peek("/interactive.html", remote.hostId).kind).toBe("failed");
  });

  it("strips exactly the bridge the server injected for this fetch token", () => {
    const html = served("<p>hi</p>");
    const stripped = stripVisualBridge(html, TOKEN);
    expect(stripped).toBe(html.replace(BRIDGE, ""));
    expect(stripVisualBridge(html, "other-token")).toBeNull();
    expect(
      stripVisualBridge(html.replace("</body>", `<p>var T="${TOKEN}"</p></body>`), TOKEN),
    ).toBeNull();
    const forged = `<script id="ren-visual-bridge">evil()</script>${served("<p>x</p>")}`;
    expect(stripVisualBridge(forged, TOKEN)).toContain("evil()");
  });

  it("treats plain HTML, CSS, SVG, ren's link bootstrap, and data scripts as static", () => {
    expect(detectVisualMode(parse(served("<p>hi</p>")))).toBe("interactive");
    expect(detectVisualMode(page("<p>hi</p><svg><rect/></svg>"))).toBe("static");
    expect(
      detectVisualMode(
        page(
          '<script type="application/json">{"a":1}</script><script type=" APPLICATION/LD+JSON ">{}</script><details><summary>More</summary>x</details>',
        ),
      ),
    ).toBe("static");
  });

  it.each([
    ['<meta name="ren-visual-mode" content="interactive">', ""],
    ['<meta name=" REN-VISUAL-MODE " content=" Interactive ">', ""],
    ["", "<script>let x = 1</script>"],
    ["", '<script type="module">import x from "y"</script>'],
    ["", '<script type="text/javascript">1</script>'],
    ["", "<svg><script>alert(1)</script></svg>"],
    ["", '<button onclick="go()">Go</button>'],
    ["", '<svg onload="go()"></svg>'],
    ["", '<input oninput="calc()">'],
    ["", "<canvas width=10 height=10></canvas>"],
  ])("detects an interactive prototype from %s%s", (head, body) => {
    expect(detectVisualMode(page(body, head))).toBe("interactive");
  });

  it("classifies the served document after removing its bridge", () => {
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    vi.stubGlobal("document", dom.window.document);
    const analysis = analyzeVisual(served("<p>Static</p>"), TOKEN);
    expect(analysis.mode).toBe("static");
    expect(analysis.visual?.content.textContent).toBe("Static");
    expect(analyzeVisual(served("<canvas></canvas>"), TOKEN)).toEqual({
      mode: "interactive",
      visual: null,
    });
    expect(analyzeVisual(served("<p>x</p>"), "wrong-token")).toEqual({
      mode: "interactive",
      visual: null,
    });
  });
});

describe("visual Shadow DOM sanitizer", () => {
  it.each([
    "<script>alert(1)</script>",
    '<iframe src="https://evil.test" srcdoc="<script>alert(1)</script>"></iframe>',
    '<object data="x.swf"></object>',
    '<embed src="x.swf">',
    '<base href="https://evil.test/">',
    '<meta http-equiv="refresh" content="0;url=https://evil.test">',
    '<link rel="stylesheet" href="https://evil.test/x.css">',
    "<noscript><p>fallback</p></noscript>",
    "<template><script>alert(1)</script></template>",
    "<svg><script>alert(1)</script></svg>",
    '<svg><foreignObject><iframe src="https://evil.test"></iframe></foreignObject></svg>',
    "<canvas></canvas>",
    '<video src="x.mp4"></video>',
    '<math><annotation-xml encoding="text/html"><script>alert(1)</script></annotation-xml></math>',
  ])("removes the dangerous element in %s", (body) => {
    const { html } = render(`<p>ok</p>${body}`);
    expect(html).not.toMatch(
      /<(?:script|iframe|object|embed|base|meta|link|noscript|template|canvas|video|annotation-xml)\b/i,
    );
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain("evil.test");
  });

  it("strips every event handler, srcdoc, formaction, form action, autofocus, ping, target, and popover attribute", () => {
    const { html } = render(
      '<img src="' +
        PNG +
        '" onerror="alert(1)" srcset="https://evil.test/x.png 2x"><div onclick="x()" ONMOUSEOVER="y()" style="color:red">t</div>' +
        '<form action="/api/open-local" method="post"><input name="q" formaction="https://evil.test" autofocus><button formaction="/x" popovertarget="p">Go</button></form>' +
        '<a href="https://ok.test" ping="https://evil.test/ping" target="_top">x</a><div popover id="p">pop</div><svg onload="x()"><a xlink:href="javascript:alert(1)"><text>t</text></a></svg>',
    );
    expect(html).not.toMatch(/\son[a-z]+=/i);
    for (const banned of [
      "srcset",
      "formaction",
      "action=",
      "autofocus",
      "ping=",
      "target=",
      "popover",
      "<form",
      "javascript:",
    ]) {
      expect(html).not.toContain(banned);
    }
    expect(html).toContain(`<img src="${PNG}">`);
    expect(html).toContain('<div style="color:red">t</div>');
    expect(html).toContain('<input name="q">');
  });

  it.each([
    ['<a href="javascript:alert(1)">x</a>', null],
    ['<a href=" JaVaScRiPt:alert(1)">x</a>', null],
    ['<a href="java&#9;script:alert(1)">x</a>', null],
    ['<a href="data:text/html,<script>alert(1)</script>">x</a>', null],
    ['<a href="file:///etc/passwd">x</a>', null],
    ['<a href="vbscript:msgbox(1)">x</a>', null],
    ['<a href="/api/daemon">x</a>', null],
    ['<a href="//evil.test/x">x</a>', null],
    ['<a href="notes.html">x</a>', null],
    ['<a href="https://example.com/a b">x</a>', "https://example.com/a%20b"],
    ['<a href="http://example.com">x</a>', "http://example.com/"],
    ['<a href="mailto:hi@example.com">x</a>', "mailto:hi@example.com"],
    ['<a href="#notes">x</a>', "#notes"],
    ['<map name="m"><area href="javascript:alert(1)" alt="a"></map>', null],
  ])("allows only safe link targets in %s", (body, expected) => {
    const { holder } = render(body);
    const link = holder.querySelector("a, area");
    expect(link).not.toBeNull();
    expect(link?.getAttribute("href")).toBe(expected);
  });

  it.each([
    ["https://evil.test/x.png", null],
    ["http://evil.test/x.png", null],
    ["file:///tmp/x.png", null],
    ["/api/daemon", null],
    ["data:text/html;base64,PHNjcmlwdD4=", null],
    ["data:image/svg+xml,<svg onload=alert(1)>", null],
    ["data:image/png,rawbytes", null],
    [PNG, PNG],
    ["data:image/svg+xml;base64,PHN2Zz4=", "data:image/svg+xml;base64,PHN2Zz4="],
    ["data:image/avif;base64,AAAA", "data:image/avif;base64,AAAA"],
  ])("allows only base64 data images as <img src>: %s", (src, expected) => {
    const { holder } = render(`<img src="${src}" alt="a">`);
    expect(holder.querySelector("img")?.getAttribute("src") ?? null).toBe(expected);
    expect(safeImageSrc(src)).toBe(expected);
  });

  it("keeps SVG fragment references and rejects external ones", () => {
    const { holder } = render(
      '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient>' +
        '<marker id="arr" refX="7" refY="4" orient="auto"><path d="M0,1 L7,4 Z"/></marker></defs>' +
        '<rect id="a" fill="url(#g)" mask="url(https://evil.test/m.svg#m)" clip-path="\\75 rl(//evil.test/c)" marker-end="url(#arr)"/>' +
        '<use href="#a"/><use xlink:href="#a"/><use href="https://evil.test/sprite.svg#icon"/><use xlink:href="sprite.svg#i"/>' +
        `<image href="${PNG}"/><image href="https://evil.test/x.png"/><a href="javascript:alert(1)"><text>t</text></a>` +
        '<set attributeName="href" to="javascript:alert(1)"/><animate attributeName="xlink:href" values="javascript:alert(1)"/>' +
        '<animate attributeName="opacity" values="0;1" dur="1s"/></svg>',
    );
    const rect = holder.querySelector("rect");
    expect(rect?.getAttribute("fill")).toBe("url(#g)");
    expect(rect?.getAttribute("marker-end")).toBe("url(#arr)");
    expect(rect?.hasAttribute("mask")).toBe(false);
    expect(rect?.hasAttribute("clip-path")).toBe(false);
    const uses = Array.from(holder.querySelectorAll("use")).map(
      (use) =>
        use.getAttribute("href") ?? use.getAttributeNS("http://www.w3.org/1999/xlink", "href"),
    );
    expect(uses).toEqual(["#a", "#a", null, null]);
    expect(
      Array.from(holder.querySelectorAll("image")).map((image) => image.getAttribute("href")),
    ).toEqual([PNG, null]);
    expect(holder.querySelector("svg a")?.hasAttribute("href")).toBe(false);
    expect(holder.querySelector("set")).toBeNull();
    expect(
      Array.from(holder.querySelectorAll("animate")).map((el) => el.getAttribute("attributeName")),
    ).toEqual(["opacity"]);
    expect(holder.querySelector("svg")?.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(holder.querySelector("linearGradient")?.localName).toBe("linearGradient");
  });

  it("keeps pure CSS interactivity, tables, and MathML", () => {
    const { holder } = render(
      '<details open name="g"><summary>More</summary><p>Body</p></details><input type="checkbox" id="t" checked><label for="t">Toggle</label>' +
        '<table><tr><td colspan="2">x</td></tr></table><math><mfrac><mi>a</mi><mn>2</mn></mfrac></math><my-widget><b>kept</b></my-widget>',
    );
    expect(holder.querySelector("details")?.hasAttribute("open")).toBe(true);
    expect(holder.querySelector("input")?.getAttribute("type")).toBe("checkbox");
    expect(holder.querySelector("label")?.getAttribute("for")).toBe("t");
    expect(holder.querySelector("td")?.getAttribute("colspan")).toBe("2");
    expect(holder.querySelector("mfrac")?.namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");
    expect(holder.querySelector("my-widget")).toBeNull();
    expect(holder.querySelector("b")?.textContent).toBe("kept");
  });

  it("wraps the body in the visual root, keeps its class and style, and scopes every stylesheet", () => {
    const visual = sanitizeVisual(
      parse(
        '<!doctype html><html><head><style>:root{--accent:#82bfa8} html{background:var(--bg)} body{padding:16px} .body-text{color:red} @import "x.css";</style><link rel="stylesheet" href="https://evil.test/x.css"></head>' +
          '<body class="wide" id="main" style="color:red;background:url(https://evil.test/bg.png)"><p class="body-text">x</p><svg><style>.n{fill:url(https://evil.test/p)}</style></svg></body></html>',
      ),
      dom.window.document,
    );
    const root = visual.content.firstElementChild as HTMLElement;
    expect(root.className).toBe("ren-visual-root wide");
    expect(root.hasAttribute("id")).toBe(false);
    expect(root.getAttribute("style")).toBe("color:red");
    expect(visual.css).toBe(
      [
        ":host{--accent:#82bfa8}",
        ":host{background:var(--bg)}",
        ".ren-visual-root{padding:16px}",
        ".body-text{color:red}",
        ".n{}",
      ].join("\n"),
    );
    expect(root.querySelector("style")).toBeNull();
  });
});

describe("visual stylesheet conditions and verification", () => {
  it("keeps a stylesheet's media condition instead of applying it everywhere", () => {
    const { css } = render(
      "<p>Visible</p>",
      '<style media="print">body{display:none}</style><style media="(max-width: 480px)">p{color:red}</style><style media="all">p{margin:0}</style>',
    );
    expect(css).toContain("@media print{.ren-visual-root{display:none}}");
    expect(css).toContain("@container (max-width: 480px){p{color:red}}");
    expect(css).toContain("p{margin:0}");
    expect(css).not.toMatch(/^\.ren-visual-root\{display:none\}/m);
  });

  it("checks parsed declarations, so a string that mentions @import or url( keeps the sheet", () => {
    vi.stubGlobal("CSSStyleSheet", dom.window.CSSStyleSheet);
    expect(verifyCss('p::before{content:"@import"}')).toBe(true);
    expect(verifyCss('p::before{content:"@import url(x) image-set("}')).toBe(true);
    expect(verifyCss('p{background:url("https://evil.test/x.png")}')).toBe(false);
    expect(verifyCss('p{background:image-set("#a" 1x)}')).toBe(false);
    expect(verifyCss("p{background:url(https://evil.test/x.png)}")).toBe(false);
    expect(verifyCss("@media screen{p{background:url(#grad)}}")).toBe(true);
    expect(verifyCss("@media screen{p{background:url(https://evil.test/x.png)}}")).toBe(false);
    const { css } = render("<p>CSS</p>", '<style>p::before{content:"@import"}</style>');
    expect(css).toContain(":host{--bg:#1b1f22}");
    expect(css).toContain("p::before");
  });

  it("drops only the sheet that fails verification and keeps the theme", () => {
    vi.stubGlobal("CSSStyleSheet", dom.window.CSSStyleSheet);
    const { css } = render("<p>x</p>", "<style>p{color:red}</style>");
    expect(css).toContain(":host{--bg:#1b1f22}");
    expect(css).toContain("p{color:red}");
  });

  it("never treats inherited object keys as allowlisted elements", () => {
    const { html } = render(
      '<constructor foo="hi">X</constructor><toString title="t">Y</toString>',
    );
    expect(html).toBe('<div class="ren-visual-root">XY</div>');
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    vi.stubGlobal("document", dom.window.document);
    expect(analyzeVisual(served('<constructor foo="hi">X</constructor>'), TOKEN).mode).toBe(
      "static",
    );
  });
});

describe("visual Shadow DOM mount", () => {
  function mount(body: string, onAddDraft?: (text: string) => void) {
    const doc = dom.window.document;
    const visual = sanitizeVisual(page(body), doc);
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const unmount = mountVisualShadow(host, visual, onAddDraft ? { onAddDraft } : undefined);
    return { doc, host, root: host.shadowRoot!, unmount };
  }

  it("renders into an isolated open shadow root with no iframe and no light DOM leakage", () => {
    const { doc, host, root, unmount } = mount("<p class=body-text>Static</p>");
    expect(root.querySelector(".ren-visual-root p")?.textContent).toBe("Static");
    expect(root.querySelectorAll("style")).toHaveLength(2);
    expect(root.querySelector("style")?.textContent).toContain(":host{all:initial");
    expect(doc.querySelectorAll("iframe, .ren-visual-root, style")).toHaveLength(0);
    expect(host.children).toHaveLength(0);
    unmount();
    expect(root.childNodes).toHaveLength(0);
  });

  it("opens external links through ren, scrolls fragments inside the root, and never navigates the app", () => {
    const { doc, root } = mount(
      '<a id="out" href="https://example.com/x">out</a><a id="frag" href="#notes">notes</a><h2 id="notes">Notes</h2><a id="mail" href="mailto:a@b.test">mail</a>',
    );
    const notes = root.getElementById("notes")!;
    const scroll = vi.fn();
    notes.scrollIntoView = scroll;

    const out = new dom.window.MouseEvent("click", {
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    root.getElementById("out")!.dispatchEvent(out);
    expect(out.defaultPrevented).toBe(true);
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/x");

    const frag = new dom.window.MouseEvent("click", {
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    root.getElementById("frag")!.dispatchEvent(frag);
    expect(frag.defaultPrevented).toBe(true);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect(doc.location.hash).toBe("");

    const mail = new dom.window.MouseEvent("click", {
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    root.getElementById("mail")!.dispatchEvent(mail);
    expect(mail.defaultPrevented).toBe(false);
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
  });

  it("lets taps on inner controls stay in the visual while plain areas open it", () => {
    const { host, root } = mount(
      "<details><summary>More</summary><p>Body</p></details><p id=plain>Plain</p>",
    );
    const card = host.parentElement!;
    const path = (el: Element) => {
      const nodes: EventTarget[] = [];
      for (
        let node: Node | null = el;
        node;
        node = node instanceof dom.window.ShadowRoot ? node.host : node.parentNode
      )
        nodes.push(node);
      return nodes;
    };
    expect(visualPathOpens(path(root.querySelector("summary")!), card)).toBe(false);
    expect(visualPathOpens(path(root.querySelector("details p")!), card)).toBe(false);
    expect(visualPathOpens(path(root.getElementById("plain")!), card)).toBe(true);
    expect(shadowSelectionActive(host)).toBe(false);
  });

  it("refuses unsafe link helpers on their own", () => {
    expect(safeLinkHref("java\nscript:alert(1)")).toBeNull();
    expect(safeLinkHref("HTTPS://Example.com")).toBe("https://example.com/");
  });

  it("exposes a focusable region on overflowing static visual roots and clears it when they fit", () => {
    let roCb: (() => void) | null = null;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCb = cb;
        }
        observe() {}
        disconnect() {
          disconnect();
        }
      },
    );
    const { root, unmount } = mount('<div style="width:900px">Wide chart</div>');
    const visualRoot = root.querySelector<HTMLElement>(".ren-visual-root")!;
    const clientWidth = 400;
    let scrollWidth = 900;
    Object.defineProperty(visualRoot, "clientWidth", {
      configurable: true,
      get: () => clientWidth,
    });
    Object.defineProperty(visualRoot, "scrollWidth", {
      configurable: true,
      get: () => scrollWidth,
    });

    roCb!();
    expect([
      visualRoot.getAttribute("tabindex"),
      visualRoot.getAttribute("role"),
      visualRoot.getAttribute("aria-label"),
    ]).toEqual(["0", "region", "Scrollable visual"]);

    scrollWidth = 400;
    roCb!();
    expect([
      visualRoot.getAttribute("tabindex"),
      visualRoot.getAttribute("role"),
      visualRoot.getAttribute("aria-label"),
    ]).toEqual([null, null, null]);

    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("makes nested horizontal scrollers focusable and preserves authored role and aria-label when resizing", () => {
    let roCb: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCb = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { root } = mount(
      '<div id="wrap" style="overflow-x:auto"><div style="width:900px">Wide table</div></div>',
    );
    const visualRoot = root.querySelector<HTMLElement>(".ren-visual-root")!;
    visualRoot.setAttribute("role", "figure");
    visualRoot.setAttribute("aria-label", "Latency chart");
    const wrap = root.getElementById("wrap")!;

    let rootScroll = 400;
    let wrapScroll = 900;
    Object.defineProperty(visualRoot, "clientWidth", { configurable: true, get: () => 400 });
    Object.defineProperty(visualRoot, "scrollWidth", { configurable: true, get: () => rootScroll });
    Object.defineProperty(wrap, "clientWidth", { configurable: true, get: () => 400 });
    Object.defineProperty(wrap, "scrollWidth", { configurable: true, get: () => wrapScroll });

    roCb!();
    expect([
      wrap.getAttribute("tabindex"),
      wrap.getAttribute("role"),
      wrap.getAttribute("aria-label"),
    ]).toEqual(["0", "region", "Scrollable visual"]);
    expect([
      visualRoot.getAttribute("tabindex"),
      visualRoot.getAttribute("role"),
      visualRoot.getAttribute("aria-label"),
    ]).toEqual([null, "figure", "Latency chart"]);

    rootScroll = 800;
    wrapScroll = 400;
    roCb!();
    expect([
      visualRoot.getAttribute("tabindex"),
      visualRoot.getAttribute("role"),
      visualRoot.getAttribute("aria-label"),
    ]).toEqual(["0", "figure", "Latency chart"]);
    expect([
      wrap.getAttribute("tabindex"),
      wrap.getAttribute("role"),
      wrap.getAttribute("aria-label"),
    ]).toEqual([null, null, null]);

    rootScroll = 400;
    roCb!();
    expect([
      visualRoot.getAttribute("tabindex"),
      visualRoot.getAttribute("role"),
      visualRoot.getAttribute("aria-label"),
    ]).toEqual([null, "figure", "Latency chart"]);
  });

  it("adapts #ren-visual-theme variables in Black mode, preserves author overrides, ignores unthemed visuals, and switches live", async () => {
    const doc = dom.window.document;
    doc.documentElement.dataset.surface = "amoled";
    doc.documentElement.style.setProperty("--bg-raised", "#0f1217");
    doc.documentElement.style.setProperty("--bg-group-card", "#151920");
    doc.documentElement.style.setProperty("--bg-control", "#1b2028");
    const themed = sanitizeVisual(
      page("<p>Card</p>", "<style>:root{--bg:#201a16}.box{background:var(--surface)}</style>"),
      doc,
    );
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const unmount = mountVisualShadow(host, themed);
    const sheet = host.shadowRoot!.querySelectorAll("style")[1];
    expect(host.shadowRoot!.querySelectorAll("style")).toHaveLength(2);
    const cssText = must(sheet).textContent ?? "";
    const themeIdx = cssText.indexOf(":host{--bg:#1b1f22}");
    const blackIdx = cssText.indexOf(
      ":host{--bg:#0f1217;--surface:#151920;--surface-subtle:#1b2028;}",
    );
    const authorIdx = cssText.indexOf(":host{--bg:#201a16}");
    expect(themeIdx).toBeGreaterThanOrEqual(0);
    expect(blackIdx).toBeGreaterThan(themeIdx);
    expect(authorIdx).toBeGreaterThan(blackIdx);

    delete doc.documentElement.dataset.surface;
    await Promise.resolve();
    expect(must(sheet).textContent).not.toContain("--bg:#0f1217");
    expect(must(sheet).textContent).toContain(":host{--bg:#1b1f22}");
    expect(must(sheet).textContent).toContain(":host{--bg:#201a16}");

    doc.documentElement.dataset.surface = "amoled";
    await Promise.resolve();
    expect(must(sheet).textContent).toContain("--bg:#0f1217");
    unmount();

    const unthemedDoc = parse(
      "<!DOCTYPE html><html><head><style>:root{--bg:#112233}</style></head><body><p>Raw</p></body></html>",
    );
    const unthemedHost = doc.createElement("div");
    doc.body.appendChild(unthemedHost);
    const unmountUnthemed = mountVisualShadow(unthemedHost, sanitizeVisual(unthemedDoc, doc));
    expect(must(unthemedHost.shadowRoot?.querySelectorAll("style")[1]).textContent).toBe(
      ":host{--bg:#112233}",
    );
    unmountUnthemed();
  });

  it("handles overflowing non-HTML MathML descendants without throwing when style is absent", () => {
    let roCb: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCb = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { root } = mount("<math><mi>x</mi></math>");
    const mathEl = root.querySelector("math")!;
    Object.defineProperty(mathEl, "clientWidth", { configurable: true, get: () => 100 });
    Object.defineProperty(mathEl, "scrollWidth", { configurable: true, get: () => 250 });
    expect(() => roCb!()).not.toThrow();
  });

  it("re-sanitizes modified #ren-visual-theme styles and flags foreign-content SMIL vectors as interactive", () => {
    const doc = dom.window.document;
    const clean = sanitizeVisual(page("<p>A</p>"), doc);
    expect(clean.css).toContain(":host{--bg:#1b1f22}");

    const hostile = parse(
      '<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1b1f22} .x{background:url(https://evil.test/x.png)}</style></head><body><p>B</p></body></html>',
    );
    const sanitizedHostile = sanitizeVisual(hostile, doc);
    expect(sanitizedHostile.css).toContain(":host{--bg:#1b1f22}");
    expect(sanitizedHostile.css).not.toContain("evil.test");

    expect(
      detectVisualMode(
        parse(
          '<math><title><svg><set attributeName="onmouseover" to="javascript:alert(1)"/></svg></title></math>',
        ),
      ),
    ).toBe("interactive");
    expect(
      detectVisualMode(
        parse('<math><title><svg><set attributeName="opacity" to="1"/></svg></title></math>'),
      ),
    ).toBe("static");
  });

  it("dispatches trusted [data-ren-draft] clicks in static Shadow DOM and rejects untrusted, disabled, or blank buttons", () => {
    const onAddDraft = vi.fn();
    let shadowClickListener: ((event: Event) => void) | null = null;
    const origAdd = dom.window.ShadowRoot.prototype.addEventListener;
    const addSpy = vi
      .spyOn(dom.window.ShadowRoot.prototype, "addEventListener")
      .mockImplementation(function (this: ShadowRoot, type, listener, options) {
        if (type === "click" && typeof listener === "function") {
          shadowClickListener = listener;
        }
        return origAdd.call(this, type, listener, options);
      });
    try {
      const { root, host, unmount } = mount(
        [
          '<button id="ok" type="button" data-ren-draft="Use Balanced\u0007\n\tstep 2"><span>Use Balanced</span></button>',
          '<button id="dis" type="button" disabled data-ren-draft="No">Disabled</button>',
          '<button id="aria" type="button" aria-disabled="true" data-ren-draft="No">Aria disabled</button>',
          '<fieldset disabled><button id="fs" type="button" data-ren-draft="No">Fieldset disabled</button></fieldset>',
          '<button id="empty" type="button" data-ren-draft="   ">Empty</button>',
          '<div id="custom" data-ren-draft="Custom">Custom</div>',
        ].join(""),
        onAddDraft,
      );

      const pathToRoot = (el: Element): EventTarget[] => {
        const out: EventTarget[] = [];
        let cur: Node | null = el;
        while (cur) {
          out.push(cur);
          if (cur === root) break;
          cur = cur.parentNode;
        }
        out.push(host);
        return out;
      };

      const fireTrusted = (el: Element, button = 0) => {
        const preventDefault = vi.fn();
        shadowClickListener!({
          isTrusted: true,
          button,
          defaultPrevented: false,
          composedPath: () => pathToRoot(el),
          preventDefault,
        } as unknown as Event);
        return preventDefault;
      };

      const okBtn = root.getElementById("ok")!;
      const okSpan = okBtn.querySelector("span")!;
      expect(visualPathOpens([okSpan, okBtn, root, host], host)).toBe(false);
      expect(visualPathOpens([root.getElementById("custom")!, root, host], host)).toBe(false);

      const synthetic = new dom.window.MouseEvent("click", {
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      okSpan.dispatchEvent(synthetic);
      expect(synthetic.defaultPrevented).toBe(false);
      expect(onAddDraft).not.toHaveBeenCalled();

      expect(fireTrusted(okSpan, 2)).not.toHaveBeenCalled();
      expect(onAddDraft).not.toHaveBeenCalled();

      for (const id of ["dis", "aria", "fs", "empty"]) {
        expect(fireTrusted(root.getElementById(id)!), id).not.toHaveBeenCalled();
      }
      expect(onAddDraft).not.toHaveBeenCalled();

      expect(fireTrusted(okSpan)).toHaveBeenCalledTimes(1);
      expect(onAddDraft).toHaveBeenCalledTimes(1);
      expect(onAddDraft).toHaveBeenCalledWith("Use Balanced\n\tstep 2");
      unmount();
    } finally {
      addSpy.mockRestore();
    }
  });

  it("excludes clipped roots and inline scrolling overridden by computed styles from the resize cache", () => {
    const observed: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(el: Element) {
          observed.push(el);
        }
        disconnect() {}
      },
    );
    vi.spyOn(dom.window, "getComputedStyle").mockImplementation((el) => {
      const style = dom.window.document.createElement("div").style;
      style.overflowX = el.id === "visible" ? "auto" : "hidden";
      return style;
    });
    const { root, unmount } = mount(
      '<div id="hidden" style="overflow-x:auto">Clipped</div><div id="visible" style="overflow-x:auto">Visible</div>',
    );
    expect(observed).toEqual([root.getElementById("visible")]);
    unmount();
  });

  it("skips non-HTML nodes on mount, avoids getComputedStyle during resize, and batches reads before writes", () => {
    let roCb: (() => void) | null = null;
    const observed: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCb = cb;
        }
        observe(el: Element) {
          observed.push(el);
        }
        disconnect() {}
      },
    );

    const csEls: Element[] = [];
    const origCs = dom.window.getComputedStyle.bind(dom.window);
    const csSpy = vi.spyOn(dom.window, "getComputedStyle").mockImplementation((el, pseudo) => {
      csEls.push(el);
      if (el.id === "a" || el.id === "b") {
        return { overflowX: "auto" } as CSSStyleDeclaration;
      }
      return origCs(el, pseudo);
    });

    const rects = Array.from(
      { length: 40 },
      (_, i) => `<rect x="${i}" y="0" width="10" height="10"/>`,
    ).join("");
    const doc = dom.window.document;
    const visual = sanitizeVisual(
      page(
        `<div id="a">Wide A</div><div id="b">Wide B</div><svg>${rects}</svg><math><mi>x</mi></math>`,
        "<style>#a,#b{overflow-x:auto}</style>",
      ),
      doc,
    );
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const unmount = mountVisualShadow(host, visual);
    const root = host.shadowRoot!;
    const visualRoot = root.querySelector<HTMLElement>(".ren-visual-root")!;
    const a = root.getElementById("a")!;
    const b = root.getElementById("b")!;

    expect(csEls.every((el) => el.namespaceURI === "http://www.w3.org/1999/xhtml")).toBe(true);
    expect(observed).toEqual([visualRoot, a, b]);

    csSpy.mockClear();
    const ops: string[] = [];
    let aScroll = 800;
    let bScroll = 900;
    for (const [name, el, getScroll] of [
      ["root", visualRoot, () => 400],
      ["a", a, () => aScroll],
      ["b", b, () => bScroll],
    ] as const) {
      Object.defineProperty(el, "clientWidth", {
        configurable: true,
        get: () => {
          ops.push(`read:${name}`);
          return 400;
        },
      });
      Object.defineProperty(el, "scrollWidth", {
        configurable: true,
        get: () => {
          ops.push(`read:${name}`);
          return getScroll();
        },
      });
      const origSetAttr = el.setAttribute.bind(el);
      el.setAttribute = (attr: string, value: string) => {
        ops.push(`write:${name}:${attr}`);
        origSetAttr(attr, value);
      };
    }

    roCb!();
    expect(csSpy).toHaveBeenCalledTimes(0);
    expect(a.getAttribute("data-ren-scroll-region")).toBe("true");
    expect(b.getAttribute("data-ren-scroll-region")).toBe("true");
    const firstWrite = ops.findIndex((op) => op.startsWith("write:"));
    const lastRead = ops.findLastIndex((op) => op.startsWith("read:"));
    expect(firstWrite).toBeGreaterThan(lastRead);

    aScroll = 400;
    bScroll = 400;
    roCb!();
    expect(csSpy).toHaveBeenCalledTimes(0);
    expect(a.getAttribute("data-ren-scroll-region")).toBeNull();
    expect(b.getAttribute("data-ren-scroll-region")).toBeNull();
    unmount();
  });

  it("refreshes scrollable candidates when a details disclosure toggles", () => {
    const observed: Element[] = [];
    const unobserved: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(el: Element) {
          observed.push(el);
        }
        unobserve(el: Element) {
          unobserved.push(el);
        }
        disconnect() {}
      },
    );

    const origCs = dom.window.getComputedStyle.bind(dom.window);
    let detailsOpen = false;
    vi.spyOn(dom.window, "getComputedStyle").mockImplementation((el, pseudo) => {
      if (el.id === "inner") {
        return { overflowX: detailsOpen ? "auto" : "visible" } as CSSStyleDeclaration;
      }
      return origCs(el, pseudo);
    });

    const doc = dom.window.document;
    const visual = sanitizeVisual(
      page(
        '<details id="d"><summary>Table</summary><div id="inner">Wide</div></details>',
        "<style>details[open] #inner{overflow-x:auto}</style>",
      ),
      doc,
    );
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const unmount = mountVisualShadow(host, visual);
    const root = host.shadowRoot!;
    const details = root.getElementById("d")!;
    const inner = root.getElementById("inner")!;
    Object.defineProperty(inner, "clientWidth", { configurable: true, get: () => 300 });
    Object.defineProperty(inner, "scrollWidth", { configurable: true, get: () => 700 });

    expect(observed).not.toContain(inner);
    expect(inner.getAttribute("data-ren-scroll-region")).toBeNull();

    detailsOpen = true;
    details.setAttribute("open", "");
    details.dispatchEvent(new dom.window.Event("toggle"));
    expect(observed).toContain(inner);
    expect(inner.getAttribute("data-ren-scroll-region")).toBe("true");
    expect(inner.getAttribute("tabindex")).toBe("0");

    detailsOpen = false;
    details.removeAttribute("open");
    details.dispatchEvent(new dom.window.Event("toggle"));
    expect(unobserved).toContain(inner);
    expect(inner.getAttribute("data-ren-scroll-region")).toBeNull();
    expect(inner.getAttribute("tabindex")).toBeNull();
    unmount();
  });

  it("parses themed visuals once through visualDocs while preserving forged-bridge, head-handler, and rawtext defenses", async () => {
    vi.stubGlobal("DOMParser", dom.window.DOMParser);
    vi.stubGlobal("document", dom.window.document);
    const parseSpy = vi.spyOn(dom.window.DOMParser.prototype, "parseFromString");
    const csp =
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'";

    const loadDoc = async (raw: string) => {
      parseSpy.mockClear();
      const request = vi.fn(async (url: string) => {
        const token = new URL(url, "http://ren.test").searchParams.get("token") ?? "";
        const bridge = `<style id="ren-visual-fit">html,body{max-width:none!important}</style><script id="ren-visual-bridge">(function(){var T="${token}";})();</script>`;
        return {
          ok: true,
          headers: new Headers({ "Content-Security-Policy": csp }),
          text: async () =>
            raw.includes("</body>")
              ? raw.replace("</body>", `${bridge}</body>`)
              : `${raw}${bridge}`,
        };
      });
      const docs = createVisualDocs(4, request, analyzeVisual);
      const entry = await docs.fetchDoc("/v/chart.html");
      return { entry, parseCalls: parseSpy.mock.calls.length };
    };

    const themed = await loadDoc(
      '<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1b1f22}</style></head><body><p>Chart</p></body></html>',
    );
    expect(themed.parseCalls).toBe(1);
    expect(themed.entry?.mode).toBe("static");
    expect(themed.entry?.visual?.content.textContent).toBe("Chart");
    expect(themed.entry?.template?.themeStyleEnd).toBeGreaterThan(0);

    const forged = await loadDoc(
      '<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1b1f22}</style></head><body><script id="ren-visual-bridge">evil()</script><p>x</p></body></html>',
    );
    expect(forged.entry?.mode).toBe("interactive");
    expect(forged.entry?.visual).toBeNull();

    const headHandler = await loadDoc(
      '<!DOCTYPE html><html><head onload="alert(1)"><style id="ren-visual-theme">:root{--bg:#1b1f22}</style></head><body><p>x</p></body></html>',
    );
    expect(headHandler.entry?.mode).toBe("interactive");
    expect(headHandler.entry?.visual).toBeNull();

    const unclosedTextarea = await loadDoc(
      '<!DOCTYPE html><html><head><style id="ren-visual-theme">:root{--bg:#1b1f22}</style></head><body><textarea>hello',
    );
    expect(unclosedTextarea.entry?.mode).toBe("static");
    expect(unclosedTextarea.entry?.visual?.content.querySelector("textarea")?.textContent).toBe(
      "hello",
    );
  });

  it("tracks conditional container-query overflow targets across both breakpoint directions without full-tree style scans", () => {
    let roCb: (() => void) | null = null;
    const observed: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCb = cb;
        }
        observe(el: Element) {
          observed.push(el);
        }
        disconnect() {}
      },
    );

    let narrow = false;
    const csEls: Element[] = [];
    const origCs = dom.window.getComputedStyle.bind(dom.window);
    const csSpy = vi.spyOn(dom.window, "getComputedStyle").mockImplementation((el, pseudo) => {
      csEls.push(el);
      if (el.id === "wrap") {
        return { overflowX: narrow ? "auto" : "visible" } as CSSStyleDeclaration;
      }
      return origCs(el, pseudo);
    });

    const doc = dom.window.document;
    const visual = sanitizeVisual(
      page(
        '<div id="wrap"><div style="width:600px">Wide</div></div><div id="plain">Plain</div><svg><rect width="10" height="10"/></svg>',
        "<style>@media (max-width: 480px){#wrap{overflow-x:auto}}</style>",
      ),
      doc,
    );
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const unmount = mountVisualShadow(host, visual);
    const root = host.shadowRoot!;
    const wrap = root.getElementById("wrap")!;
    Object.defineProperty(wrap, "clientWidth", { configurable: true, get: () => 360 });
    Object.defineProperty(wrap, "scrollWidth", { configurable: true, get: () => 600 });

    expect(observed).toContain(wrap);
    expect(observed).toContain(host);
    expect(wrap.getAttribute("data-ren-scroll-region")).toBeNull();

    csEls.length = 0;
    csSpy.mockClear();
    narrow = true;
    roCb!();
    expect(csEls).toEqual([wrap]);
    expect([
      wrap.getAttribute("tabindex"),
      wrap.getAttribute("role"),
      wrap.getAttribute("aria-label"),
      wrap.getAttribute("data-ren-scroll-region"),
    ]).toEqual(["0", "region", "Scrollable visual", "true"]);

    csEls.length = 0;
    narrow = false;
    roCb!();
    expect(csEls).toEqual([wrap]);
    expect([
      wrap.getAttribute("tabindex"),
      wrap.getAttribute("role"),
      wrap.getAttribute("aria-label"),
      wrap.getAttribute("data-ren-scroll-region"),
    ]).toEqual([null, null, null, null]);
    unmount();
  });

  it("checks computed overflowX on mount for inline overflow-y and custom-property overflow without stylesheets", () => {
    let roCb: (() => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCb = cb;
        }
        observe() {}
        disconnect() {}
      },
    );

    const origCs = dom.window.getComputedStyle.bind(dom.window);
    const csSpy = vi.spyOn(dom.window, "getComputedStyle").mockImplementation((el, pseudo) => {
      if (el.id === "clip-y" || el.id === "var-x") {
        return { overflowX: "auto" } as CSSStyleDeclaration;
      }
      return origCs(el, pseudo);
    });

    const doc = dom.window.document;
    const raw = parse(
      '<!DOCTYPE html><html><body><div id="clip-y" style="overflow-y:hidden"><div style="width:600px">Y</div></div><div id="var-x" style="--mode:auto;overflow-x:var(--mode)"><div style="width:600px">V</div></div><div id="plain" style="color:red">P</div></body></html>',
    );
    const visual = sanitizeVisual(raw, doc);
    expect(visual.css).toBe("");
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const unmount = mountVisualShadow(host, visual);
    const root = host.shadowRoot!;
    const clipY = root.getElementById("clip-y")!;
    const varX = root.getElementById("var-x")!;
    for (const el of [clipY, varX]) {
      Object.defineProperty(el, "clientWidth", { configurable: true, get: () => 360 });
      Object.defineProperty(el, "scrollWidth", { configurable: true, get: () => 600 });
    }

    csSpy.mockClear();
    roCb!();
    expect(csSpy).toHaveBeenCalledTimes(0);
    for (const el of [clipY, varX]) {
      expect([
        el.getAttribute("tabindex"),
        el.getAttribute("role"),
        el.getAttribute("aria-label"),
        el.getAttribute("data-ren-scroll-region"),
      ]).toEqual(["0", "region", "Scrollable visual", "true"]);
    }
    unmount();
  });

  it("tracks stylesheet and inline inherited overflow descendants of conditional overflow ancestors", () => {
    let roCb: (() => void) | null = null;
    const observed: Element[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          roCb = cb;
        }
        observe(el: Element) {
          observed.push(el);
        }
        disconnect() {}
      },
    );

    let narrow = false;
    const csEls: Element[] = [];
    const origCs = dom.window.getComputedStyle.bind(dom.window);
    vi.spyOn(dom.window, "getComputedStyle").mockImplementation((el, pseudo) => {
      csEls.push(el);
      if (el.id === "panel" || el.id === "css-inherit" || el.id === "inline-inherit") {
        return { overflowX: narrow ? "auto" : "visible" } as CSSStyleDeclaration;
      }
      return origCs(el, pseudo);
    });

    const doc = dom.window.document;
    const visual = sanitizeVisual(
      page(
        '<div id="panel" class="panel"><div id="css-inherit" class="wrap"><div style="width:600px">A</div></div><div id="inline-inherit" style="overflow-x:inherit"><div style="width:600px">B</div></div></div><div id="plain">P</div>',
        "<style>.wrap{overflow-x:inherit} @media (max-width: 480px){.panel{overflow-x:auto}}</style>",
      ),
      doc,
    );
    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const unmount = mountVisualShadow(host, visual);
    const root = host.shadowRoot!;
    const cssInherit = root.getElementById("css-inherit")!;
    const inlineInherit = root.getElementById("inline-inherit")!;
    for (const el of [cssInherit, inlineInherit]) {
      Object.defineProperty(el, "clientWidth", { configurable: true, get: () => 360 });
      Object.defineProperty(el, "scrollWidth", { configurable: true, get: () => 600 });
    }

    expect(observed).toContain(cssInherit);
    expect(observed).toContain(inlineInherit);
    expect(cssInherit.getAttribute("data-ren-scroll-region")).toBeNull();
    expect(inlineInherit.getAttribute("data-ren-scroll-region")).toBeNull();

    csEls.length = 0;
    narrow = true;
    roCb!();
    expect(csEls).toEqual([cssInherit, inlineInherit]);
    for (const el of [cssInherit, inlineInherit]) {
      expect([
        el.getAttribute("tabindex"),
        el.getAttribute("role"),
        el.getAttribute("aria-label"),
        el.getAttribute("data-ren-scroll-region"),
      ]).toEqual(["0", "region", "Scrollable visual", "true"]);
    }

    csEls.length = 0;
    narrow = false;
    roCb!();
    expect(csEls).toEqual([cssInherit, inlineInherit]);
    for (const el of [cssInherit, inlineInherit]) {
      expect([
        el.getAttribute("tabindex"),
        el.getAttribute("role"),
        el.getAttribute("aria-label"),
        el.getAttribute("data-ren-scroll-region"),
      ]).toEqual([null, null, null, null]);
    }
    unmount();
  });
});
