export function isImeKeyEvent(e: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return e.isComposing || e.keyCode === 229;
}

export function blockRepeatedEnter(e: KeyboardEvent): boolean {
  if (e.key !== "Enter" || !e.repeat) return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}
