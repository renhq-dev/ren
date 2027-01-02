import { defineConfig, type OxlintOverride } from "oxlint";

const lucide = {
  name: "@lucide/solid",
  message: "Use direct @lucide/solid/icons/<kebab-name> imports.",
};
const lucideSubpaths = {
  group: ["@lucide/solid/**", "!@lucide/solid/icons/*", "@lucide/solid/icons/index"],
  message: "Use direct @lucide/solid/icons/<kebab-name> imports.",
};
const bareClient = {
  name: "@ren/client",
  allowTypeImports: true,
  message:
    'Use import type from "@ren/client", or import runtime values from "@ren/client/api" to keep device-auth/@noble out of the boot graph.',
};
const internalClient = {
  group: ["@ren/client/internal/**"],
  message: "Import client helpers and types through src/lib/daemon/.",
};
const noRotateCw = {
  name: "@lucide/solid/icons/rotate-cw",
  allowTypeImports: true,
  message: "Use RefreshCw (@lucide/solid/icons/refresh-cw) for refresh and retry actions.",
};
const componentImports = [
  lucide,
  bareClient,
  {
    name: "@lucide/solid/icons/copy",
    allowTypeImports: true,
    message: "Use CopyIcon or CopyButton from src/components/ui/.",
  },
  noRotateCw,
];
const noUiButtonCss = {
  group: ["**/ui/Button.module.css", "./Button.module.css"],
  message:
    "Use Button or ButtonLink from src/components/ui/Button.tsx instead of Button.module.css.",
};
const noUiDialogHeaderCss = {
  group: ["**/ui/DialogHeader.module.css", "./DialogHeader.module.css"],
  message:
    "Use DialogHeader from src/components/ui/DialogHeader.tsx instead of DialogHeader.module.css.",
};
const primitiveImports = {
  group: [
    "@ren/**",
    "**/lib/*/**",
    "!**/lib/i18n/**",
    "!**/lib/platform/**",
    "!**/lib/motion/**",
    "!**/lib/interaction/**",
  ],
  message: "Keep ui primitives domain-free. Move domain widgets to shared or their feature.",
};
const noComponents = [
  {
    group: ["../components/**", "../../components/**", "../../../components/**"],
    allowTypeImports: true,
    message: "Use import type or move UI code into src/components/ to keep src/lib independent.",
  },
];
const noDirectCopy = [
  {
    group: [
      "**/lib/platform/clipboard",
      "**/lib/platform/clipboard.ts",
      "**/lib/platform/clipboard.js",
    ],
    importNames: ["copyText", "copyPendingText"],
    allowTypeImports: true,
    message: "Use createCopyFeedback or CopyButton so screen readers hear copy feedback.",
  },
];

const messages = {
  localStorage: "Use src/lib/platform/browserStorage.ts for storage access.",
  clipboard: "Use src/lib/platform/clipboard.ts for clipboard access.",
  matchMedia: "Read media queries through src/lib/platform/media.ts.",
  setInterval: "Use createInterval or createSharedClock from src/lib/platform/clock.ts.",
  fetch: "Route Edge HTTP calls through src/lib/platform/edgeClient.ts.",
  invokePluginRpc: "Use invokeRenRpc from src/lib/daemon/daemonRpc.ts.",
  observeEvents:
    "Use subscribeScopedEvent or subscribeRenewedEvent from src/lib/daemon/clientSubscriptions.ts.",
  startViewTransition: "Use Ren motion primitives for view transitions.",
};
type Api = keyof typeof messages;
const globals: Api[] = ["localStorage", "matchMedia", "setInterval", "fetch"];
const properties = [
  { property: "localStorage" },
  { property: "clipboard" },
  { property: "matchMedia" },
  { property: "setInterval" },
  ...["window", "globalThis", "self"].map((object) => ({ object, property: "fetch" as const })),
  { property: "invokePluginRpc" },
  { property: "observeEvents" },
  { property: "startViewTransition" },
] satisfies { property: Api; object?: string }[];

function restrictApis(allow?: Api): NonNullable<OxlintOverride["rules"]> {
  return {
    "eslint/no-restricted-globals": [
      "error",
      ...globals
        .filter((name) => name !== allow)
        .map((name) => ({ name, message: messages[name] })),
    ],
    "eslint/no-restricted-properties": [
      "error",
      ...properties
        .filter((item) => item.property !== allow)
        .map((item) => ({ ...item, message: messages[item.property] })),
    ],
  };
}

