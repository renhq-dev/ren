import { createMemo, createUniqueId, Match, Show, Switch } from "solid-js";
import ListTodo from "@lucide/solid/icons/list-todo";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import Workflow from "@lucide/solid/icons/workflow";
import Zap from "@lucide/solid/icons/zap";
import {
  activeChoiceLabel,
  countActiveOptions,
  isOptionNonDefault,
  resolveOptionValue,
  type OptionValues,
  type HarnessOption,
  type SelectOption,
  type ToggleOption,
} from "../../lib/harnesses/options";
import { bindObserver } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { MENU_ITEM_FIRST, SELECTED_OPTION_FIRST } from "../../lib/interaction/menuKeys";
import {
  ACTION_PENDING_DELAY_MS,
  createDelayedPending,
  PANE_LOADING_DELAY_MS,
} from "../../lib/pending";
import { haptic } from "../../lib/platform/platform";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { Button } from "../ui/Button";
import { ChoiceRow } from "../ui/ChoiceRow";
import rows from "../ui/MenuRows.module.css";
import { PickerList, PickerOption, PickerOptionText } from "../ui/PickerList";
import list from "../ui/PickerList.module.css";
import { DelayedSpinner } from "../ui/States";
import { Switch as Toggle } from "../ui/Switch";
import { Tabs } from "../ui/Tabs";
import { ComposerPopover } from "./Picker";
import picker from "./Picker.module.css";
import styles from "./OptionsPicker.module.css";

const MAX_SEGMENTS = 3;

