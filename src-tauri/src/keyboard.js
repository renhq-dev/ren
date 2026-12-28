(inset, duration, ease) => {
  window.dispatchEvent(
    new CustomEvent("ren-native-keyboard", { detail: { inset, duration, ease } }),
  );
  const root = document.documentElement;
  root.style.setProperty("--kb-inset", `${inset}px`);
  root.dataset.nativeKeyboard = "true";
}
