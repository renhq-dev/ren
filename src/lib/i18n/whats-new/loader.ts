import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import {
  parseReleaseDate,
  RELEASE_DATE_FORMAT_OPTIONS,
  type LocalizedReleaseNotes,
  type ReleaseMetadata,
} from "../../platform/changelog.ts";
import { ENABLED_LOCALES, PSEUDO_LOCALE, type Locale, type RuntimeLocale } from "../locales.ts";
import { i18n, i18nStatus, initI18n } from "../runtime.ts";
import { PSEUDO_WHATS_NEW_LOADER, WHATS_NEW_LOADERS, type LazyWhatsNewModule } from "./loaders.ts";

type WhatsNewModuleLoader = (locale: RuntimeLocale) => Promise<LazyWhatsNewModule>;

export type { LazyWhatsNewModule };

export interface WhatsNewLoaderOptions {
  readonly loadModule?: WhatsNewModuleLoader;
  readonly enabledLocales?: readonly Locale[];
}

export interface WhatsNewLoader {
  readonly getCached: (
    meta: ReleaseMetadata,
    locale: RuntimeLocale,
  ) => LocalizedReleaseNotes | null;
  readonly load: (meta: ReleaseMetadata, locale: RuntimeLocale) => Promise<LocalizedReleaseNotes>;
  readonly clear: () => void;
}

export type WhatsNewViewState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly notes: LocalizedReleaseNotes }
  | { readonly kind: "error" };

export interface WhatsNewStateOptions {
  readonly open: Accessor<boolean>;
  readonly meta: Accessor<ReleaseMetadata | null>;
  readonly locale?: Accessor<RuntimeLocale>;
  readonly loader?: Accessor<WhatsNewLoader | undefined> | WhatsNewLoader;
  readonly readyToNotify?: Accessor<boolean>;
  readonly onDisplayed?: () => void;
}

export interface WhatsNewState {
  readonly state: Accessor<WhatsNewViewState>;
  readonly retry: () => void;
}

function defaultWhatsNewModuleLoader(locale: RuntimeLocale): Promise<LazyWhatsNewModule> {
  if (locale === PSEUDO_LOCALE) return PSEUDO_WHATS_NEW_LOADER();
  return WHATS_NEW_LOADERS[locale]();
}

function cacheKey(meta: ReleaseMetadata, locale: RuntimeLocale): string {
  return [meta.version, meta.sourceDigest, locale].join("\0");
}

function matchesMeta(
  notes: LocalizedReleaseNotes | null,
  meta: ReleaseMetadata,
): notes is LocalizedReleaseNotes {
  return (
    notes !== null && notes.version === meta.version && notes.sourceDigest === meta.sourceDigest
  );
}

export function createWhatsNewLoader(options: WhatsNewLoaderOptions = {}): WhatsNewLoader {
  const loadModule = options.loadModule ?? defaultWhatsNewModuleLoader;
  const enabledLocales = options.enabledLocales ?? ENABLED_LOCALES;
  const resolved = new Map<string, LocalizedReleaseNotes>();
  const inflight = new Map<string, Promise<LocalizedReleaseNotes>>();

  const getCached = (meta: ReleaseMetadata, locale: RuntimeLocale): LocalizedReleaseNotes | null =>
    resolved.get(cacheKey(meta, locale)) ?? null;

  const load = (meta: ReleaseMetadata, locale: RuntimeLocale): Promise<LocalizedReleaseNotes> => {
    const key = cacheKey(meta, locale);
    const cached = resolved.get(key);
    if (cached) return Promise.resolve(cached);

    const existing = inflight.get(key);
    if (existing) return existing;

    const canFallbackToEnglish =
      locale !== "en" && (locale === PSEUDO_LOCALE || !enabledLocales.includes(locale));

    const task = (async () => {
      try {
        const mod = await loadModule(locale);
        if (matchesMeta(mod.notes, meta)) {
          resolved.set(key, mod.notes);
          return mod.notes;
        }
        if (locale !== "en") {
          const fallback = await load(meta, "en");
          resolved.set(key, fallback);
          return fallback;
        }
        throw new Error("whats-new-unavailable");
      } catch (err) {
        if (canFallbackToEnglish) {
          return load(meta, "en");
        }
        throw err;
      }
    })();

    inflight.set(key, task);
    void task.then(
      () => {
        if (inflight.get(key) === task) inflight.delete(key);
      },
      () => {
        if (inflight.get(key) === task) inflight.delete(key);
      },
    );
    return task;
  };

  const clear = () => {
    resolved.clear();
    inflight.clear();
  };

  return { getCached, load, clear };
}

