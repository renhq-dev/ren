import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";

let politeRegion: HTMLSpanElement | null = null;
let announceSeq = 0;
let activeOwner: symbol | null = null;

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

function documentBody(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return (document as { body?: HTMLElement | null }).body ?? null;
}

function ensurePoliteRegion(): { region: HTMLSpanElement; inserted: boolean } | null {
  const body = documentBody();
  if (!body) return null;
  if (!politeRegion) {
    const el = createPoliteRegion();
    body.append(el);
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
  if (documentBody()) ensurePoliteRegion();
  else document.addEventListener("DOMContentLoaded", () => ensurePoliteRegion(), { once: true });
}

function commitPoliteMessage(region: HTMLSpanElement, message: string): void {
  region.textContent = region.textContent === message ? `${message}\u00A0` : message;
}

export function announcePolite(message: string, owner?: symbol): void {
  activeOwner = owner ?? null;
  const seq = ++announceSeq;
  const result = ensurePoliteRegion();
  if (!result) return;
  if (!result.inserted) {
    commitPoliteMessage(result.region, message);
    return;
  }
  queueMicrotask(() => {
    if (seq !== announceSeq || !result.region.isConnected) return;
    commitPoliteMessage(result.region, message);
  });
}

export function politeAnnouncementSeq(): number {
  return announceSeq;
}

export function clearPoliteAnnouncement(owner?: symbol): void {
  if (owner !== undefined && activeOwner !== owner) return;
  announceSeq++;
  activeOwner = null;
  if (politeRegion) politeRegion.textContent = "";
}

export function formatMoveAnnouncement(
  label: string,
  index: number,
  count: number,
  translator: Translator = i18n(),
): string {
  return translator.t("interaction.live.movedPosition", {
    label,
    position: index + 1,
    total: count,
  });
}
