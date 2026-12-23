type KeyTarget = Pick<EventTarget, "addEventListener">;

function ignoreHeldEnter(target: KeyTarget = window): void {
  const held = new AbortController();
  const options = { capture: true, signal: held.signal };
  target.addEventListener(
    "keydown",
    (e) => {
      const key = e as KeyboardEvent;
      if (key.key !== "Enter") return;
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
      if ((e as KeyboardEvent).key === "Enter") held.abort();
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
  if (activate()) ignoreHeldEnter(target);
}
