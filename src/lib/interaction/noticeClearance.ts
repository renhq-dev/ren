const targets = new Set<HTMLElement>();
let currentClearance = "";

function applyClearance(el: HTMLElement, value: string): void {
  if (value) el.style.setProperty("--global-notice-clear", value);
  else el.style.removeProperty("--global-notice-clear");
}

export function setGlobalNoticeClearance(next: string): void {
  if (next === currentClearance) return;
  currentClearance = next;
  for (const el of targets) applyClearance(el, next);
}

export function registerGlobalNoticeClearanceTarget(el: HTMLElement): () => void {
  targets.add(el);
  applyClearance(el, currentClearance);
  return () => {
    targets.delete(el);
    el.style.removeProperty("--global-notice-clear");
  };
}
