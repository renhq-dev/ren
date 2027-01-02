(inset, duration, ease, spring) => {
  const root = document.documentElement;
  const target = document.body || root;
  if (duration !== undefined) {
    if (target !== root && root.style.getPropertyValue("--kb-inset")) {
      root.style.removeProperty("--kb-inset");
    }
    target.style.setProperty("--kb-inset", `${inset}px`);
    if (root.dataset.nativeKeyboard !== "true") root.dataset.nativeKeyboard = "true";
  }
  const detail = duration === undefined ? { liveInset: inset } : { inset, duration, ease, spring };
  window.dispatchEvent(new CustomEvent("ren-native-keyboard", { detail }));
}
