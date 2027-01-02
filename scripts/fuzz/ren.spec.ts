import { always, eventually, now } from "@antithesishq/bombadil";
import { actions, extract, weighted } from "@antithesishq/bombadil/browser";
import {
  defaultActions,
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults";

export { noConsoleErrors, noHttpErrorCodes, noUncaughtExceptions, noUnhandledPromiseRejections };

const isMacPlatform = extract((state) =>
  /Mac OS X|Macintosh|iPhone|iPad|iPod/.test(state.window.navigator.userAgent),
);

const renShortcuts = actions(() => {
  const mod = isMacPlatform.current ? { meta: true } : { ctrl: true };
  return [
    { PressKey: { code: 27 } },
    { PressKey: { code: 9 } },
    { PressKey: { code: 9, shift: true } },
    { PressKey: { code: 75, ...mod } },
    { PressKey: { code: 188, ...mod } },
    { PressKey: { code: 66, ...mod } },
    { PressKey: { code: 70, ...mod } },
    { PressKey: { code: 40 } },
    { PressKey: { code: 38 } },
  ];
});

export const exploredActions = weighted([
  [8, defaultActions],
  [2, renShortcuts],
]);

const uiState = extract((state) => {
  const doc = state.document;
  const splash = Boolean(doc.querySelector("#ren-boot-splash"));
  const main = doc.querySelector("main");
  const timeline =
    Array.from(doc.querySelectorAll("main [data-timeline-scroll]")).find(
      (el) => !el.closest("[data-offstage]"),
    ) ?? null;
  const composer =
    Array.from(doc.querySelectorAll("main textarea")).find(
      (el) => !el.closest("[data-offstage]"),
    ) ?? null;
  const booted = !splash && Boolean(main);

  const hasReloadErrorBoundary = Array.from(doc.querySelectorAll("button")).some(
    (b) => b.textContent.trim() === "Reload ren",
  );

  const dialogs = Array.from(doc.querySelectorAll('[role="dialog"], [role="alertdialog"]'));
  const backdrops = doc.querySelectorAll("[data-dialog-backdrop]").length;
  const exitingCount = doc.querySelectorAll('[data-exiting="true"]').length;

  const activeModals = dialogs.filter(
    (d) =>
      d.getAttribute("aria-modal") === "true" &&
      !d.closest("[inert]") &&
      d.getAttribute("data-exiting") !== "true",
  );
  const topModal = activeModals.at(-1) ?? null;
  const activeEl = doc.activeElement;
  const globalNotices = doc.querySelector("[data-global-notices]");
  const ownedPopoverContainsActive =
    topModal && activeEl
      ? Array.from(topModal.querySelectorAll('[aria-expanded="true"][aria-controls]')).some(
          (trigger) => {
            const ids = (trigger.getAttribute("aria-controls") ?? "")
              .trim()
              .split(/\s+/)
              .filter(Boolean);
            return ids.some((id) => {
              const target = doc.getElementById(id);
              if (!target || target.closest("[inert]")) return false;
              const role = target.getAttribute("role");
              return (
                (role === "menu" || role === "listbox" || role === "dialog") &&
                target.contains(activeEl)
              );
            });
          },
        )
      : false;
  const modalFocusOk =
    !topModal ||
    topModal.contains(activeEl) ||
    ownedPopoverContainsActive ||
    Boolean(activeEl && globalNotices?.contains(activeEl));

  const mainBlocked =
    Boolean(main?.closest('[inert], [aria-hidden="true"]')) ||
    Boolean(timeline?.closest('[inert], [aria-hidden="true"]')) ||
    Boolean(composer?.closest('[inert], [aria-hidden="true"]'));

  const timelineHost = timeline
    ? (timeline.closest("[data-host-id]")?.getAttribute("data-host-id") ?? null)
    : undefined;
  const composerHost = composer
    ? (composer.closest("[data-host-id]")?.getAttribute("data-host-id") ?? null)
    : undefined;

  const rightAside = doc.querySelector('aside[tabindex="-1"] > [data-host-id]');
  const rightAsideVisible =
    Boolean(rightAside) &&
    !rightAside?.closest('[inert], [aria-hidden="true"]') &&
    (rightAside?.getBoundingClientRect().width ?? 0) > 0;
  const rightAsideHost = rightAsideVisible
    ? (rightAside?.getAttribute("data-host-id") ?? null)
    : null;
  const rightAsideHasFinder = rightAsideVisible
    ? Array.from(rightAside?.querySelectorAll("button") ?? []).some(
        (b) => (b.getAttribute("aria-label") ?? b.textContent).trim() === "Reveal in Finder",
      )
    : false;

  const mainText = main?.textContent ?? "";
  const hasForbiddenFallback =
    mainText.includes("Workflow unavailable") || mainText.includes("Board unavailable");

  const leakedTextNode = Array.from(doc.querySelectorAll("h1, h2, h3, [role='tab'], button")).find(
    (el) => {
      if (el.closest("[data-timeline-scroll], [data-peek-body], pre, code, textarea")) return false;
      const t = el.textContent.trim();
      return t === "undefined" || t === "NaN" || t.includes("[object Object]");
    },
  );

  const docEl = doc.documentElement;
  const horizontalOverflowPx = Math.max(0, docEl.scrollWidth - docEl.clientWidth);

  const brokenImageSrc =
    Array.from(doc.querySelectorAll("img"))
      .find((img) => {
        if (!img.complete || img.naturalWidth > 0) return false;
        const rect = img.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0;
      })
      ?.getAttribute("src") ?? null;

  return {
    splash,
    booted,
    hasMain: Boolean(main),
    hasReloadErrorBoundary,
    dialogCount: dialogs.length,
    backdrops,
    exitingCount,
    hasActiveModal: Boolean(topModal),
    modalFocusOk,
    mainBlocked,
    timelineHost: timelineHost === undefined ? "ABSENT" : timelineHost,
    composerHost: composerHost === undefined ? "ABSENT" : composerHost,
    rightAsideVisible,
    rightAsideHost,
    rightAsideHasFinder,
    hasForbiddenFallback,
    leakedText: leakedTextNode ? leakedTextNode.textContent.trim().slice(0, 80) : null,
    horizontalOverflowPx,
    brokenImageSrc,
    viewportWidth: state.window.innerWidth,
  };
});

export const appBootsCleanly = eventually(() => uiState.current.booted).within(10, "seconds");

export const noErrorBoundary = always(() => !uiState.current.hasReloadErrorBoundary);

export const mainStaysMountedAfterBoot = always(
  now(() => uiState.current.booted).implies(
    always(
      now(() => !uiState.current.splash && !uiState.current.hasMain).implies(
        eventually(() => uiState.current.splash || uiState.current.hasMain).within(2, "seconds"),
      ),
    ),
  ),
);

export const noStuckInertMain = always(
  now(
    () =>
      uiState.current.booted && uiState.current.dialogCount === 0 && uiState.current.mainBlocked,
  ).implies(
    eventually(() => uiState.current.dialogCount > 0 || !uiState.current.mainBlocked).within(
      2,
      "seconds",
    ),
  ),
);

export const noOrphanedBackdrop = always(
  now(
    () =>
      uiState.current.booted && uiState.current.dialogCount === 0 && uiState.current.backdrops > 0,
  ).implies(
    eventually(() => uiState.current.dialogCount > 0 || uiState.current.backdrops === 0).within(
      2,
      "seconds",
    ),
  ),
);

export const modalFocusContained = always(
  now(() => uiState.current.hasActiveModal && !uiState.current.modalFocusOk).implies(
    eventually(() => !uiState.current.hasActiveModal || uiState.current.modalFocusOk).within(
      2,
      "seconds",
    ),
  ),
);

export const exitingOverlaysDetach = always(
  now(() => uiState.current.exitingCount > 0).implies(
    eventually(() => uiState.current.exitingCount === 0).within(3, "seconds"),
  ),
);

export const threadSurfacesDeclareHostId = always(
  now(() => uiState.current.booted).implies(
    () => uiState.current.timelineHost !== null && uiState.current.composerHost !== null,
  ),
);

export const composerMatchesTimelineHost = always(
  now(
    () =>
      uiState.current.booted &&
      uiState.current.timelineHost !== "ABSENT" &&
      uiState.current.composerHost !== "ABSENT",
  ).implies(() => uiState.current.timelineHost === uiState.current.composerHost),
);

export const rightSidebarMatchesTimelineHost = always(
  now(
    () =>
      uiState.current.booted &&
      uiState.current.timelineHost !== "ABSENT" &&
      uiState.current.rightAsideVisible &&
      uiState.current.rightAsideHost !== null,
  ).implies(() => uiState.current.rightAsideHost === uiState.current.timelineHost),
);

export const noLocalFinderActionOnRemoteHost = always(
  now(
    () =>
      uiState.current.booted &&
      uiState.current.timelineHost !== "ABSENT" &&
      uiState.current.timelineHost !== null &&
      uiState.current.timelineHost !== "" &&
      uiState.current.rightAsideVisible,
  ).implies(() => !uiState.current.rightAsideHasFinder),
);

export const noBrokenFallbackBanners = always(
  now(() => uiState.current.booted).implies(() => !uiState.current.hasForbiddenFallback),
);

export const noLeakedUiText = always(
  now(() => uiState.current.booted).implies(() => uiState.current.leakedText === null),
);

export const noDocumentHorizontalOverflow = always(
  now(() => uiState.current.booted).implies(() => uiState.current.horizontalOverflowPx <= 1),
);

export const noBrokenImages = always(
  now(() => uiState.current.booted && uiState.current.brokenImageSrc !== null).implies(
    eventually(() => uiState.current.brokenImageSrc === null).within(2, "seconds"),
  ),
);
