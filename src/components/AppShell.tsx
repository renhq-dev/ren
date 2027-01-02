import { Show } from "solid-js";
import { t } from "../lib/i18n/runtime";
import { RIGHT_SIDEBAR_MIN, LEFT_MAX } from "../lib/shell/layout";
import { useShell } from "../lib/shell/shellContext";
import { AppMainStage } from "./AppMainStage";
import {
  focusablesInScope,
  isFocusableTarget,
  queryComposerInput,
} from "../lib/interaction/focusHandoff";
import { LeftSidebar } from "./sidebar/LeftSidebar";
import { PaneResizer } from "./sidebar/PaneResizer";
import { RightSidebarPanel } from "./rightSidebar/RightSidebarPanel";
import { TopChrome } from "./topBar/TopChrome";
import styles from "../App.module.css";

export default function AppShell() {
  const { layout } = useShell();
  const skipToMain = (e: MouseEvent) => {
    e.preventDefault();
    if (layout.isMobile() && layout.mobileLeftSidebarOpen()) {
      layout.closeMobileLeftSidebar({ restoreFocus: false, byKeyboard: true });
    }
    layout.runWhenMainInteractive(() => {
      const main = layout.main();
      if (!main) return;
      const timeline = main.querySelector<HTMLElement>("[data-timeline-scroll]");
      const composer = queryComposerInput(main);
      const target = [timeline, composer, ...focusablesInScope(main), main].find((el) =>
        isFocusableTarget(el),
      );
      target?.focus({ preventScroll: true });
    });
  };

  return (
    <div ref={layout.refs.shell} class={styles.shell}>
      <Show when={layout.draggingPane()}>
        <div class={styles.dragShield} aria-hidden="true" />
      </Show>
      <a href="#main-content" tabindex={0} class={styles.skipLink} onClick={skipToMain}>
        {t("chrome.app.skipToMainContent")}
      </a>
      <Show when={!layout.isMobile()}>
        <TopChrome />
      </Show>
      <div class={styles.titlebarDrag} aria-hidden="true" />
      <Show when={layout.isMobile()}>
        <div
          ref={layout.refs.scrim}
          class={styles.scrim}
          data-state={layout.mobileLeftSidebarOpen() ? "open" : "closed"}
          data-motion={layout.mobileLeftSidebarMotion()}
          aria-hidden={layout.mobileLeftSidebarOpen() ? "false" : "true"}
          onClick={() => layout.setMobileLeftSidebarOpen(false)}
        />
      </Show>

      <LeftSidebar />

      <Show when={layout.leftSidebarResizer()}>
        <PaneResizer
          side="left"
          layout={layout}
          min={layout.leftMin}
          max={LEFT_MAX}
          width={layout.leftSidebarWidth()}
          onResizeBy={layout.resizeLeftBy}
        />
      </Show>

      <AppMainStage />

      <Show when={layout.rightSidebarPresent()}>
        <>
          <Show when={layout.rightSidebarResizer()}>
            <PaneResizer
              side="right"
              layout={layout}
              min={RIGHT_SIDEBAR_MIN}
              max={layout.maxRightSidebarWidth()}
              width={layout.effectiveRightSidebarWidth()}
              onResizeBy={layout.resizeRightSidebarBy}
            />
          </Show>
          <RightSidebarPanel />
        </>
      </Show>
    </div>
  );
}
