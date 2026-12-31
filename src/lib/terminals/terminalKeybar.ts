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
      if (typed.startsWith("\x1b")) return false;
      let controlled = false;
      setCtrl((armed) => {
        controlled = armed;
        return false;
      });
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
