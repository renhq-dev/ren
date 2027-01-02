import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isImeComposing,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import {
  rovingTabIndexRef,
  createRovingFocus,
  TOOLBAR_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { readClipboardText } from "../../lib/platform/clipboard";
import { scrollFadeRef, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import type { KeybarState } from "../../lib/terminals/terminalKeybar";
import { pasteKeyAction } from "../../lib/terminals/terminalPaste";
import type { TerminalKey } from "../../lib/terminals/terminalProtocol";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import form from "../ui/FormControls.module.css";
import styles from "./TerminalDialog.module.css";

interface TerminalKeybarProps {
  state: KeybarState;
  disabled: boolean;
  onKey: (key: TerminalKey) => void;
  onPaste: (text: string) => void;
  onDone: () => void;
}

type KeycapDef =
  | {
      readonly key: TerminalKey;
      readonly labelKey: "terminals.keybar.esc" | "terminals.keybar.tab";
    }
  | {
      readonly key: TerminalKey;
      readonly glyph: string;
      readonly nameKey:
        | "terminals.keybar.upAria"
        | "terminals.keybar.downAria"
        | "terminals.keybar.leftAria"
        | "terminals.keybar.rightAria"
        | "terminals.keybar.interruptAria";
    };

const LEADING_KEYS: readonly KeycapDef[] = [
  { key: "escape", labelKey: "terminals.keybar.esc" },
  { key: "tab", labelKey: "terminals.keybar.tab" },
];

const TRAILING_KEYS: readonly KeycapDef[] = [
  { key: "up", glyph: "↑", nameKey: "terminals.keybar.upAria" },
  { key: "down", glyph: "↓", nameKey: "terminals.keybar.downAria" },
  { key: "left", glyph: "←", nameKey: "terminals.keybar.leftAria" },
  { key: "right", glyph: "→", nameKey: "terminals.keybar.rightAria" },
  { key: "interrupt", glyph: "^C", nameKey: "terminals.keybar.interruptAria" },
];

export function TerminalKeybar(props: TerminalKeybarProps) {
  let openedHere = false;
  const moveInToolbar = createRovingFocus({
    items: TOOLBAR_ITEMS,
    axis: "horizontal",
    typeahead: false,
    reveal: true,
  });

  const openPaste = () => {
    openedHere = true;
    const opened = props.state.openPaste();
    void readClipboardText().then((text) => {
      if (text !== null) props.state.prefillPaste(opened, text);
    });
  };

  const keyName = (item: KeycapDef) => ("nameKey" in item ? t(item.nameKey) : undefined);
  const keyLabel = (item: KeycapDef) => ("labelKey" in item ? t(item.labelKey) : item.glyph);
  const keys = (group: readonly KeycapDef[]) => (
    <For keyed={(item) => item.key} each={group}>
      {(item) => (
        <BaseButton
          class={styles.key}
          disabled={props.disabled}
          aria-label={keyName(item())}
          onClick={() => props.onKey(item().key)}
        >
          {keyLabel(item())}
        </BaseButton>
      )}
    </For>
  );

  return (
    <Show
      when={props.state.draft()}
      fallback={
        <div
          ref={[
            rovingTabIndexRef({ items: TOOLBAR_ITEMS }),
            scrollFadeRef({ axis: "x", size: SCROLL_FADE_SM }),
          ]}
          class={styles.keybar}
          role="toolbar"
          aria-label={t("terminals.keybar.toolbarAria")}
          onKeyDown={moveInToolbar}
          onMouseDown={(e) => e.preventDefault()}
        >
          {keys(LEADING_KEYS)}
          <BaseButton
            class={styles.key}
            disabled={props.disabled}
            aria-pressed={props.state.ctrl() ? "true" : "false"}
            onClick={() => props.state.toggleCtrl()}
          >
            {t("terminals.keybar.ctrl")}
          </BaseButton>
          {keys(TRAILING_KEYS)}
          <BaseButton
            class={styles.key}
            disabled={props.disabled}
            onKeyDown={(e) => {
              blockRepeatedEnter(e);
            }}
            onClick={(e) => {
              if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
              openPaste();
            }}
          >
            {t("terminals.keybar.paste")}
          </BaseButton>
        </div>
      }
    >
      {(current) => (
        <PasteField
          text={current().text}
          disabled={props.disabled}
          autofocus={openedHere}
          onInput={(text) => props.state.editPaste(text)}
          onInsert={(text) => {
            props.onPaste(text);
            props.state.closePaste();
            props.onDone();
          }}
          onClose={() => {
            props.state.closePaste();
            props.onDone();
          }}
        />
      )}
    </Show>
  );
}

interface PasteFieldProps {
  text: string;
  disabled: boolean;
  autofocus: boolean;
  onInput: (text: string) => void;
  onInsert: (text: string) => void;
  onClose: () => void;
}

function PasteField(props: PasteFieldProps) {
  let fieldEl: HTMLTextAreaElement | undefined;
  const [composing, setComposing] = createSignal<string | null>(null);
  onSettled(() => {
    if (props.autofocus) fieldEl?.focus();
  });

  const insert = (byKeyboard = false) => {
    if (!props.text || props.disabled) return;
    if (byKeyboard) ignoreHeldKey("Enter");
    props.onInsert(props.text);
  };

  return (
    <div
      class={`${styles.keybar} ${styles.pasteBar}`}
      ref={(el) =>
        el.addEventListener("keydown", (e) => {
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            e.target === fieldEl &&
            e.repeat &&
            !isImeComposing(e)
          ) {
            e.preventDefault();
            return;
          }
          const action = pasteKeyAction(e, e.target === fieldEl);
          if (!action) return;
          e.preventDefault();
          if (action === "insert") {
            insert(true);
            return;
          }
          e.stopPropagation();
          props.onClose();
        })
      }
    >
      <div class={styles.pasteFieldWrap}>
        <div
          class={`${styles.pasteFieldMetrics} ${styles.pasteSizer}`}
          data-paste-sizer=""
          aria-hidden="true"
        >
          {composing() ?? props.text}
        </div>
        <textarea
          ref={(el) => {
            fieldEl = el;
          }}
          name="terminal-paste"
          class={`${form.input} ${styles.pasteFieldMetrics} ${styles.pasteField}`}
          rows={1}
          value={props.text}
          placeholder={t("terminals.keybar.pastePlaceholder")}
          aria-label={t("terminals.keybar.pasteInputAria")}
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="send"
          onCompositionStart={(e) => setComposing(e.currentTarget.value)}
          onCompositionUpdate={(e) => setComposing(e.currentTarget.value)}
          onCompositionEnd={() => setComposing(null)}
          onInput={(e) => {
            if (isImeComposing(e)) setComposing(e.currentTarget.value);
            else if (composing() !== null) setComposing(null);
            props.onInput(e.currentTarget.value);
          }}
        />
      </div>
      <Button
        variant="secondary"
        class={styles.pasteBtn}
        onMouseDown={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          blockRepeatedEnter(e);
        }}
        onClick={(e) => {
          if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
          props.onClose();
        }}
      >
        {t("common.actions.cancel")}
      </Button>
      <Button
        variant="primary"
        class={styles.pasteBtn}
        disabled={!props.text || props.disabled}
        onMouseDown={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          blockRepeatedEnter(e);
        }}
        onClick={(e) => insert(isKeyboardActivation(e))}
      >
        {t("terminals.keybar.insert")}
      </Button>
    </div>
  );
}
