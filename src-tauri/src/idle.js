(() => {
  let mayHaveHiddenAttachments = false;
  addEventListener(
    "change",
    (event) => {
      if (event.target.files?.length) mayHaveHiddenAttachments = true;
    },
    true,
  );
  addEventListener(
    "drop",
    (event) => {
      if (event.dataTransfer?.files.length) mayHaveHiddenAttachments = true;
    },
    true,
  );
  addEventListener(
    "paste",
    (event) => {
      const data = event.clipboardData;
      if (data?.files.length || Array.from(data?.items ?? []).some((item) => item.kind === "file"))
        mayHaveHiddenAttachments = true;
    },
    true,
  );
  addEventListener(
    "click",
    (event) => {
      if (
        event.target.closest?.(
          '[data-queue-action="edit"], [role="dialog"]:has([role="region"][data-selectable]) [data-dialog-footer] [data-footer-end] > button:nth-of-type(2)',
        )
      )
        mayHaveHiddenAttachments = true;
    },
    true,
  );

  Object.defineProperty(window, "__renIdleReady", {
    value: () => {
      if (
        mayHaveHiddenAttachments ||
        document.readyState !== "complete" ||
        document.hasFocus() ||
        document.documentElement.dataset.windowActive !== "false" ||
        !navigator.onLine ||
        !getSelection()?.isCollapsed ||
        document.activeElement?.closest("[data-shadow-focus]") ||
        document.fullscreenElement ||
        document.pictureInPictureElement ||
        localStorage.getItem("ren.drafts.v1") !== null
      )
        return false;

      const inputs = document.querySelectorAll("textarea[data-composer-input]");
      const input = inputs[0];
      if (
        inputs.length !== 1 ||
        !input.form ||
        input.disabled ||
        input.readOnly ||
        !input.form.querySelector('input[type="file"][name="attachments"]') ||
        !input.form.querySelector('button[type="submit"]:is(:disabled, [aria-disabled="true"])')
      )
        return false;

      if (
        document.querySelector(
          [
            "dialog[open]",
            '[role="dialog"]',
            '[role="alertdialog"]',
            '[aria-modal="true"]',
            "[data-dialog-host]",
            "[data-sheet-body]",
            '[data-sheet="true"]',
            '[role="menu"]',
            "[data-popover]",
            '[role="alert"]',
            "[data-fork-meta]",
            "[data-draft-active]",
            "[data-dictation]",
            "[data-prompt-pending]",
            "[data-transfer-bar]",
            "[data-queue-action]",
            "[data-remove-chip]",
            "form [data-media-viewer-gallery]",
            "form [data-flip-key]",
            "[data-working-status]",
            "[data-live-dot]",
            "[data-shimmer]",
            '[data-state-glyph="working"]',
            '[data-tone="running"]',
            '[data-tone="working"]',
            '[aria-busy="true"]',
            "[data-search-open]",
            "[data-terminal-dialog]",
            "[data-terminal-keys]",
            "[data-media-viewer-track]",
            "iframe",
            '[contenteditable]:not([contenteditable="false"])',
          ].join(","),
        )
      )
        return false;
      for (const field of document.querySelectorAll("textarea, input")) {
        if (
          field.value &&
          !field.matches('[type="hidden"], [type="checkbox"], [type="radio"], [type="range"]')
        )
          return false;
      }
      for (const media of document.querySelectorAll("video, audio")) {
        if (!media.paused || media.seeking || media.webkitPresentationMode === "picture-in-picture")
          return false;
      }
      return true;
    },
  });
})();
