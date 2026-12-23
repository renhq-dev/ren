(inset, duration, ease) => {
  const root = document.documentElement;
  const style = root.style;
  style.setProperty("--kb-inset", `${inset}px`);
  style.setProperty("--kb-dur", `${duration}ms`);
  style.setProperty("--kb-ease", ease);
  root.dataset.nativeKeyboard = "true";
  window.dispatchEvent(new CustomEvent("ren-native-keyboard", { detail: { inset, duration } }));
}
