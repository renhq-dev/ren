const colors = ["color-mix", "hsl", "hsla", "oklch", "oklab", "lab", "lch", "hwb", "color"];
const ordinary = "/^(?!(?:-webkit-)?mask(?:-image)?$).+/";
const rgb = "/(?<![\\w-])rgba?\\(/i";
const hex = "/(?:^|[^&\\w-])#[0-9a-f]{3,8}\\b/i";
const glass = [hex, "/(?<![\\w-])rgba?\\((?!\\s*var\\(--glass-sheen-(?:peak|tail)\\))/i"];
const layoutTransition =
  "/(?:^|,)\\s*(?:width|height|top|right|bottom|left|margin(?:-[a-z]+)*|padding(?:-[a-z]+)*)(?:\\s|,|$)/i";
const base = {
  "/.+/": ["/\\bplus-lighter\\b/i"],
  "font-weight": ["/^(?!(?:400|500|600|inherit)$)[\\s\\S]*$/"],
  transition: ["/(?:^|,)\\s*all(?:\\s|,|$)/i", layoutTransition],
  "transition-property": ["/(?:^|,)\\s*all(?:\\s|,|$)/i", layoutTransition],
};
const design = {
  ...base,
  "/^animation(?:-name)?$/": ["/(?<!global\\(\\s*)\\bren-fade-(?:in|out)\\b/"],
  filter: ["/\\bbrightness\\(/i"],
  "/^(?:-webkit-)?mask(?:-image)?$/": [
    "/(?:^|[^&\\w-])#(?!000(?:000)?\\b)[0-9a-f]{3,8}\\b/i",
    "/(?<![\\w-])rgba?\\((?!\\s*0(?:\\s*,\\s*|\\s+)0(?:\\s*,\\s*|\\s+)0(?:\\s*\\)|\\s*[,/]))/i",
  ],
};
const product = {
  ...design,
  "/.+/": [
    ...base["/.+/"],
    "/var\\(\\s*--dur-press\\s*\\)(?:[^,()]|\\((?:[^()]|\\([^()]*\\))*\\))*?(?<![\\w-])ease(?![\\w-])|(?<![\\w-])ease(?![\\w-])(?:[^,()]|\\((?:[^()]|\\([^()]*\\))*\\))*?var\\(\\s*--dur-press\\s*\\)/",
  ],
  filter: ["/\\b(?:brightness|blur)\\(/i"],
  "font-size": ["/^(?!(?:inherit|var\\(\\s*--text-[\\w-]+\\s*\\))$)[\\s\\S]*$/"],
  "letter-spacing": ["/^(?!(?:0|normal|inherit|var\\(\\s*--[\\w-]+\\s*\\))$)[\\s\\S]*$/"],
  "max-width": ["/(?:^|[\\s(,])(?:[5-9]\\d|\\d{3,})ch\\b/i"],
  "/^(?:(?:row|column)-)?gap$/": ["/(?:^|\\s)(?:2|3|5|6|7|9|10)px(?:\\s|$)/"],
  "border-radius": [
    "/^(?!(?:(?:0|inherit|var\\(\\s*--[\\w-]+(?:\\s*,\\s*(?:0|inherit|var\\(\\s*--[\\w-]+\\s*\\)))?\\s*\\)|calc\\((?:[^()]*var\\(\\s*--[\\w-]+(?:\\s*,\\s*[^()]+)?\\s*\\))+[^()]*\\))(?:\\s+(?:0|inherit|var\\(\\s*--[\\w-]+(?:\\s*,\\s*(?:0|inherit|var\\(\\s*--[\\w-]+\\s*\\)))?\\s*\\)|calc\\((?:[^()]*var\\(\\s*--[\\w-]+(?:\\s*,\\s*[^()]+)?\\s*\\))+[^()]*\\))){0,3})$)[\\s\\S]*$/",
  ],
  "/^border-(?:(?:top|bottom)-(?:left|right)-|(?:start|end)-(?:start|end)-)radius$/": [
    "/^(?!(?:(?:0|inherit|100%|var\\(\\s*--[\\w-]+(?:\\s*,\\s*(?:0|inherit|var\\(\\s*--[\\w-]+\\s*\\)))?\\s*\\)|calc\\((?:[^()]*var\\(\\s*--[\\w-]+(?:\\s*,\\s*[^()]+)?\\s*\\))+[^()]*\\))(?:\\s+(?:0|inherit|100%|var\\(\\s*--[\\w-]+(?:\\s*,\\s*(?:0|inherit|var\\(\\s*--[\\w-]+\\s*\\)))?\\s*\\)|calc\\((?:[^()]*var\\(\\s*--[\\w-]+(?:\\s*,\\s*[^()]+)?\\s*\\))+[^()]*\\)))?)$)[\\s\\S]*$/",
  ],
};
const values = (list) => ({ "declaration-property-value-disallowed-list": list });
const override = (files, rules) => ({ files, rules });

