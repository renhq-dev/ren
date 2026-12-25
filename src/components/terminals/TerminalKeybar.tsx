import { For, onMount, Show } from "solid-js";
import {
  attachRovingTabIndex,
  createRovingFocus,
  TOOLBAR_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { readClipboardText } from "../../lib/platform/clipboard";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import type { KeybarState } from "../../lib/terminals/terminalKeybar";
import { pasteKeyAction } from "../../lib/terminals/terminalPaste";
import type { TerminalKey } from "../../lib/terminals/terminalProtocol";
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

const LEADING_KEYS: ReadonlyArray<{ key: TerminalKey; label: string; name?: string }> = [
  { key: "escape", label: "Esc" },
  { key: "tab", label: "Tab" },
];

const TRAILING_KEYS: typeof LEADING_KEYS = [
  { key: "up", label: "↑", name: "Up" },
  { key: "down", label: "↓", name: "Down" },
  { key: "left", label: "←", name: "Left" },
  { key: "right", label: "→", name: "Right" },
  { key: "interrupt", label: "^C", name: "Control C" },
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

  const keys = (group: typeof LEADING_KEYS) => (
    <For each={group}>
      {({ key, label, name }) => (
        <button
          type="button"
          class={styles.key}
          disabled={props.disabled}
          aria-label={name}
          onClick={() => props.onKey(key)}
        >
          {label}
        </button>
      )}
    </For>
  );

  return (
    <Show
      when={props.state.draft()}
      fallback={
        <div
          ref={(el) => {
            attachScrollFade(el, { axis: "x", size: SCROLL_FADE_SM });
            attachRovingTabIndex(el, { items: TOOLBAR_ITEMS });
          }}
          class={styles.keybar}
          role="toolbar"
          aria-label="Terminal keys"
          onKeyDown={moveInToolbar}
          onMouseDown={(e) => e.preventDefault()}
        >
          {keys(LEADING_KEYS)}
          <button
            type="button"
            class={styles.key}
            disabled={props.disabled}
            aria-pressed={props.state.ctrl()}
            onClick={() => props.state.toggleCtrl()}
          >
            Ctrl
          </button>
          {keys(TRAILING_KEYS)}
          <button type="button" class={styles.key} disabled={props.disabled} onClick={openPaste}>
            Paste
          </button>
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
  let fieldEl!: HTMLTextAreaElement;
  onMount(() => {
    if (props.autofocus) fieldEl.focus();
  });

  const insert = () => {
    if (props.text && !props.disabled) props.onInsert(props.text);
  };

  return (
    <div
      class={`${styles.keybar} ${styles.pasteBar}`}
      on:keydown={(e) => {
        const action = pasteKeyAction(e, e.target === fieldEl);
        if (!action) return;
        e.preventDefault();
        if (action === "insert") {
          insert();
          return;
        }
        e.stopPropagation();
        props.onClose();
      }}
    >
      <textarea
        ref={(el) => {
          fieldEl = el;
        }}
        class={`${form.input} ${styles.pasteField}`}
        rows={1}
        value={props.text}
        placeholder="Paste here"
        aria-label="Text to paste"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        onInput={(e) => props.onInput(e.currentTarget.value)}
      />
      <Button
        variant="secondary"
        class={styles.pasteBtn}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => props.onClose()}
      >
        Cancel
      </Button>
      <Button
        variant="primary"
        class={styles.pasteBtn}
        disabled={!props.text || props.disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={insert}
      >
        Insert
      </Button>
    </div>
  );
}
