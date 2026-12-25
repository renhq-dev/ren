export const GLASS_WITHOUT_ON_GLASS_ALLOWLIST = new Set<string>();

export const STATIC_DOT_ALLOWLIST = new Set([
  "src/components/design/FoundationsSection.module.css .dot",
  "src/components/design/MotionSection.module.css .state::before",
  "src/components/design/TimelineSection.module.css .stillDot",
  "src/components/ui/DragIndicator.module.css .dropLine::before",
  'src/components/ui/ChoiceRow.module.css .indicator[type="radio"]:checked::before',
]);

export const RADIUS_FULL_BADGE_ALLOWLIST = new Set([
  "src/components/design/DesignSystemPage.module.css .back",
  "src/components/design/DesignSystemPage.module.css .navItem",
  "src/components/design/FoundationsSection.module.css .materialChip",
  "src/components/git/BranchPill.module.css .branch",
  "src/components/ui/ArmedButton.module.css .compact",
  "src/components/ui/ImageLightbox.module.css .counter",
  "src/components/ui/ImageLightbox.module.css .fileInfo",
  "src/components/ui/ImageLightbox.module.css .saveError",
  "src/components/ui/SearchField.module.css .clear",
  "src/components/ui/Switch.module.css .switch",
]);

export const SHEEN_GRADIENT_ALLOWLIST = new Set([
  "src/App.module.css .railGlintBeam",
  "src/components/design/FoundationsSection.module.css .rimGlint",
]);

export const UNLAYERED_UI_FILES_ALLOWLIST = new Set<string>();

export const BACKDROP_FILTER_OWNER_ALLOWLIST = new Set([
  "src/App.module.css",
  "src/components/composer/Composer.module.css",
  "src/components/composer/QueueBar.module.css",
  "src/components/topBar/TopChrome.module.css",
  "src/components/ui/FloatingGlass.module.css",
  "src/components/ui/GlassPillButton.module.css",
  "src/components/ui/ImageLightbox.module.css",
  "src/components/ui/MicroGlass.module.css",
  "src/components/ui/Overlay.module.css",
  "src/components/ui/SplitDialog.module.css",
]);

export const RAW_CUBIC_BEZIER_ALLOWLIST = new Set([
  "src/components/ui/Overlay.module.css .panel --promote-ease",
]);

export const NON_TOKEN_FONT_SIZE_ALLOWLIST = new Set<string>();

export const INLINE_PROSE_RING_ALLOWLIST = new Set([
  "src/components/timeline/TimelineRow.module.css .threadMessagePrLink:focus-visible",
  "src/components/ui/InlineLink.module.css .link:focus-visible",
  "src/components/ui/Markdown.module.css .prose :global(.ren-file-link):focus-visible",
  "src/components/ui/Markdown.module.css .prose a[href]:focus-visible, .prose :global(.ren-thread-link):focus-visible",
]);

export const OUTLINE_NONE_SHELL_ALLOWLIST = new Set([
  "src/components/composer/ContextMeter.module.css .details",
  "src/components/git/FileTree.module.css .tree",
  "src/components/git/GitView.module.css .list",
  "src/components/settings/RemoteAccessSettings.module.css .access:focus",
  "src/components/timeline/TimelineRow.module.css .imageHidden",
  "src/components/ui/ImageLightbox.module.css .overlay",
  "src/components/ui/Markdown.module.css .prose .inlineImgHidden",
  "src/components/ui/Overlay.module.css .panel",
]);
