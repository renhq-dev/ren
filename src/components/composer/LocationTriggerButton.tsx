import { Show } from "solid-js";
import Plus from "lucide-solid/icons/plus";
import type { describeLocationTrigger } from "../../lib/composer/locationTrigger";
import { t } from "../../lib/i18n/runtime";
import { AccountTag } from "../ui/AccountTag";
import { Button } from "../ui/Button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { LocationKindIcon } from "../ui/LocationKindIcon";
import styles from "./NewThreadLocationBar.module.css";

type LocationTriggerView = ReturnType<typeof describeLocationTrigger>;

interface LocationTriggerButtonProps {
  view: LocationTriggerView;
  open: boolean;
  buttonRef: (el: HTMLButtonElement) => void;
  onPointerDown: (e: PointerEvent) => void;
  onClick: (e: MouseEvent) => void;
}

export function LocationTriggerButton(props: LocationTriggerButtonProps) {
  return (
    <Button
      ref={(el) => props.buttonRef(el)}
      size={props.view.addsProject ? "md" : "sm"}
      variant={
        props.view.addsProject ? (props.view.primaryProjectCue ? "primary" : "secondary") : "ghost"
      }
      class={`${styles.selector} ${styles.target} ${props.view.addsProject ? "" : styles.bareTarget} ${
        props.open ? styles.selectorOpen : ""
      }`}
      data-pill="target"
      data-project-cue={
        props.view.addsProject ? (props.view.primaryProjectCue ? "primary" : "quiet") : undefined
      }
      aria-haspopup="dialog"
      aria-expanded={props.open}
      data-tooltip={
        props.view.addsProject
          ? undefined
          : props.view.triggerHiddenDetail || props.view.fullTriggerLabel
      }
      data-tooltip-overflow-text={
        props.view.addsProject || !props.view.triggerHiddenDetail
          ? undefined
          : props.view.fullTriggerLabel
      }
      data-tooltip-overflow={
        props.view.addsProject || props.view.triggerHiddenDetail ? undefined : "true"
      }
      aria-label={
        props.view.addsProject ? t("composer.location.addProject") : props.view.triggerAria
      }
      onPointerDown={(e) => props.onPointerDown(e)}
      onClick={(e) => props.onClick(e)}
    >
      <Show
        when={props.view.addsProject}
        fallback={
          <>
            <LocationKindIcon kind={props.view.triggerKind} size={13} class={styles.selectorIcon} />
            <span class={styles.selectorLabel}>{props.view.projectPill.label}</span>
            <Show when={props.view.showsLocation}>
              <span class={styles.selectorLocation}>
                <span aria-hidden="true">/</span>
                <span class={styles.selectorLocationLabel}>{props.view.worktreePill.label}</span>
              </span>
            </Show>
            <Show when={props.view.hint}>
              <span
                class={`${styles.selectorHint} ${props.view.projectCue ? styles.selectorCue : ""} ${
                  props.view.unavailable && !props.view.projectCue ? styles.selectorHintDanger : ""
                }`}
              >
                <Show when={props.view.projectCue}>
                  <Plus size={12} strokeWidth={2} aria-hidden="true" />
                </Show>
                {props.view.hint}
              </span>
            </Show>
            <AccountTag label={props.view.triggerHost || null} class={styles.triggerHostTag} />
            <DisclosureChevron down size={12} open={props.open} class={styles.chev} />
          </>
        }
      >
        <Plus size={14} strokeWidth={1.85} class={styles.addProjectIcon ?? ""} aria-hidden="true" />
        <span class={styles.selectorLabel}>{t("composer.location.addProject")}</span>
      </Show>
    </Button>
  );
}