export default {
  rules: {
    "alpha-value-notation": "number",
    "annotation-no-unknown": true,
    "color-hex-length": "short",
    "color-no-invalid-hex": true,
    "color-named": "never",
    "comment-no-empty": true,
    "custom-property-no-missing-var-function": true,
    "custom-property-pattern": "^[a-z][a-z0-9]*(-[a-z0-9]+)*$",
    "font-family-name-quotes": "always-where-recommended",
    "font-family-no-duplicate-names": true,
    "font-family-no-missing-generic-family-keyword": true,
    "font-weight-notation": "numeric",
    "function-calc-no-unspaced-operator": true,
    "function-linear-gradient-no-nonstandard-direction": true,
    "function-name-case": "lower",
    "function-no-unknown": [true, { ignoreFunctions: ["global", "local"] }],
    "function-url-quotes": "always",
    "keyframe-block-no-duplicate-selectors": true,
    "keyframe-declaration-no-important": true,
    "length-zero-no-unit": [
      true,
      { ignore: ["custom-properties"], ignoreFunctions: ["var", "env", "linear-gradient"] },
    ],
    "max-nesting-depth": 3,
    "block-no-empty": true,
    "no-empty-source": true,
    "declaration-block-no-duplicate-custom-properties": true,
    "declaration-block-no-duplicate-properties": [
      true,
      { ignore: ["consecutive-duplicates-with-different-values"] },
    ],
    "declaration-block-no-shorthand-property-overrides": true,
    "declaration-no-important": true,
    "declaration-property-value-keyword-no-deprecated": true,
    "declaration-property-value-no-unknown": [
      true,
      { ignoreProperties: { animation: "/\\bglobal\\(/", "animation-name": "/\\bglobal\\(/" } },
    ],
    "property-disallowed-list": ["view-transition-name"],
    "property-no-deprecated": true,
    "property-no-unknown": [
      true,
      { ignoreProperties: ["composes", "corner-shape", "-webkit-app-region", "field-sizing"] },
    ],
    "shorthand-property-no-redundant-values": true,
    "syntax-string-no-invalid": true,
    "unit-no-unknown": true,
    "value-no-vendor-prefix": true,
    "nesting-selector-no-missing-scoping-root": true,
    "selector-anb-no-unmatchable": true,
    "selector-disallowed-list": [
      "/#(?!root\\b)/",
      "/::view-transition/",
      "/\\*\\s*[+~]\\s*\\*/",
      "/:has\\((?:[^()]|\\([^()]*\\))*(?:\\([^()]*)?\\[\\s*data-hover-glide-row\\b/i",
      "/\\[(?:aria-hidden|inert)(?:\\s*[^\\]]*)?\\](?:[^,()]|\\((?:[^()]|\\([^()]*\\))*\\))*[\\s>+~]\\*(?!=)|:[a-z-]+\\((?:[^()]|\\([^()]*\\))*\\[(?:aria-hidden|inert)(?:\\s*[^\\]]*)?\\](?:[^()]|\\([^()]*\\))*\\)(?:[^,()]|\\((?:[^()]|\\([^()]*\\))*\\))*[\\s>+~]\\*(?!=)/i",
      "/(?<!:not\\(\\s*)\\[data-vibrancy=[\"']?true[\"']?\\]/",
      "/\\[data-vibrancy-active=[\"']?true[\"']?\\]\\)?(?:[^,()]|\\((?:[^()]|\\([^()]*\\))*\\))*:not\\(\\s*\\[data-surface=[\"']?amoled[\"']?\\]\\s*\\)|:not\\(\\s*\\[data-surface=[\"']?amoled[\"']?\\]\\s*\\)\\)?(?:[^,()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\[data-vibrancy-active=[\"']?true[\"']?\\]/",
    ],
    "selector-max-id": 1,
    "selector-no-vendor-prefix": true,
    "selector-pseudo-class-no-unknown": [true, { ignorePseudoClasses: ["global", "local"] }],
    "selector-pseudo-element-no-unknown": true,
    "selector-type-no-unknown": [true, { ignore: ["custom-elements"] }],
    "media-feature-name-disallowed-list": ["hover"],
    "media-feature-name-no-unknown": true,
    "media-feature-range-notation": "prefix",
    "media-query-no-invalid": true,
    "media-type-no-deprecated": true,
    "at-rule-descriptor-no-unknown": true,
    "at-rule-descriptor-value-no-unknown": true,
    "at-rule-no-unknown": true,
    "at-rule-no-vendor-prefix": true,
    "at-rule-prelude-no-invalid": true,
    "no-duplicate-at-import-rules": true,
    "no-duplicate-selectors": true,
    "no-invalid-double-slash-comments": true,
    "no-invalid-position-at-import-rule": true,
    "no-irregular-whitespace": true,
    "string-no-newline": true,
    "function-disallowed-list": ["cubic-bezier", ...colors],
    ...values({ ...product, [ordinary]: [hex, rgb] }),
  },
  overrides: [
    override(["src/styles/tokens.css"], { "function-disallowed-list": null, ...values(base) }),
    override(
      ["src/App.module.css"],
      values({ ...product, [ordinary]: glass, "letter-spacing": [] }),
    ),
    override(["src/styles/material.module.css"], values({ ...product, [ordinary]: glass })),
    override(["src/App.module.css", "src/components/ui/Overlay.module.css"], {
      "declaration-no-important": null,
    }),
    override(
      ["src/components/timeline/CodeBlock.module.css"],
      values({
        ...product,
        "/^(?!(?:color|(?:-webkit-)?mask(?:-image)?)$).+/": [hex, rgb],
        color: [rgb],
      }),
    ),
    override(["src/components/design/**/*.css"], {
      "function-disallowed-list": colors,
      ...values({ ...design, [ordinary]: [hex, rgb] }),
    }),
    override(
      ["src/components/design/FoundationsSection.module.css"],
      values({ ...design, [ordinary]: glass }),
    ),
  ],
};