const defaultWhatsNewLoader = createWhatsNewLoader();

export function warmWhatsNew(
  meta: ReleaseMetadata | null,
  locale: RuntimeLocale = i18n().locale,
  loader: WhatsNewLoader = defaultWhatsNewLoader,
): Promise<void> {
  if (!meta) return Promise.resolve();
  if (i18nStatus() === "idle") void initI18n().catch(() => {});
  if (loader.getCached(meta, locale)) return Promise.resolve();
  return loader.load(meta, locale).then(
    () => undefined,
    () => undefined,
  );
}

export function formatWhatsNewDate(iso: string | null | undefined): string | null {
  const date = parseReleaseDate(iso);
  if (!date) return null;
  return i18n().format.date(date, RELEASE_DATE_FORMAT_OPTIONS);
}

export function createDialogInteractivity(
  open: Accessor<boolean>,
  panel: Accessor<HTMLElement | undefined>,
  content: Accessor<HTMLElement | undefined>,
): Accessor<boolean> {
  const [interactive, setInteractive] = createSignal(false);

  const sync = (panelEl: HTMLElement | undefined) => {
    setInteractive(
      Boolean(
        open() && panelEl && panelEl.dataset.catchable !== "true" && !content()?.closest("[inert]"),
      ),
    );
  };

  createEffect(() => {
    const panelEl = panel();
    open();
    sync(panelEl);
    if (!panelEl || typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(() => sync(panelEl));
    observer.observe(panelEl, {
      attributes: true,
      attributeFilter: ["data-catchable", "inert"],
      subtree: true,
    });
    onCleanup(() => observer.disconnect());
  });

  return interactive;
}

export function createWhatsNewState(options: WhatsNewStateOptions): WhatsNewState {
  const readLoader = (): WhatsNewLoader => {
    const raw = options.loader;
    if (typeof raw === "function") return raw() ?? defaultWhatsNewLoader;
    return raw ?? defaultWhatsNewLoader;
  };
  const readLocale = options.locale ?? (() => i18n().locale);
  const [state, setState] = createSignal<WhatsNewViewState>({ kind: "idle" });
  const [attempt, setAttempt] = createSignal(0);

  let requestSeq = 0;
  let notifiedVersion: string | null = null;

  createEffect(() => {
    const isOpen = options.open();
    const currentMeta = options.meta();
    const currentLocale = readLocale();
    const loader = readLoader();
    attempt();

    const seq = ++requestSeq;
    onCleanup(() => {
      requestSeq++;
    });

    if (!isOpen || !currentMeta) {
      notifiedVersion = null;
      setState({ kind: "idle" });
      return;
    }

    if (i18nStatus() === "idle") {
      void initI18n().catch(() => {});
    }

    const cached = loader.getCached(currentMeta, currentLocale);
    if (cached) {
      setState({ kind: "ready", notes: cached });
      return;
    }

    setState({ kind: "loading" });
    void loader.load(currentMeta, currentLocale).then(
      (notes) => {
        if (seq !== requestSeq) return;
        setState({ kind: "ready", notes });
      },
      () => {
        if (seq !== requestSeq) return;
        setState({ kind: "error" });
      },
    );
  });

  createEffect(() => {
    const current = state();
    if (!options.open() || current.kind !== "ready") return;
    if (options.readyToNotify && !options.readyToNotify()) return;
    if (notifiedVersion === current.notes.version) return;
    notifiedVersion = current.notes.version;
    untrack(() => {
      options.onDisplayed?.();
    });
  });

  const retry = () => {
    if (!options.open() || !options.meta()) return;
    setAttempt((n) => n + 1);
  };

  return { state, retry };
}
