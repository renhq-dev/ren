(inset, duration, ease, spring) => {
  const root = document.documentElement;
  if (duration !== undefined) {
    root.style.setProperty("--kb-inset", `${inset}px`);
    root.dataset.nativeKeyboard = "true";
  }
  const detail = duration === undefined ? { liveInset: inset } : { inset, duration, ease, spring };
  window.dispatchEvent(new CustomEvent("ren-native-keyboard", { detail }));
}
