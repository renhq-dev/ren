import { createComputed, createMemo, createSignal, on, onCleanup, Show, untrack } from "solid-js";
import { bindDeferredFocus, bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { scheduleAnimationFrame } from "../../lib/platform/clock";
import { t } from "../../lib/i18n/runtime";
import {
  GIT_BRAND,
  gitBack,
  gitDepth,
  gitViewLabel,
  splitFilePath,
  type GitViewKey,
} from "../../lib/git/locationDiff";
import { BaseButton } from "../ui/BaseButton";
import { HostTag } from "../ui/HostTag";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { FileName } from "../ui/FileName";
import { BranchPill, GitRefreshButton } from "./BranchPill";
import { DiffViewButton } from "./gitNav";
import { GitStepper } from "./GitStepper";
import GitView, { type GitNavigation } from "./GitView";
import type { GitWindowProps } from "./GitDialog";
import styles from "./GitDialog.module.css";

function GitPhoneHeader(props: GitWindowProps & { navigation: GitNavigation }) {
  const value = createMemo(() => props.navigation.value());
  const fileCount = createMemo(() => props.navigation.fileCount());
  const index = createMemo(() => props.navigation.index());
  const depth = createMemo(() => gitDepth(props.view, props.isMobile));
  const shortSha = createMemo(() => {
    const sha = props.view.sha;
    return props.navigation.shortSha() ?? sha?.slice(0, 7) ?? GIT_BRAND;
  });
  const title = createMemo(() => {
    if (depth() === 0) return GIT_BRAND;
    if (props.view.tab === "commits" && depth() === 1) return shortSha();
    return props.view.path ? splitFilePath(props.view.path).name : GIT_BRAND;
  });
  const titlePath = createMemo(() =>
    depth() > 0 && !(props.view.tab === "commits" && depth() === 1)
      ? (props.view.path ?? undefined)
      : undefined,
  );
  const trail = createMemo<Crumb[] | undefined>(() => {
    if (depth() === 0) return undefined;
    const root = () => props.onViewChange({ tab: props.view.tab, path: null, sha: null });
    const crumbs: Crumb[] = [
      {
        label: gitViewLabel(value(), props.diff.baseRef()),
        noTranslate: value() === "branch",
        onSelect: root,
      },
    ];
    if (depth() === 2) {
      crumbs.push({
        label: shortSha(),
        noTranslate: true,
        onSelect: () => props.onViewChange(gitBack(props.view, true)),
      });
    }
    return crumbs;
  });
  const stepper = createMemo(() => props.view.path !== null && fileCount() > 1 && index() >= 0);
  bindObserver(
    () =>
      props.view.tab === "changes" &&
      Boolean(props.view.path) &&
      !props.diff.loading() &&
      props.diff.settled() &&
      props.diff.error() === null &&
      index() < 0,
    () => {
      props.onViewChange({ tab: "changes", path: null, sha: null });
    },
  );
  const orderResetKey = createMemo(() => `${value()}:${depth()}:${props.view.sha ?? ""}`);
  let headerEl: HTMLDivElement | undefined;
  let prevStepper = untrack(stepper);
  let focusWasInStepper = false;

  const closeSelector = () => `[aria-label="${CSS.escape(t("git.dialog.close"))}"]`;

  createComputed(() => {
    const next = stepper();
    if (prevStepper && !next) {
      const active = document.activeElement;
      focusWasInStepper = Boolean(
        active && headerEl?.contains(active) && active.closest("[data-git-stepper]"),
      );
    } else if (next) {
      focusWasInStepper = false;
    }
    prevStepper = next;
  });

  bindObserver(
    () => !stepper(),
    () => {
      if (!focusWasInStepper) return;
      focusWasInStepper = false;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      const fallback =
        headerEl?.querySelector<HTMLElement>("[data-crumb-back]") ??
        headerEl?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
        headerEl?.querySelector<HTMLElement>(closeSelector());
      fallback?.focus({ preventScroll: true });
    },
    { defer: true },
  );

  let prevDepth = untrack(depth);
  bindObserver(depth, (next) => {
    const prev = prevDepth;
    prevDepth = next;
    if (next > prev) {
      scheduleAnimationFrame(() =>
        headerEl?.querySelector<HTMLElement>("[data-crumb-back]")?.focus({ preventScroll: true }),
      );
      return;
    }
    if (next === 0 && prev > 0) {
      queueMicrotask(() => {
        const dialog = headerEl?.closest<HTMLElement>('[role="dialog"]');
        const active = document.activeElement;
        if (active && active !== document.body && dialog?.contains(active)) return;
        const fallback =
          headerEl?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
          headerEl?.querySelector<HTMLElement>(closeSelector());
        fallback?.focus({ preventScroll: true });
      });
    }
  });

  const [pathShown, setPathShown] = createKeyedSignal(titlePath, () => false);
  const titleContent = createMemo(() => {
    const path = titlePath();
    if (!path) return undefined;
    return (
      <BaseButton
        class={styles.titlePath}
        translate="no"
        aria-expanded={pathShown()}
        onClick={() => setPathShown((shown) => !shown)}
      >
        <Show when={pathShown()} fallback={<FileName name={title()} />}>
          {path}
        </Show>
      </BaseButton>
    );
  });

  return (
    <DialogHeader<GitViewKey>
      ref={(el) => {
        headerEl = el;
      }}
      title={title()}
      titleContent={titleContent()}
      meta={
        <>
          <Show when={depth() === 0 && props.branch}>
            {(name) => <BranchPill branch={name()} />}
          </Show>
          <HostTag compact label={props.hostLabel} />
        </>
      }
      trail={trail()}
      tabs={props.navigation.items()}
      tab={value()}
      tabsLabel={t("git.dialog.tabsLabel")}
      closeLabel={t("git.dialog.close")}
      class={styles.header}
      action={
        <>
          <Show when={fileCount() > 0}>
            <DiffViewButton
              variant="header"
              multiple={fileCount() > 1 && !props.view.path}
              resetKey={orderResetKey()}
            />
          </Show>
          <Show when={depth() === 0}>
            <GitRefreshButton
              pending={props.navigation.pending()}
              onRefresh={props.navigation.refresh}
              onFocusOut={props.navigation.clearFocusHold}
            />
          </Show>
          <Show when={stepper()}>
            <GitStepper index={index()} total={fileCount()} onStep={props.navigation.step} />
          </Show>
        </>
      }
      onTabChange={props.navigation.select}
      onClose={() => props.onClose()}
    />
  );
}

export default function GitWindow(
  props: GitWindowProps & {
    panel: () => HTMLElement | undefined;
    bodyRef: (el: HTMLDivElement | undefined) => void;
    stageRef: (el: HTMLElement) => void;
  },
) {
  let focused: Element | null = null;
  const [navigation, setNavigation] = createSignal<GitNavigation | null>(null);
  const phone = createMemo(() => (props.isMobile ? navigation() : null));

  createComputed(
    on(
      () => props.isMobile,
      () => {
        focused = document.activeElement;
      },
      { defer: true },
    ),
  );

  bindDeferredFocus(
    () => props.isMobile,
    () => {
      if (!focused || focused.isConnected) return null;
      const label = focused.getAttribute("aria-label");
      const twin = focused.matches('[role="tab"]')
        ? '[role="tab"][aria-selected="true"]'
        : label && `[aria-label="${CSS.escape(label)}"]`;
      return twin ? props.panel()?.querySelector<HTMLElement>(twin) : null;
    },
    { sync: true },
  );

  return (
    <>
      <Show when={phone()} keyed>
        {(nav) => <GitPhoneHeader {...props} navigation={nav} />}
      </Show>
      <div
        ref={(el) => {
          props.bodyRef(el);
          onCleanup(() => props.bodyRef(undefined));
        }}
        class={styles.body}
      >
        <GitView
          {...props}
          view={props.view}
          stageRef={props.stageRef}
          onNavigation={setNavigation}
        />
      </div>
    </>
  );
}
