export const GLASS_WITHOUT_ON_GLASS_ALLOWLIST = new Set([
  "src/components/design/ChromeSection.module.css .barPill",
  "src/components/design/FoundationsSection.module.css .materialMicro",
  "src/components/design/FoundationsSection.module.css .materialPill",
  "src/components/design/FoundationsSection.module.css .materialBar",
  "src/components/design/FoundationsSection.module.css .materialSmoked",
  "src/components/topBar/TopChrome.module.css .glass",
]);

export const ACCENT_MIX_BG_ALLOWLIST = new Set([
  "src/components/composer/Composer.module.css .inputLayered::selection",
  "src/components/design/FoundationsSection.module.css .nestInner",
  'src/components/sidebar/ThreadList.module.css .floatingPinSlot[data-drop-active="true"]',
  "src/components/ui/SlashToken.module.css .slash",
  "src/styles/base.css ::highlight(ren-search)",
]);

export const SIGNAL_MIX_BG_ALLOWLIST = new Set([
  'src/components/ui/FormControls.module.css .input[aria-invalid="true"]:focus-visible, .textareaFrame:has([aria-invalid="true"]):focus-within',
]);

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

export const UNLAYERED_UI_FILES_ALLOWLIST = new Set([
  "src/components/ui/ContextMenu.module.css",
  "src/components/ui/FileActions.module.css",
  "src/components/ui/ImageLightbox.module.css",
  "src/components/ui/Markdown.module.css",
  "src/components/ui/ReadingDialog.module.css",
  "src/components/ui/SplashScreen.module.css",
]);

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

export const NON_TOKEN_FONT_SIZE_ALLOWLIST = new Set([
  "src/App.module.css .brand",
  "src/components/ui/BrandFrame.module.css .lettermark::after",
  "src/components/ui/Markdown.module.css .prose :not(pre) > code, .prose :global(.ren-file-link)",
  "src/components/ui/Pill.module.css .xs",
  "src/components/whatsNew/WhatsNewDialog.module.css .code",
]);

export const UNPAIRED_DISABLED_ALLOWLIST = new Set([
  "src/components/composer/Composer.module.css .input:disabled",
  "src/components/settings/SettingsNav.module.css .footerButton:hover:not(:disabled)",
  "src/components/settings/SettingsNav.module.css .footerButton:active:not(:disabled)",
  "src/components/thread/ThreadActions.module.css .powerRow:disabled",
  "src/components/timeline/StatusRow.module.css .pillButton:active:not(:disabled)",
  "src/components/timeline/StatusRow.module.css .pillButton:active:not(:disabled) .body",
  "src/components/timeline/StepsGroup.module.css .groupHeader:active:not(:disabled)",
  "src/components/timeline/StepsGroup.module.css .groupHeader:active:not(:disabled) .groupRunningShimmer",
  "src/components/timeline/StepsGroup.module.css .stepBtn:active:not(:disabled)",
  "src/components/timeline/StepsGroup.module.css .stepBtn:active:not(:disabled) .verb",
  "src/components/timeline/StepsGroup.module.css .stepBtn:active:not(:disabled) .statusSlot:not(.statusSlotFailed, .statusSlotCanceled)",
  "src/components/timeline/StepsGroup.module.css .stepBtn:active:not(:disabled) .statusSlotCanceled",
  "src/components/timeline/StepsGroup.module.css .stepBtnRunning:active:not(:disabled) .stepContent",
  "src/components/timeline/TimelineRow.module.css button.rule:active:not(:disabled) .ruleLabel",
  "src/components/timeline/TimelineRow.module.css .threadMessageCard:has(.threadMessageToggle:active:not(:disabled))",
  "src/components/timeline/VisualFrame.module.css .envelope:active:not(:disabled)",
  "src/components/ui/ChoiceRow.module.css .row:hover:not(:has(:disabled)):where(:not([data-hover-glide] *))",
  "src/components/ui/ChoiceRow.module.css .row:hover:not(:has(:disabled)) .description",
  "src/components/ui/ChoiceRow.module.css .row:active:not(:has(:disabled))",
  "src/components/ui/ChoiceRow.module.css .row:active:not(:has(:disabled)) .description",
  "src/components/ui/ChoiceRow.module.css .row:has(:disabled)",
  "src/components/ui/InlineLink.module.css .action:disabled",
]);

export const INLINE_PROSE_RING_ALLOWLIST = new Set([
  "src/components/timeline/TimelineRow.module.css .threadMessagePrLink:focus-visible",
  "src/components/ui/InlineLink.module.css .link:focus-visible",
  "src/components/ui/Markdown.module.css .prose :global(.ren-file-link):focus-visible",
  "src/components/ui/Markdown.module.css .prose a[href]:focus-visible, .prose :global(.ren-thread-link):focus-visible",
  "src/components/whatsNew/WhatsNewDialog.module.css .link:focus-visible",
]);
