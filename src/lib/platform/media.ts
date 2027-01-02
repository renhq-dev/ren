export const MOBILE_BREAKPOINT = 768;
export const PHONE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;
const COARSE_POINTER_QUERY = "(pointer: coarse)";
export const ANY_HOVER_QUERY = "(any-hover: hover)";
const ANY_FINE_POINTER_QUERY = "(any-pointer: fine)";
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
export const REDUCED_TRANSPARENCY_QUERY = "(prefers-reduced-transparency: reduce)";
export const MORE_CONTRAST_QUERY = "(prefers-contrast: more)";
const STANDALONE_DISPLAY_QUERY = "(display-mode: standalone)";
export const FULLSCREEN_DISPLAY_QUERY = "(display-mode: fullscreen)";

type MediaQueryHandle = {
  readonly matches: boolean;
  addEventListener: (type: "change", listener: () => void) => void;
  removeEventListener: (type: "change", listener: () => void) => void;
};

export interface MediaQueryHost {
  matchMedia?: (query: string) => MediaQueryHandle;
}

type StandaloneHost = MediaQueryHost & {
  navigator?: Navigator | { readonly standalone?: unknown };
};

function hasStandaloneFlag(host?: StandaloneHost): boolean {
  const source =
    host ?? (typeof window !== "undefined" && "navigator" in window ? window : globalThis);
  const nav = source.navigator;
  return Boolean(nav && "standalone" in nav && nav.standalone === true);
}

function resolveMatchMedia(host?: MediaQueryHost): ((query: string) => MediaQueryHandle) | null {
  if (host) return typeof host.matchMedia === "function" ? host.matchMedia.bind(host) : null;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia.bind(window);
  }
  if (typeof globalThis.matchMedia === "function") {
    return globalThis.matchMedia.bind(globalThis);
  }
  return null;
}

export function supportsMatchMedia(host?: MediaQueryHost): boolean {
  return resolveMatchMedia(host) !== null;
}

function matchesMediaQuery(query: string, host?: MediaQueryHost): boolean {
  return Boolean(resolveMatchMedia(host)?.(query).matches);
}

export function isCoarsePointer(host?: MediaQueryHost): boolean {
  return matchesMediaQuery(COARSE_POINTER_QUERY, host);
}

export function prefersReducedMotion(host?: MediaQueryHost): boolean {
  return matchesMediaQuery(REDUCED_MOTION_QUERY, host);
}

export function prefersMoreContrast(host?: MediaQueryHost): boolean {
  return matchesMediaQuery(MORE_CONTRAST_QUERY, host);
}

export function hasAnyHover(host?: MediaQueryHost): boolean {
  return matchesMediaQuery(ANY_HOVER_QUERY, host);
}

export function hasFinePointer(host?: MediaQueryHost): boolean {
  return matchesMediaQuery(ANY_FINE_POINTER_QUERY, host);
}

export function isStandaloneDisplay(host?: MediaQueryHost): boolean {
  return matchesMediaQuery(STANDALONE_DISPLAY_QUERY, host);
}

export function isStandaloneApp(host?: StandaloneHost): boolean {
  return (
    isStandaloneDisplay(host) ||
    matchesMediaQuery(FULLSCREEN_DISPLAY_QUERY, host) ||
    hasStandaloneFlag(host)
  );
}

export function isPhoneViewport(host?: MediaQueryHost): boolean {
  return matchesMediaQuery(PHONE_MEDIA_QUERY, host);
}

export function subscribeMediaQuery(
  query: string,
  onChange: (matches: boolean) => void,
  options?: { host?: MediaQueryHost; immediate?: boolean },
): () => void {
  const queryMedia = resolveMatchMedia(options?.host);
  if (!queryMedia) return () => {};
  const mq = queryMedia(query);
  const listener = () => onChange(mq.matches);
  if (options?.immediate) onChange(mq.matches);
  if (typeof mq.addEventListener !== "function") return () => {};
  mq.addEventListener("change", listener);
  return () => {
    if (typeof mq.removeEventListener === "function") mq.removeEventListener("change", listener);
  };
}
