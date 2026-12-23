import { createSignal } from "solid-js";
import { prefillPasteDraft, type PasteDraft } from "./terminalPaste";

export type KeybarState = ReturnType<typeof createKeybarState>;

export function createKeybarState() {
  const [ctrl, setCtrl] = createSignal(false);
  const [draft, setDraft] = createSignal<PasteDraft | null>(null);

  return {
    ctrl,
    draft,
    toggleCtrl: () => setCtrl((on) => !on),
    disarmCtrl: () => setCtrl(false),
    consumeCtrl: (typed: string) => {
      const controlled = ctrl() && !typed.startsWith("\x1b");
      if (controlled) setCtrl(false);
      return controlled;
    },
    openPaste: () => {
      const opened: PasteDraft = { text: "" };
      setDraft(opened);
      return opened;
    },
    prefillPaste: (opened: PasteDraft, clipboard: string) =>
      setDraft((current) => prefillPasteDraft(current, opened, clipboard)),
    editPaste: (text: string) => setDraft({ text }),
    closePaste: () => setDraft(null),
  };
}