export const managedTooltipTags = ["AccountTag", "HostTag"];
export const staticTooltips = { "src/components/rightSidebar/RightSidebarContent.tsx": 1 };
const src = "src/**/*.{ts,tsx}";
const server = "server/**/*.{ts,tsx}";
const scripts = "scripts/**/*.{ts,mjs}";
const daemon = "packages/daemon/packages/*/src/**/ren/**/*.{ts,tsx}";
const tests = "**/*.test.{ts,tsx}";
const unshipped = [tests, "src/test/**", "src/styles/cssInvariants/**"];
const fixtures = "**/*.fixtures.{ts,tsx}";
const design = "src/components/design/**";
const componentTsx = "src/components/**/*.tsx";
const daemonExclusions = [
  "packages/daemon/**/*.fixtures.{ts,tsx}",
  "packages/daemon/**/testkit.ts",
];

export default defineConfig({
  ignorePatterns: [
    "src-tauri/**",
    "packages/daemon/*",
    "!packages/daemon/packages/",
    "packages/daemon/packages/*/*",
    "!packages/daemon/packages/*/src/",
    "packages/daemon/packages/*/src/**",
    "!packages/daemon/packages/*/src/**/",
    "!packages/daemon/packages/*/src/**/ren/**",
    "!packages/daemon/packages/*/src/**/*.ren.test.ts",
    "!packages/daemon/plugins/",
    "packages/daemon/plugins/*",
    "!packages/daemon/plugins/*/",
    "packages/daemon/plugins/*/*",
    "!packages/daemon/plugins/*/server/",
    "packages/daemon/plugins/*/server/**",
    "!packages/daemon/plugins/*/server/**/*.ren.test.ts",
  ],
  plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "promise", "jsx-a11y", "vitest"],
  jsPlugins: ["eslint-plugin-solid", "./scripts/oxlint-ren.mjs"],
  settings: { solid: { version: 2 } },
  categories: { correctness: "error" },
  rules: {
    "typescript/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
    "typescript/no-unnecessary-type-assertion": "error",
    "typescript/restrict-plus-operands": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-import-type-side-effects": "error",
    "typescript/return-await": ["error", "in-try-catch"],
    "typescript/only-throw-error": "error",
    "typescript/no-mixed-enums": "error",
    "typescript/no-empty-object-type": "error",
    "typescript/no-unnecessary-type-constraint": "error",
    "typescript/consistent-type-exports": "error",
    "typescript/consistent-type-imports": "error",
    "typescript/related-getter-setter-pairs": "error",
    "typescript/switch-exhaustiveness-check": [
      "error",
      { allowDefaultCaseForExhaustiveSwitch: false },
    ],
    "typescript/no-unnecessary-boolean-literal-compare": "error",
    "typescript/no-unnecessary-type-arguments": "error",
    "typescript/no-unnecessary-template-expression": "error",
    "typescript/no-unnecessary-type-conversion": "error",
    "typescript/no-deprecated": "error",
    "typescript/prefer-promise-reject-errors": "error",
    "typescript/no-unsafe-class-instance-assignment": "error",
    "typescript/no-generated-empty-object-type": "error",
    "typescript/no-unnecessary-type-parameters": "error",
    "typescript/prefer-optional-chain": "error",
    "typescript/ban-ts-comment": "error",
    "typescript/prefer-ts-expect-error": "error",
    "typescript/no-unsafe-function-type": "error",
    "typescript/no-namespace": "error",
    "typescript/no-unsafe-enum-assignment": "error",
    "typescript/no-unsafe-enum-comparison": "error",
    "typescript/no-confusing-non-null-assertion": "error",
    "typescript/no-extraneous-class": "error",
    "typescript/no-non-null-asserted-nullish-coalescing": "error",
    "typescript/no-unnecessary-qualifier": "error",
    "typescript/prefer-reduce-type-parameter": "error",
    "typescript/prefer-return-this-type": "error",
    "typescript/prefer-find": "error",
    "typescript/consistent-generic-constructors": "error",
    "solid/no-destructure": "error",
    "solid/reactivity": [
      "error",
      {
        customReactiveFunctions: [
          "attachCustomKeyEventHandler",
          "bindDeferredFocus",
          "bindEvent",
          "bindHostResource",
          "bindObserver",
          "bindScrollFadeRefresh",
          "bindScrollReset",
          "bindVanishedDetailFallback",
          "createHeldMemo",
          "createKeyedSignal",
          "createModeSwitch",
          "createRailReturn",
          "forwardKeyDown",
          "handoff",
          "onData",
          "openSchedulesStore",
          "requestNewFolder",
          "retain",
          "revealSelected",
          "runExplicitFlip",
          "schedule",
          "subscribe",
          "trigger",
        ],
      },
    ],
    "ren/solid-reactivity": "error",
    "ren/jsx-lists": "error",
    "solid/no-module-scope-reactive-primitive": "error",
    "solid/no-unused-signal": "error",
    "solid/prefer-onSettled-for-side-effects": "error",
    "solid/no-restated-default-options": "error",
    "solid/removed-api": "error",
    "solid/no-single-arg-create-effect": "error",
    "solid/no-store-mutation-outside-setter": "error",
    "solid/no-accessor-as-prop": "error",
    "solid/imports": "error",
    "solid/prefer-show": "error",
    "solid/components-return-once": "error",
    "solid/event-handlers": "error",
    "solid/validate-jsx-nesting": "error",
    "solid/no-unknown-namespaces": "error",
    "solid/no-array-handlers": "error",
    "solid/no-write-in-pure-computation": "error",
    "solid/no-boolean-enumerated-attribute": "error",
    "solid/jsx-no-duplicate-props": "error",
    "solid/jsx-no-script-url": "error",
    "solid/jsx-no-undef": "error",
    "solid/no-innerhtml": "error",
    "solid/no-react-specific-props": "error",
    "solid/style-prop": "error",
    "import/no-duplicates": "error",
    "import/no-self-import": "error",
    "import/no-cycle": "error",
    "import/no-amd": "error",
    "import/no-commonjs": "error",
    "import/no-empty-named-blocks": "error",
    "import/no-mutable-exports": "error",
    "import/no-named-default": "error",
    "import/first": "error",
    "import/no-named-as-default": "error",
    "import/no-named-as-default-member": "error",
    "import/no-absolute-path": "error",
    "eslint/no-restricted-imports": ["error", { paths: [lucide], patterns: [lucideSubpaths] }],
    "eslint/no-unmodified-loop-condition": "error",
    "eslint/preserve-caught-error": "error",
    "eslint/eqeqeq": ["error", "always", { null: "ignore" }],
    "eslint/no-var": "error",
    "eslint/no-implied-eval": "error",
    "eslint/no-alert": "error",
    "eslint/no-proto": "error",
    "eslint/no-extend-native": "error",
    "eslint/no-self-compare": "error",
    "eslint/no-unreachable-loop": "error",
    "eslint/no-constructor-return": "error",
    "eslint/no-return-assign": "error",
    "eslint/default-case-last": "error",
    "eslint/no-fallthrough": "error",
    "eslint/no-case-declarations": "error",
    "eslint/no-new": "error",
    "eslint/radix": "error",
    "eslint/prefer-const": "error",
    "eslint/array-callback-return": "error",
    "eslint/guard-for-in": "error",
    "eslint/no-else-return": "error",
    "eslint/no-lonely-if": "error",
    "eslint/no-unneeded-ternary": "error",
    "eslint/no-empty": "error",
    "eslint/no-param-reassign": "error",
    "oxc/bad-bitwise-operator": "error",
    "oxc/approx-constant": "error",
    "oxc/misrefactored-assign-op": "error",
    "oxc/no-accumulating-spread": "error",
    "oxc/no-this-in-exported-function": "error",
    "oxc/no-const-enum": "error",
    "oxc/branches-sharing-code": "error",
    "unicorn/require-post-message-target-origin": "error",
    "unicorn/no-abusive-eslint-disable": "error",
    "unicorn/no-instanceof-array": "error",
    "unicorn/prefer-node-protocol": "error",
    "unicorn/throw-new-error": "error",
    "unicorn/prefer-set-has": "error",
    "unicorn/prefer-includes": "error",
    "unicorn/prefer-array-flat-map": "error",
    "unicorn/prefer-array-some": "error",
    "unicorn/no-zero-fractions": "error",
    "promise/catch-or-return": "error",
    "promise/no-nesting": "error",
    "promise/no-return-wrap": "error",
    "promise/no-multiple-resolved": "error",
    "unicorn/no-array-sort": "off",
    "unicorn/no-array-reverse": "off",
    "unicorn/consistent-function-scoping": "off",
    "eslint/no-underscore-dangle": "off",
    "promise/no-callback-in-promise": "off",
    "jsx-a11y/label-has-associated-control": "off",
    "jsx-a11y/control-has-associated-label": "off",
    "jsx-a11y/interactive-supports-focus": "off",
    "jsx-a11y/click-events-have-key-events": "off",
    "jsx-a11y/no-noninteractive-element-interactions": "off",
    "jsx-a11y/no-static-element-interactions": "off",
    "jsx-a11y/prefer-tag-over-role": "off",
    "jsx-a11y/no-noninteractive-tabindex": "off",
    "jsx-a11y/media-has-caption": "off",
  },
  overrides: [
    {
      files: ["scripts/**/*.mjs"],
      rules: { "typescript/consistent-return": "error" },
    },
    {
      files: [src, server, daemon, scripts],
      excludeFiles: [...unshipped, ...daemonExclusions],
      rules: { "ren/no-json-cast": "error", "ren/no-double-cast": "error" },
    },
    {
      files: [src, server, daemon],
      excludeFiles: [...unshipped, design, fixtures, ...daemonExclusions],
      rules: { "ren/no-definite-assignment": "error" },
    },
    {
      files: [src, server, scripts],
      excludeFiles: unshipped,
      rules: { "ren/no-barrels": "error" },
    },
    {
      files: [src, server, daemon, scripts],
      excludeFiles: [...unshipped, ...daemonExclusions],
      rules: { "ren/no-local-is-record": "error" },
    },
    {
      files: ["packages/daemon/packages/protocol/src/ren/records.ts"],
      rules: { "ren/no-local-is-record": ["error", "owner"] },
    },
    { files: ["src/env.d.ts"], rules: { "ren/no-barrels": "off" } },
    {
      files: [src],
      excludeFiles: unshipped,
      rules: {
        "ren/module-boundaries": "error",
        "ren/no-reduced-motion-query": "error",
        "ren/no-online-listener": "error",
        "ren/no-visibility-listener": "error",
        "ren/no-raw-resize-observer": "error",
        "ren/no-root-style-write": "error",
        "ren/no-hot-handler-layout-read": "error",
        "ren/no-edge-literals": "error",
        "ren/no-raw-composition": "error",
        "ren/shared-focusability": "error",
        "ren/no-label-selector": "error",
        "ren/no-host-cast": "error",
        "ren/no-host-tag": "error",
      },
    },
    {
      files: ["src/lib/motion/observeSize.ts"],
      rules: { "ren/no-raw-resize-observer": ["error", "owner"] },
    },
    {
      files: ["src/lib/platform/viewport.ts"],
      rules: { "ren/no-root-style-write": ["error", "owner"] },
    },
    {
      files: [
        "src/lib/interaction/hoverSurface.ts",
        "src/lib/motion/hoverGlide.ts",
        "src/lib/motion/pointerDrag.ts",
        "src/lib/motion/scrollAnchor.ts",
        "src/lib/timeline/visibleLinePaint.ts",
      ],
      rules: { "ren/no-hot-handler-layout-read": ["error", "owner"] },
    },
    {
      files: [
        "server/localRoutes.ts",
        "server/localMediaRoutes.ts",
        "server/probe.ts",
        "server/hostRuntime.ts",
        "server/update.ts",
      ],
      rules: { "ren/no-edge-literals": "error" },
    },
    {
      files: ["src/lib/platform/edgeContract.ts"],
      rules: { "ren/no-edge-literals": ["error", "owner"] },
    },
    {
      files: ["src/lib/platform/media.ts"],
      rules: { "ren/no-reduced-motion-query": ["error", "owner"] },
    },
    {
      files: ["src/lib/platform/wake.ts"],
      rules: {
        "ren/no-online-listener": ["error", "owner"],
        "ren/no-visibility-listener": ["error", "owner"],
      },
    },
    { files: ["src/lib/daemon/hostRef.ts"], rules: { "ren/no-host-cast": ["error", "owner"] } },
    {
      files: ["src/components/shared/EntityTags.tsx"],
      rules: { "ren/no-host-tag": ["error", "owner"] },
    },
    { files: ["src/lib/interaction/overlay.ts"], rules: { "ren/shared-focusability": "off" } },
    {
      files: ["src/lib/interaction/focusHandoff.ts"],
      rules: { "ren/shared-focusability": ["error", "handoff"] },
    },
    { files: ["src/lib/interaction/inputGuards.ts"], rules: { "ren/no-raw-composition": "off" } },
    {
      files: ["src/components/composer/ComposerInput.tsx"],
      rules: { "ren/no-raw-composition": ["error", "input-handler", 2] },
    },
    {
      files: ["src/lib/interaction/shortcuts.ts"],
      rules: { "ren/no-raw-composition": ["error", "ime-adapter", 1] },
    },
    {
      files: ["src/**/*.test.{ts,tsx}"],
      rules: { "ren/no-test-raw": "error", "ren/no-test-scan": "error" },
    },
    {
      files: ["src/test/contracts/**/*.test.ts", "src/lib/platform/viewport.test.ts"],
      rules: { "ren/no-test-scan": "off" },
    },
    {
      files: ["src/**/*.tsx"],
      excludeFiles: [tests],
      rules: {
        "ren/static-tooltip": ["error", 0, managedTooltipTags],
        "ren/no-native-title": "error",
        "ren/no-disabled-tooltip": "error",
        "ren/no-raw-kbd": "error",
        "ren/instant-menu": "error",
        "ren/menu-label": "error",
        "ren/no-textarea-combobox": "error",
        "ren/visible-live-region": "error",
        "ren/listbox-content": "error",
        "ren/reactive-roving": "error",
        "ren/collapse-toggle": "error",
        "ren/lazy-boundary-requires-lazy": "error",
      },
    },
    ...Object.entries(staticTooltips).map(([file, count]): OxlintOverride => ({
      files: [file],
      rules: { "ren/static-tooltip": ["error", count, managedTooltipTags] },
    })),
    { files: ["src/components/ui/Kbd.tsx"], rules: { "ren/no-raw-kbd": "off" } },
    {
      files: [componentTsx],
      excludeFiles: [tests],
      rules: { "ren/lucide-stroke": "error", "ren/host-id": "error" },
    },
    {
      files: [
        "src/components/git/GitDialog.tsx",
        "src/components/terminals/TerminalDialog.tsx",
        "src/components/thread/HeartbeatDialog.tsx",
        "src/components/thread/ThreadPeekDialog.tsx",
        "src/components/thread/WorktreeSetupDialog.tsx",
        "src/components/timeline/FilePreviewDialog.tsx",
        "src/components/timeline/VisualDialog.tsx",
        "src/components/composer/Composer.tsx",
        "src/components/composer/LocationPicker.tsx",
        "src/components/composer/NewThreadCanvas.tsx",
        "src/components/rightSidebar/RightSidebar.tsx",
        "src/components/timeline/Timeline.tsx",
        "src/components/timeline/VisualDialogView.tsx",
        "src/components/timeline/WaitingMenu.tsx",
        "src/components/media/MediaViewerDialog.tsx",
      ],
      rules: { "ren/host-id": ["error", "required"] },
    },
    {
      files: [
        "src/components/thread/ArchiveWarningDialog.tsx",
        "src/components/timeline/RewindDialog.tsx",
      ],
      rules: { "ren/host-id": ["error", "non-host"] },
    },
    {
      files: ["src/components/**/*.{ts,tsx}"],
      excludeFiles: [tests, design],
      rules: { "ren/component-timers": "error" },
    },
    {
      files: ["src/components/**/*.{ts,tsx}"],
      excludeFiles: ["src/components/{ui,design}/**", tests, fixtures],
      rules: { "ren/no-component-effect": "error" },
    },
    {
      files: [componentTsx],
      excludeFiles: [tests, design],
      rules: {
        "ren/armed-button": "error",
        "ren/component-motion": "error",
        "ren/input-semantics": "error",
        "ren/untranslated-code": "error",
      },
    },
    {
      files: ["src/components/ui/ArmedButton.tsx", "src/components/settings/SkillsSettings.tsx"],
      rules: { "ren/armed-button": ["error", "owner"] },
    },
    {
      files: ["packages/daemon/**/*.ts"],
      plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "promise", "vitest"],
      jsPlugins: ["./scripts/oxlint-ren.mjs"],
    },
    {
      files: ["**/*.{ts,tsx}"],
      rules: {
        "typescript/no-unsafe-assignment": "error",
        "typescript/no-unsafe-call": "error",
        "typescript/no-unsafe-member-access": "error",
        "typescript/no-unsafe-return": "error",
        "typescript/no-unsafe-argument": "error",
        "typescript/no-unnecessary-condition": ["error", { allowConstantLoopConditions: true }],
        "typescript/use-unknown-in-catch-callback-variable": "error",
      },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      rules: {
        "eslint/no-console": "error",
        ...restrictApis(),
        "eslint/no-restricted-imports": [
          "error",
          { paths: [lucide, bareClient], patterns: [lucideSubpaths, internalClient] },
        ],
      },
    },
    {
      files: ["src/lib/**/*.{ts,tsx}"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: [lucide, bareClient],
            patterns: [lucideSubpaths, internalClient, ...noComponents],
          },
        ],
      },
    },
    {
      files: ["src/lib/daemon/**/*.{ts,tsx}"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          { paths: [lucide, bareClient], patterns: [lucideSubpaths, ...noComponents] },
        ],
      },
    },
    { files: ["src/lib/platform/browserStorage.ts"], rules: restrictApis("localStorage") },
    { files: ["src/lib/platform/media.ts"], rules: restrictApis("matchMedia") },
    { files: ["src/lib/platform/clipboard.ts"], rules: restrictApis("clipboard") },
    { files: ["src/lib/platform/clock.ts"], rules: restrictApis("setInterval") },
    {
      files: ["src/lib/platform/edgeClient.ts", "src/lib/media/saveMedia.ts"],
      rules: restrictApis("fetch"),
    },
    { files: ["src/lib/daemon/daemonRpc.ts"], rules: restrictApis("invokePluginRpc") },
    { files: ["src/lib/daemon/clientSubscriptions.ts"], rules: restrictApis("observeEvents") },
    {
      files: ["src/components/sidebar/UsageSourceIcon.tsx", "src/components/settings/AcpIcon.tsx"],
      rules: { "solid/no-innerhtml": "off" },
    },
    {
      files: [
        "src/lib/dictation/dictationAudio.ts",
        "src/lib/dictation/dictationTap.worklet.js",
        "src/lib/timeline/highlightWorker.ts",
        "src/lib/timeline/highlightWorkerClient.ts",
      ],
      rules: { "unicorn/require-post-message-target-origin": "off" },
    },
    {
      files: [
        "src/lib/platform/clipboard.ts",
        "src/components/composer/ComposerInput.tsx",
        "src/components/composer/ComposerInput.test.tsx",
      ],
      rules: { "typescript/no-deprecated": "off" },
    },
    {
      files: [
        "src/**/*.{ts,tsx}",
        "server/**/*.{ts,tsx}",
        "packages/daemon/packages/*/src/**/ren/**/*.ts",
      ],
      rules: {
        "eslint/max-depth": ["error", 4],
        "eslint/complexity": ["error", 40],
        "eslint/no-useless-call": "error",
        "eslint/no-useless-constructor": "error",
        "eslint/no-useless-computed-key": "error",
        "unicorn/no-useless-collection-argument": "error",
        "unicorn/no-useless-promise-resolve-reject": "error",
      },
    },
    {
      files: [
        "src/**/*.{ts,tsx}",
        "server/**/*.{ts,tsx}",
        "scripts/**/*.{ts,tsx}",
        "packages/daemon/packages/*/src/**/ren/**/*.ts",
      ],
      rules: {
        "typescript/no-non-null-assertion": "error",
      },
    },
    {
      files: ["src/components/**/*.{ts,tsx}"],
      excludeFiles: ["src/components/{ui,design}/**", "**/*.fixtures.{ts,tsx}"],
      rules: { "eslint/complexity": ["error", 30] },
    },
    {
      files: [
        "server/**/*.{ts,tsx}",
        "src/**/*.{ts,tsx}",
        "scripts/**/*.{ts,tsx}",
        "packages/daemon/packages/*/src/**/ren/**/*.ts",
      ],
      excludeFiles: [
        "src/lib/daemon/{daemonRpc,hostRef}.ts",
        "packages/daemon/packages/server/src/server/ren/context-handoff/curate-source.ts",
      ],
      rules: { "typescript/no-unsafe-type-assertion": "error" },
    },
    {
      files: ["src/components/**/*.{ts,tsx}"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: componentImports,
            patterns: [
              lucideSubpaths,
              internalClient,
              noUiButtonCss,
              noUiDialogHeaderCss,
              ...noDirectCopy,
            ],
          },
        ],
      },
    },
    {
      files: ["src/components/ui/**/*.{ts,tsx}"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: componentImports,
            patterns: [lucideSubpaths, primitiveImports, ...noDirectCopy],
          },
        ],
      },
    },
    {
      files: ["src/components/ui/CopyIcon.tsx"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: [lucide, bareClient],
            patterns: [lucideSubpaths, primitiveImports, ...noDirectCopy],
          },
        ],
      },
    },
    {
      files: [
        "src/components/timeline/TimelineRow.tsx",
        "src/components/timeline/VisualDialogView.tsx",
      ],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: componentImports,
            patterns: [lucideSubpaths, internalClient, noUiButtonCss, noUiDialogHeaderCss],
          },
        ],
      },
    },
    {
      files: ["src/components/shell/ContextMenu.tsx"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          {
            paths: [lucide, bareClient, noRotateCw],
            patterns: [lucideSubpaths, internalClient, noUiButtonCss, noUiDialogHeaderCss],
          },
        ],
      },
    },
    {
      files: ["src/components/design/**/*.{ts,tsx}"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          { paths: [lucide, bareClient], patterns: [lucideSubpaths, internalClient] },
        ],
      },
    },
    {
      files: ["src/components/design/**/*.{ts,tsx}"],
      rules: { "typescript/no-non-null-assertion": "off" },
    },
    {
      files: [
        "src/**/*.test.{ts,tsx}",
        "src/test/**/*.{ts,tsx}",
        "server/**/*.test.{ts,tsx}",
        "scripts/**/*.test.ts",
        "packages/daemon/packages/*/src/**/ren/**/*.test.ts",
        "packages/daemon/packages/*/src/**/ren/**/testkit.ts",
        "packages/daemon/packages/*/src/**/*.ren.test.ts",
        "packages/daemon/plugins/*/server/**/*.ren.test.ts",
      ],
      rules: {
        "eslint/no-restricted-globals": "off",
        "eslint/no-restricted-properties": "off",
        "eslint/no-restricted-imports": ["error", { paths: [lucide], patterns: [lucideSubpaths] }],
        "typescript/no-non-null-assertion": "off",
        "typescript/no-unsafe-type-assertion": "off",
        "typescript/no-extraneous-class": "off",
        "eslint/max-depth": "off",
        "eslint/complexity": "off",
        "eslint/no-useless-call": "off",
        "unicorn/no-useless-promise-resolve-reject": "off",
        "typescript/no-unnecessary-condition": "off",
        "typescript/unbound-method": "off",
        "typescript/no-implied-eval": "off",
        "typescript/no-unsafe-assignment": "off",
        "typescript/no-unsafe-call": "off",
        "typescript/no-unsafe-member-access": "off",
        "typescript/no-unsafe-return": "off",
        "typescript/no-unsafe-argument": "off",
        "vitest/expect-expect": "error",
        "vitest/no-focused-tests": "error",
        "vitest/no-disabled-tests": "error",
        "vitest/valid-expect": ["error", { maxArgs: 2 }],
        "vitest/no-identical-title": "error",
        "vitest/no-duplicate-hooks": "error",
        "vitest/require-mock-type-parameters": "off",
        "vitest/no-conditional-expect": "error",
        "vitest/require-to-throw-message": "error",
        "vitest/no-commented-out-tests": "error",
        "vitest/prefer-to-be": "error",
        "vitest/consistent-test-it": ["error", { fn: "it", withinDescribe: "it" }],
        "vitest/no-test-return-statement": "error",
        "vitest/no-alias-methods": "error",
        "vitest/no-import-node-test": "error",
        "vitest/no-unneeded-async-expect-function": "error",
        "vitest/prefer-comparison-matcher": "error",
        "vitest/prefer-equality-matcher": "error",
        "vitest/prefer-to-contain": "error",
        "vitest/prefer-hooks-on-top": "error",
        "vitest/prefer-hooks-in-order": "error",
      },
    },
    {
      files: ["src/components/ui/**/*.test.{ts,tsx}"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          { paths: [lucide, bareClient], patterns: [lucideSubpaths, primitiveImports] },
        ],
      },
    },
  ],
});
