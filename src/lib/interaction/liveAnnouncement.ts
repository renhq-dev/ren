let politeRegion: HTMLSpanElement | null = null;

function ensurePoliteRegion(): HTMLSpanElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (!politeRegion) {
    const el = document.createElement("span");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    el.setAttribute("data-live-announce", "");
    Object.assign(el.style, {
      position: "absolute",
      width: "1px",
      height: "1px",
      padding: "0",
      margin: "-1px",
      overflow: "hidden",
      clipPath: "inset(50%)",
      whiteSpace: "nowrap",
      border: "0",
    });
    document.body.append(el);
    politeRegion = el;
  } else if (!politeRegion.isConnected) {
    document.body.append(politeRegion);
  }
  return politeRegion;
}

export function announcePolite(message: string): void {
  const region = ensurePoliteRegion();
  if (!region) return;
  region.textContent = region.textContent === message ? `${message}\u00A0` : message;
}

export function formatMoveAnnouncement(label: string, index: number, count: number): string {
  return `${label} moved to position ${index + 1} of ${count}`;
}
