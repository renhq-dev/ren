import type { JSX } from "@solidjs/web";
import { children, createUniqueId, Show } from "solid-js";
import { hoverGlideRef } from "../../lib/motion/hoverGlide";
import { Keyed } from "../../lib/keyed";
import type { GitViewItem, GitViewKey } from "../../lib/git/locationDiff";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { selectionSnapRef } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { resolveTabKey } from "../../lib/interaction/tabs";
import { BaseButton } from "../ui/BaseButton";
import split from "../ui/SplitDialog.module.css";
import { GitRailHeader } from "./BranchPill";
import styles from "./GitView.module.css";

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]);

function GitNav(
  props: Pick<GitFrameProps, "items" | "value" | "onSelect"> & {
    tabId: (key: GitViewKey) => string;
    panelId: string;
  },
) {
  let navEl: HTMLDivElement | undefined;

  const onKeyDown = (e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      isImeKeyEvent(e) ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      !NAV_KEYS.has(e.key)
    ) {
      return;
    }
    const items = props.items;
    const current = items.findIndex((item) => item.id === props.value);
    const next = resolveTabKey(
      e.key,
      items.map(() => true),
      current,
      "radiogroup",
    );
    if (next === null) return;
    const nextItem = items[next];
    if (!nextItem) return;
    e.preventDefault();
    const key = nextItem.id;
    props.onSelect(key);
    navEl?.querySelector<HTMLElement>(`[data-git-view="${key}"]`)?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={[
        (el) => {
          navEl = el;
        },
        hoverGlideRef({ rows: `.${split.railRow}` }),
      ]}
      class={`${split.railNav} ${styles.nav}`}
      role="tablist"
      aria-orientation="vertical"
      aria-label={t("git.dialog.tabsLabel")}
      onKeyDown={onKeyDown}
    >
      <Keyed each={props.items} by={(item) => item.id}>
        {(item) => {
          const active = () => item().id === props.value;
          return (
            <BaseButton
              ref={selectionSnapRef(active)}
              role="tab"
              id={props.tabId(item().id)}
              aria-controls={active() ? props.panelId : undefined}
              class={[
                split.railRow,
                split.railRowActive ? { [split.railRowActive]: active() } : undefined,
              ]}
              aria-selected={active() ? "true" : "false"}
              tabindex={active() ? 0 : -1}
              data-git-view={item().id}
              aria-label={
                item().count
                  ? t("git.nav.tabCountAria", {
                      label: item().label,
                      count: item().countLabel ?? item().count ?? "",
                    })
                  : undefined
              }
              data-tooltip={item().tooltip ?? item().label}
              data-tooltip-overflow={item().tooltip ? undefined : "true"}
              onClick={() => props.onSelect(item().id)}
            >
              <span class={styles.navLabel} translate={item().noTranslate ? "no" : undefined}>
                {item().label}
              </span>
              <Show when={item().count}>
                {(count) => <span class={styles.navCount}>{count()}</span>}
              </Show>
            </BaseButton>
          );
        }}
      </Keyed>
    </div>
  );
}

interface GitFrameProps {
  isMobile: boolean;
  branch: string | null;
  items: readonly GitViewItem[];
  value: GitViewKey;
  railHidden: boolean;
  stageHidden: boolean;
  header: JSX.Element;
  rail: JSX.Element;
  railRef?: (el: HTMLDivElement | undefined) => void;
  railHeaderAction?: JSX.Element;
  onRailPointerEnter?: (e: PointerEvent) => void;
  onRailPointerLeave?: () => void;
  onRailFocusIn?: () => void;
  onRailFocusOut?: (e: FocusEvent) => void;
  stage: JSX.Element;
  stageRef: (el: HTMLElement) => void;
  onSelect: (key: GitViewKey) => void;
}

export function GitFrame(props: GitFrameProps) {
  const uid = createUniqueId();
  const tabId = (key: GitViewKey) => `${uid}-tab-${key}`;
  const panelId = `${uid}-panel`;
  const rail = children(() => props.rail);
  const stage = children(() => props.stage);
  const bindStage = (el: HTMLElement) => props.stageRef(el);
  let railHeaderEl: HTMLDivElement | undefined;
  let railColEl: HTMLDivElement | undefined;
  let railBodyEl: HTMLDivElement | undefined;

  const isInsideDesktopRailZone = (node: EventTarget | null) =>
    node instanceof Node && Boolean(railColEl?.contains(node) || railHeaderEl?.contains(node));
  const isInsideDesktopFocusZone = (node: EventTarget | null) =>
    node instanceof Node && Boolean(railBodyEl?.contains(node) || railHeaderEl?.contains(node));
  const onDesktopPointerLeave = (e: PointerEvent) => {
    if (isInsideDesktopRailZone(e.relatedTarget)) return;
    props.onRailPointerLeave?.();
  };
  const onDesktopFocusOut = (e: FocusEvent) => {
    if (isInsideDesktopFocusZone(e.relatedTarget)) return;
    props.onRailFocusOut?.(e);
  };

  return (
    <Show
      when={!props.isMobile}
      fallback={
        <div class={styles.split}>
          <div
            ref={(el) => {
              railBodyEl = el;
              props.railRef?.(el);
            }}
            class={styles.rail}
            hidden={props.railHidden}
            onPointerOver={(e) => props.onRailPointerEnter?.(e)}
            onPointerEnter={(e) => props.onRailPointerEnter?.(e)}
            onPointerLeave={() => props.onRailPointerLeave?.()}
            onFocusIn={() => props.onRailFocusIn?.()}
            onFocusOut={(e) => {
              const next = e.relatedTarget;
              if (next instanceof Node && railBodyEl?.contains(next)) return;
              props.onRailFocusOut?.(e);
            }}
          >
            {rail()}
          </div>
          <div
            ref={(el) => bindStage(el)}
            class={styles.viewer}
            hidden={props.stageHidden}
            data-git-pane=""
          >
            {stage()}
          </div>
        </div>
      }
    >
      <div class={split.headers}>
        <GitRailHeader
          ref={(el) => {
            railHeaderEl = el;
          }}
          branch={props.branch}
          action={props.railHeaderAction}
          onPointerLeave={onDesktopPointerLeave}
          onFocusOut={onDesktopFocusOut}
        />
        {props.header}
      </div>
      <div class={split.split}>
        <div
          ref={(el) => {
            railColEl = el;
          }}
          class={split.rail}
          onPointerLeave={onDesktopPointerLeave}
        >
          <GitNav
            items={props.items}
            value={props.value}
            tabId={tabId}
            panelId={panelId}
            onSelect={(key) => props.onSelect(key)}
          />
          <div
            ref={(el) => {
              railBodyEl = el;
              props.railRef?.(el);
            }}
            class={styles.railBody}
            onPointerOver={(e) => props.onRailPointerEnter?.(e)}
            onPointerEnter={(e) => props.onRailPointerEnter?.(e)}
            onPointerLeave={onDesktopPointerLeave}
            onFocusIn={() => props.onRailFocusIn?.()}
            onFocusOut={onDesktopFocusOut}
          >
            {rail()}
          </div>
        </div>
        <div class={`${split.pane} ${styles.stageClip}`}>
          <div
            ref={(el) => bindStage(el)}
            id={panelId}
            role="tabpanel"
            aria-labelledby={tabId(props.value)}
            class={styles.stageInner}
            data-git-pane=""
          >
            {stage()}
          </div>
        </div>
      </div>
    </Show>
  );
}
