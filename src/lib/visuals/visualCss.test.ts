import { describe, expect, it } from "vitest";
import {
  collectConditionalOverflowRules,
  cssValueIsSafe,
  sanitizeInlineStyle,
  sanitizeStylesheet,
} from "./visualCss";
import { isSafeCssUrl } from "./visualCssPolicy";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("visual stylesheet sanitizer", () => {
  it("scopes :root, html, and body to the shadow host and root without touching look-alike classes", () => {
    const css = sanitizeStylesheet(
      ":root{--bg:#1b1f22} html{background:var(--bg)} body{max-width:640px;margin:0 auto} .body-text{color:red} .html-view>p{color:blue} #body{color:green}",
    );
    expect(css.split("\n")).toEqual([
      ":host{--bg:#1b1f22}",
      ":host{background:var(--bg)}",
      ".ren-visual-root{max-width:640px;margin:0 auto}",
      ".body-text{color:red}",
      ".html-view>p{color:blue}",
      "#body{color:green}",
    ]);
  });

  it("rewrites compound, descendant, and nested root selectors", () => {
    expect(sanitizeStylesheet(":where(html){user-select:none}")).toBe(
      ":where(:host){user-select:none}",
    );
    expect(sanitizeStylesheet("html body .x, html.dark .y, :root:hover{color:red}")).toBe(
      ":host .ren-visual-root .x, :host(.dark) .y, :host(:hover){color:red}",
    );
    expect(sanitizeStylesheet('html::before{content:"x"}')).toBe(':host::before{content:"x"}');
    expect(sanitizeStylesheet("body.wide > p, :not(body) {color:red}")).toBe(
      ".ren-visual-root.wide > p, :not(.ren-visual-root){color:red}",
    );
    expect(sanitizeStylesheet(".a{color:red;body &{color:blue}}")).toBe(
      ".a{color:red;.ren-visual-root &{color:blue}}",
    );
    expect(sanitizeStylesheet("body{color:red}", false)).toBe("body{color:red}");
  });

  it("drops @import, @namespace, @page, and every other unlisted at-rule", () => {
    expect(
      sanitizeStylesheet(
        '@import url("https://evil.test/x.css"); @import "x.css"; @\\69mport "y.css"; @namespace svg url(x); @page{margin:0} @property --x{syntax:"*"} .a{color:red}',
      ),
    ).toBe(".a{color:red}");
  });

  it.each([
    ".a{background:url(javascript:alert(1))}",
    ".a{background:url('https://evil.test/x.png')}",
    ".a{background:url(/api/daemon)}",
    ".a{background:url(data:text/html;base64,PHNjcmlwdD4=)}",
    ".a{background:\\75 rl(https://evil.test/x.png)}",
    ".a{background:u\\72l(/api/x)}",
    ".a{background:URL(https://evil.test)}",
    ".a{background:url(/*c*/https://evil.test)}",
    '.a{background:url("java\\73 cript:alert(1)")}',
    '.a{background:image-set("x.png" 1x)}',
    ".a{background:-webkit-image-set(url(x.png) 1x)}",
    ".a{background:-webkit-cross-fade(url(a.png), url(b.png), 50%)}",
    ".a{--x:url(https://evil.test/x.png)}",
    ".a{cursor:url(https://evil.test/c.cur), auto}",
    ".a{behavior:url(x.htc)}",
    ".a{-moz-binding:url(x.xml#y)}",
    '.a{background:src("x.png")}',
  ])("removes the unsafe declaration in %s", (css) => {
    expect(sanitizeStylesheet(css)).toBe(".a{}");
  });

  it("keeps fragment references and inline data images", () => {
    expect(sanitizeStylesheet(`.a{background:url(${PNG})}`)).toBe(`.a{background:url("${PNG}")}`);
    expect(sanitizeStylesheet(".a{fill:url(#grad);clip-path:url('#clip');mask:url( #m )}")).toBe(
      '.a{fill:url("#grad");clip-path:url("#clip");mask:url("#m")}',
    );
    expect(sanitizeStylesheet(".a{background:url(data:image/svg+xml;utf8,%3Csvg%3E)}")).toBe(
      '.a{background:url("data:image/svg+xml;utf8,%3Csvg%3E")}',
    );
  });

  it("keeps @font-face only when every source is an inline font", () => {
    expect(
      sanitizeStylesheet("@font-face{font-family:X;src:url(https://fonts.test/x.woff2)}"),
    ).toBe("");
    expect(sanitizeStylesheet("@font-face{font-family:X;src:local(Inter),url(/f.woff2)}")).toBe("");
    expect(sanitizeStylesheet("@font-face{font-family:Y;src:url(data:font/woff2;base64,AA)}")).toBe(
      '@font-face{font-family:Y;src:url("data:font/woff2;base64,AA")}',
    );
  });

  it("follows the figure's own width by turning width-only media queries into container queries", () => {
    expect(sanitizeStylesheet("@media (max-width: 480px){body{padding:8px}}")).toBe(
      "@container (max-width: 480px){.ren-visual-root{padding:8px}}",
    );
    expect(
      sanitizeStylesheet("@media screen and (min-width:481px){.m{display:none!important}}"),
    ).toBe("@container (min-width:481px){.m{display:none!important}}");
    expect(sanitizeStylesheet("@media (prefers-reduced-motion: reduce){*{animation:none}}")).toBe(
      "@media (prefers-reduced-motion: reduce){*{animation:none}}",
    );
    expect(sanitizeStylesheet("@media print, (max-width:2px){a{color:red}}")).toBe(
      "@media print, (max-width:2px){a{color:red}}",
    );
  });

  it("keeps keyframes, supports, layers, and nested rules", () => {
    expect(
      sanitizeStylesheet(
        "@keyframes spin{from{transform:rotate(0)}to{transform:rotate(1turn)}} @supports (display:grid){.g{display:grid}} @layer base;",
      ).split("\n"),
    ).toEqual([
      "@keyframes spin{from{transform:rotate(0)}to{transform:rotate(1turn)}}",
      "@supports (display:grid){.g{display:grid}}",
      "@layer base;",
    ]);
    expect(sanitizeStylesheet("@supports (background:url(https://x.test)){.g{color:red}}")).toBe(
      "",
    );
    expect(sanitizeStylesheet(".a{color:red;&:hover{color:blue}}")).toBe(
      ".a{color:red;&:hover{color:blue}}",
    );
  });

  it("re-serializes tokens so comments and escapes can't merge into new ones", () => {
    expect(sanitizeStylesheet(".a/**/b{color:red}")).toBe(".a/**/b{color:red}");
    expect(sanitizeStylesheet(".u{width:1\\65 3px}")).toBe(".u{width:1\\65 3px}");
    expect(sanitizeStylesheet('.q{content:"a\\"b\\\\"}')).toBe('.q{content:"a\\"b\\\\"}');
    expect(sanitizeStylesheet('.a{content:"</style><script>alert(1)</script>"}')).toBe(
      '.a{content:"</style><script>alert(1)</script>"}',
    );
    expect(sanitizeStylesheet('.a{color:red}\n.b{color:"unterminated\n}')).toBe(
      ".a{color:red}\n.b{}",
    );
  });

  it("sanitizes inline styles as declaration lists without nested rules", () => {
    expect(
      sanitizeInlineStyle("color:red; background:url(https://x.test); width:10px; --a:url(#x)"),
    ).toBe('color:red;width:10px;--a:url("#x")');
    expect(sanitizeInlineStyle("color:red; a{color:blue}")).toBe("color:red");
    expect(sanitizeInlineStyle("background:\\75 rl(//evil.test/x.png)")).toBe("");
  });

  it("checks SVG presentation values for fragment-only references", () => {
    expect(cssValueIsSafe("url(#g)")).toBe(true);
    expect(cssValueIsSafe("url(https://evil.test/m.svg#m)")).toBe(false);
    expect(cssValueIsSafe("\\75 rl(https://evil.test/x)")).toBe(false);
    expect(cssValueIsSafe(`url(${PNG})`)).toBe(false);
    expect(isSafeCssUrl(" \t#x", "fragment")).toBe(true);
    expect(isSafeCssUrl("data:font/woff2;base64,AA", "image")).toBe(false);
  });

  it("extracts selectors for conditional overflow rules, inherited descendants, and conditional custom properties", () => {
    expect(
      collectConditionalOverflowRules(
        sanitizeStylesheet(
          ".wrap{overflow-x:inherit} @media (max-width: 480px){.grid{display:block}}",
        ),
      ),
    ).toEqual({ selectors: [], hasConditionalOverflow: false, hasConditionalVar: false });

    expect(
      collectConditionalOverflowRules(
        sanitizeStylesheet(
          "@media (max-width: 480px){.wrap{overflow-x:auto}} .card{@container (max-width: 480px){overflow-y:hidden}}",
        ),
      ),
    ).toEqual({
      selectors: [".wrap", ".card"],
      hasConditionalOverflow: true,
      hasConditionalVar: false,
    });

    expect(
      collectConditionalOverflowRules(
        sanitizeStylesheet(
          ".wrap{overflow-x:inherit} @media (max-width: 480px){.panel{overflow-x:auto}}",
        ),
      ),
    ).toEqual({
      selectors: [".panel", ".wrap"],
      hasConditionalOverflow: true,
      hasConditionalVar: false,
    });

    expect(
      collectConditionalOverflowRules(
        sanitizeStylesheet(
          ".var-wrap{overflow-x:var(--mode)} @media (max-width: 480px){:root{--mode:auto}}",
        ),
      ),
    ).toEqual({
      selectors: [".var-wrap"],
      hasConditionalOverflow: true,
      hasConditionalVar: true,
    });
  });
});
