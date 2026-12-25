export interface ImeKeyEvent {
  isComposing: boolean;
  keyCode?: number;
}

export function isImeComposing(event: ImeKeyEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
