let politeRegion: HTMLSpanElement | null = null;
let announceSeq = 0;

function createPoliteRegion(): HTMLSpanElement {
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
  return el;
}

function ensurePoliteRegion(): { region: HTMLSpanElement; inserted: boolean } | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (!politeRegion) {
    const el = createPoliteRegion();
    document.body.append(el);
    politeRegion = el;
    return { region: el, inserted: true };
  }
  if (!politeRegion.isConnected) {
    politeRegion.textContent = "";
    document.body.append(politeRegion);
    return { region: politeRegion, inserted: true };
  }
  return { region: politeRegion, inserted: false };
}

export function primePoliteAnnouncement(): void {
  ensurePoliteRegion();
}

if (typeof document !== "undefined") {
  if (document.body) ensurePoliteRegion();
  else document.addEventListener("DOMContentLoaded", () => ensurePoliteRegion(), { once: true });
}

function commitPoliteMessage(region: HTMLSpanElement, message: string): void {
  region.textContent = region.textContent === message ? `${message}\u00A0` : message;
}

export function announcePolite(message: string): void {
  const result = ensurePoliteRegion();
  if (!result) return;
  const seq = ++announceSeq;
  if (!result.inserted) {
    commitPoliteMessage(result.region, message);
    return;
  }
  queueMicrotask(() => {
    if (seq !== announceSeq || !result.region.isConnected) return;
    commitPoliteMessage(result.region, message);
  });
}

export function formatMoveAnnouncement(label: string, index: number, count: number): string {
  return `${label} moved to position ${index + 1} of ${count}`;
}
