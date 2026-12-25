type KeyTarget = Pick<EventTarget, "addEventListener">;

export function ignoreHeldKey(
  keyName: string,
  target: KeyTarget | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  if (!target || typeof target.addEventListener !== "function") return;
  const held = new AbortController();
  const options = { capture: true, signal: held.signal };
  target.addEventListener(
    "keydown",
    (e) => {
      const key = e as KeyboardEvent;
      if (key.key !== keyName) return;
      if (!key.repeat) {
        held.abort();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    },
    options,
  );
  target.addEventListener(
    "keyup",
    (e) => {
      if ((e as KeyboardEvent).key === keyName) held.abort();
    },
    options,
  );
}

export function activateOnEnter(
  e: Pick<KeyboardEvent, "repeat">,
  activate: () => boolean,
  target: KeyTarget = window,
): void {
  if (e.repeat) return;
  if (activate()) ignoreHeldKey("Enter", target);
}