interface OptionsPickerProps {
  options: readonly HarnessOption[];
  values: OptionValues | null;
  defaults: OptionValues | null;
  onChange: (patch: OptionValues) => void;
  pending: boolean;
  applying: readonly string[];
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface OptionRowProps<T extends HarnessOption> {
  option: T;
  value: boolean | string | null;
  active: boolean;
  onPick: (value: boolean | string) => void;
}

const OPTION_ICONS = new Set(["zap", "workflow", "list-todo"]);

const hasOptionIcon = (option: HarnessOption) => OPTION_ICONS.has(option.icon?.toLowerCase() ?? "");

function OptionIcon(props: {
  icon?: string | undefined;
  size: number;
  class?: string | undefined;
}) {
  return (
    <Switch>
      <Match when={props.icon?.toLowerCase() === "zap"}>
        <Zap size={props.size} strokeWidth={1.85} class={props.class ?? ""} />
      </Match>
      <Match when={props.icon?.toLowerCase() === "workflow"}>
        <Workflow size={props.size} strokeWidth={1.85} class={props.class ?? ""} />
      </Match>
      <Match when={props.icon?.toLowerCase() === "list-todo"}>
        <ListTodo size={props.size} strokeWidth={1.85} class={props.class ?? ""} />
      </Match>
    </Switch>
  );
}

function OptionTitle(props: { option: HarnessOption; active: boolean; id?: string }) {
  return (
    <span class={styles.title}>
      <OptionIcon
        icon={props.option.icon}
        size={14}
        class={props.active ? styles.iconActive : styles.icon}
      />
      <span id={props.id} class={styles.label}>
        {props.option.label}
      </span>
    </span>
  );
}

function ToggleRow(props: OptionRowProps<ToggleOption>) {
  const descId = createUniqueId();
  const tooltip = () => {
    const tip = props.option.tooltip?.trim();
    if (!tip) return undefined;
    if (tip === props.option.description?.trim() || tip === props.option.label.trim()) {
      return undefined;
    }
    return tip;
  };
  return (
    <label class={`${rows.row} ${styles.toggle}`}>
      <span class={styles.text}>
        <OptionTitle option={props.option} active={props.active} />
        <Show when={props.option.description}>
          <span id={descId} class={styles.desc}>
            {props.option.description}
          </span>
        </Show>
      </span>
      <Toggle
        checked={props.value === true}
        aria-label={props.option.label}
        aria-describedby={props.option.description ? descId : undefined}
        data-tooltip={tooltip()}
        onChange={(checked) => props.onPick(checked)}
      />
    </label>
  );
}

function SelectRow(props: OptionRowProps<SelectOption>) {
  const labelId = createUniqueId();
  const descId = createUniqueId();
  const groupName = createUniqueId();
  const segmented = () => props.option.choices.length <= MAX_SEGMENTS;
  const segments = createMemo(() => {
    const optionDesc = props.option.description?.trim();
    return props.option.choices.map((choice) => {
      const desc = choice.description?.trim();
      return {
        id: choice.value,
        label: choice.label,
        tooltip: desc && desc !== choice.label.trim() && desc !== optionDesc ? desc : undefined,
      };
    });
  });
  const pick = (value: string) => {
    if (value !== props.value) props.onPick(value);
  };

  return (
    <div class={styles.select}>
      <div class={styles.selectHead}>
        <OptionTitle option={props.option} active={props.active} id={labelId} />
        <Show when={props.option.description}>
          <span id={descId} class={styles.desc}>
            {props.option.description}
          </span>
        </Show>
      </div>
      <Show
        when={segmented()}
        fallback={
          <div
            role="radiogroup"
            aria-labelledby={labelId}
            aria-describedby={props.option.description ? descId : undefined}
            class={styles.choices}
          >
            <Keyed each={props.option.choices} by={(choice) => choice.value}>
              {(choice) => (
                <ChoiceRow
                  type="radio"
                  name={groupName}
                  checked={choice().value === props.value}
                  label={choice().label}
                  description={choice().description}
                  onChange={() => pick(choice().value)}
                />
              )}
            </Keyed>
          </div>
        }
      >
        <Tabs
          variant="rail"
          stretch
          class={styles.rail}
          aria-labelledby={labelId}
          aria-describedby={props.option.description ? descId : undefined}
          items={segments()}
          value={typeof props.value === "string" ? props.value : ""}
          onChange={pick}
        />
      </Show>
    </div>
  );
}

interface OptionButtonsProps extends Omit<OptionsPickerProps, "open" | "onOpenChange"> {
  openKey: string | null;
  onOpenChange: (key: string, open: boolean) => void;
  class?: string;
}

function ToggleButton(props: {
  option: ToggleOption;
  on: boolean;
  disabled: boolean;
  applying: boolean;
  onToggle: () => void;
}) {
  const labeled = () => !hasOptionIcon(props.option);
  return (
    <Button
      type="button"
      variant={props.on ? "secondary" : "ghost"}
      tone={props.on ? "accent" : undefined}
      size="md"
      icon={!labeled()}
      class={`${styles.optionButton} ${labeled() ? styles.optionButtonLabeled : ""}`}
      disabled={props.disabled}
      pending={props.applying}
      onClick={() => {
        haptic("select");
        props.onToggle();
      }}
      aria-pressed={props.on ? "true" : "false"}
      data-labeled={labeled() ? "" : undefined}
      aria-label={props.option.label}
      data-tooltip={props.option.label}
      data-tooltip-detail={
        labeled() ? undefined : props.on ? t("composer.options.on") : t("composer.options.off")
      }
      data-tooltip-overflow={labeled() ? "true" : undefined}
    >
      <Show
        when={!labeled()}
        fallback={<span class={picker.triggerLabel}>{props.option.label}</span>}
      >
        <OptionIcon icon={props.option.icon} size={16} />
      </Show>
    </Button>
  );
}

function SelectButton(props: {
  option: SelectOption;
  values: OptionValues | null;
  defaults: OptionValues | null;
  disabled: boolean;
  applying: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (value: string) => void;
}) {
  const value = () => resolveOptionValue(props.option, props.values, props.defaults);
  const choice = () => activeChoiceLabel(props.option, props.values, props.defaults);
  const current = () => {
    const resolved = value();
    return (
      props.option.choices.find((c) => c.value === resolved)?.label ?? t("composer.options.default")
    );
  };
  const label = () => choice() ?? (hasOptionIcon(props.option) ? null : props.option.label);
  return (
    <ComposerPopover
      popoverName="option"
      variant={choice() ? "secondary" : "ghost"}
      tone={choice() ? "accent" : undefined}
      size="md"
      icon={!label()}
      class={`${styles.optionButton} ${label() ? styles.optionButtonLabeled : ""}`}
      disabled={props.disabled}
      pending={props.applying}
      open={props.open}
      onOpenChange={props.onOpenChange}
      data-labeled={label() ? "" : undefined}
      aria-label={t("composer.options.optionValue", {
        label: props.option.label,
        value: current(),
      })}
      data-tooltip={!label() || choice() ? props.option.label : current()}
      data-tooltip-detail={!label() ? current() : undefined}
      data-tooltip-overflow-text={label() && !choice() ? props.option.label : undefined}
      data-tooltip-overflow-detail={choice() ? current() : undefined}
      initialFocus={SELECTED_OPTION_FIRST}
      instantOpen
      popoverClass={`${picker.popover} ${styles.singlePopover}`}
      popoverRole="dialog"
      popoverLabel={props.option.label}
      trigger={
        <>
          <OptionIcon icon={props.option.icon} size={16} />
          <Show when={label()}>{(text) => <span class={picker.triggerLabel}>{text()}</span>}</Show>
        </>
      }
    >
      <div class={styles.singleHead}>
        <div class={styles.singleTitle}>{props.option.label}</div>
        <Show when={props.option.description}>
          <div class={styles.desc}>{props.option.description}</div>
        </Show>
      </div>
      <PickerList label={props.option.label}>
        <Keyed each={props.option.choices} by={(entry) => entry.value}>
          {(entry) => (
            <PickerOption
              class={entry().description ? list.optionTop : undefined}
              selected={entry().value === value()}
              onPick={() => {
                props.onOpenChange(false);
                if (entry().value !== value()) props.onPick(entry().value);
              }}
            >
              <PickerOptionText label={entry().label} description={entry().description} />
            </PickerOption>
          )}
        </Keyed>
      </PickerList>
    </ComposerPopover>
  );
}

export function OptionButtons(props: OptionButtonsProps) {
  return (
    <div
      class={`${styles.buttons} ${props.class ?? ""}`}
      aria-busy={props.pending ? "true" : undefined}
    >
      <Keyed each={props.options} by={(option) => option.key}>
        {(option) => {
          const pick = (next: boolean | string) => props.onChange({ [option().key]: next });
          const disabled = () => props.disabled || props.pending;
          const applying = createDelayedPending(
            () => props.applying.includes(option().key),
            ACTION_PENDING_DELAY_MS,
          );
          const toggleOption = () => {
            const current = option();
            return current.type === "toggle" ? current : null;
          };
          const selectOption = () => {
            const current = option();
            return current.type === "select" ? current : null;
          };
          return (
            <Switch>
              <Match when={toggleOption()}>
                {(toggle) => (
                  <ToggleButton
                    option={toggle()}
                    on={resolveOptionValue(toggle(), props.values, props.defaults) === true}
                    disabled={disabled()}
                    applying={applying()}
                    onToggle={() =>
                      pick(resolveOptionValue(toggle(), props.values, props.defaults) !== true)
                    }
                  />
                )}
              </Match>
              <Match when={selectOption()}>
                {(select) => (
                  <SelectButton
                    option={select()}
                    values={props.values}
                    defaults={props.defaults}
                    disabled={disabled()}
                    applying={applying()}
                    open={props.openKey === select().key}
                    onOpenChange={(open) => props.onOpenChange(select().key, open)}
                    onPick={pick}
                  />
                )}
              </Match>
            </Switch>
          );
        }}
      </Keyed>
    </div>
  );
}

export function OptionsPicker(props: OptionsPickerProps) {
  const hasHarnessOptions = createMemo(() => props.options.length > 0);
  const activeCount = createMemo(() =>
    countActiveOptions(props.options, props.values, props.defaults),
  );
  const summary = () =>
    activeCount() > 0
      ? t("composer.options.activeCount", { count: activeCount() })
      : t("composer.options.default");
  const slow = createDelayedPending(() => props.pending, PANE_LOADING_DELAY_MS);
  const applyingSlow = createDelayedPending(
    () => props.applying.length > 0,
    ACTION_PENDING_DELAY_MS,
  );

  bindObserver(
    () => props.open && !hasHarnessOptions(),
    () => props.onOpenChange(false),
  );

  return (
    <Show when={hasHarnessOptions()}>
      <ComposerPopover
        popoverName="options"
        variant={activeCount() > 0 ? "secondary" : "ghost"}
        tone={activeCount() > 0 ? "accent" : undefined}
        size="md"
        icon
        class={styles.trigger}
        disabled={props.disabled}
        pending={applyingSlow()}
        open={props.open}
        onOpenChange={props.onOpenChange}
        aria-label={t("composer.options.summaryAria", { summary: summary() })}
        data-tooltip={t("composer.options.title")}
        data-tooltip-detail={summary()}
        initialFocus={MENU_ITEM_FIRST}
        instantOpen
        popoverClass={picker.popover}
        popoverRole="dialog"
        popoverLabel={t("composer.options.title")}
        trigger={<SlidersHorizontal size={16} strokeWidth={1.85} />}
      >
        <div class={list.headingRow}>
          <div class={list.heading}>{t("composer.options.title")}</div>
          <Show when={slow()}>
            <DelayedSpinner size={14} label={t("composer.toolbar.loadingOptions")} shown />
          </Show>
        </div>
        <div
          ref={ownedRef((el) => {
            const fade = attachScrollFade(el);
            const glide = attachHoverGlide(el, { rows: "label:not(:has(:disabled))" });
            return () => {
              glide.stop();
              fade.stop();
            };
          })}
          class={`${list.scroll} ${styles.list} ${slow() ? styles.listSlow : ""}`}
          inert={props.pending}
          aria-busy={props.pending ? "true" : undefined}
        >
          <Keyed each={props.options} by={(option) => option.key}>
            {(option) => {
              const value = () => resolveOptionValue(option(), props.values, props.defaults);
              const active = () => isOptionNonDefault(option(), props.values, props.defaults);
              const pick = (next: boolean | string) => props.onChange({ [option().key]: next });
              const toggleOption = () => {
                const current = option();
                return current.type === "toggle" ? current : null;
              };
              const selectOption = () => {
                const current = option();
                return current.type === "select" ? current : null;
              };
              return (
                <Switch>
                  <Match when={toggleOption()}>
                    {(toggle) => (
                      <ToggleRow
                        option={toggle()}
                        value={value()}
                        active={active()}
                        onPick={pick}
                      />
                    )}
                  </Match>
                  <Match when={selectOption()}>
                    {(select) => (
                      <SelectRow
                        option={select()}
                        value={value()}
                        active={active()}
                        onPick={pick}
                      />
                    )}
                  </Match>
                </Switch>
              );
            }}
          </Keyed>
        </div>
      </ComposerPopover>
    </Show>
  );
}
