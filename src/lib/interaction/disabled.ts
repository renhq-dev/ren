export function isDisabled(el: Pick<Element, "matches">): boolean {
  return el.matches(':disabled, [aria-disabled="true"]');
}
