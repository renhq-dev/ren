export const NATIVE_WINDOW_ACTIVE = "data-native-window-active";

interface WindowFocusState {
  native: boolean;
  hasFocus: boolean;
  activeTag: string | undefined;
}

export function nextWindowActive(event: "focus" | "blur", state: WindowFocusState): boolean | null {
  if (state.native) return null;
  if (event === "focus") return true;
  if (state.hasFocus || state.activeTag === "IFRAME") return null;
  return false;
}

type FocusTarget = Pick<
  Window,
  "addEventListener" | "removeEventListener" | "setTimeout" | "clearTimeout"
>;

export function bindWindowActive(
  doc: Pick<Document, "documentElement" | "hasFocus" | "activeElement">,
  win: FocusTarget,
): () => void {
  const root = doc.documentElement;
  root.dataset.windowActive ??= "true";
  const apply = (event: "focus" | "blur") => {
    const next = nextWindowActive(event, {
      native: root.hasAttribute(NATIVE_WINDOW_ACTIVE),
      hasFocus: doc.hasFocus(),
      activeTag: doc.activeElement?.tagName,
    });
    if (next !== null) root.dataset.windowActive = String(next);
  };
  let pending = 0;
  const onFocus = () => {
    win.clearTimeout(pending);
    apply("focus");
  };
  const onBlur = () => {
    win.clearTimeout(pending);
    pending = win.setTimeout(() => apply("blur"), 0);
  };
  win.addEventListener("focus", onFocus);
  win.addEventListener("blur", onBlur);
  return () => {
    win.clearTimeout(pending);
    win.removeEventListener("focus", onFocus);
    win.removeEventListener("blur", onBlur);
  };
}
