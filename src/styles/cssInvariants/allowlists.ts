export const STATIC_DOT_ALLOWLIST = new Set([
  "src/components/design/FoundationsSection.module.css .dot",
  "src/components/ui/DragIndicator.module.css .dropLine::before",
  'src/components/ui/ChoiceRow.module.css .indicator[type="radio"]:checked::before',
]);

export const RADIUS_FULL_BADGE_ALLOWLIST = new Set([
  "src/components/design/DesignSystemPage.module.css .back",
  "src/components/design/DesignSystemPage.module.css .navItem",
  "src/components/design/FoundationsSection.module.css .materialChip",
  "src/components/git/BranchPill.module.css .branch",
  "src/components/ui/ArmedButton.module.css .compact",
  "src/components/ui/SearchField.module.css .clear",
  "src/components/ui/Switch.module.css .switch",
]);

export const BACKDROP_FILTER_OWNER_ALLOWLIST = new Set([
  "src/App.module.css",
  "src/components/composer/Composer.module.css",
  "src/components/composer/QueueBar.module.css",
  "src/components/topBar/TopChrome.module.css",
  "src/components/ui/FloatingGlass.module.css",
  "src/components/ui/GlassPillButton.module.css",
  "src/components/ui/MicroGlass.module.css",
  "src/components/ui/Overlay.module.css",
  "src/components/ui/SplitDialog.module.css",
]);

export const INLINE_PROSE_RING_ALLOWLIST = new Set([
  "src/components/ui/InlineLink.module.css .link:focus-visible",
  "src/components/shared/Markdown.module.css .prose a[href]:focus-visible, .prose :global(.ren-thread-link):focus-visible, .prose :global(.ren-file-link):focus-visible",
]);

export const OUTLINE_NONE_SHELL_ALLOWLIST = new Set([
  "src/components/topBar/ContextMeter.module.css .details",
  "src/components/git/FileTree.module.css .tree",
  "src/components/media/MediaViewer.module.css .overlay",
  "src/components/ui/Overlay.module.css .panel",
]);

export const DIRECT_ON_GLASS_ALLOWLIST = new Set([
  "src/App.module.css",
  "src/styles/material.module.css",
  "src/components/ui/SplitDialog.module.css",
  "src/components/ui/GlassPillButton.module.css",
  "src/components/topBar/TopChrome.module.css",
  "src/components/topBar/ThreadTitleMenu.module.css",
  "src/components/topBar/ContextMeter.module.css",
]);

export const STATEFUL_SUBTREE_SUBJECT_ALLOWLIST = new Set([
  "src/lib/motion/HoverGlide.module.css :where([data-hover-glide]) > :where(:not([data-hover-glide-plane]))",
  'src/styles/reset.css [data-pointer-open="true"] :focus-visible:not(input, textarea, select)',
]);
