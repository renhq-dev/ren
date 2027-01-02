import { lazy } from "solid-js";
import { ensureI18nNamespaces } from "../../lib/i18n/runtime";

export const TerminalCanvas = lazy(async () => {
  const [mod] = await Promise.all([
    import("./TerminalCanvas").then((m) => m.loadTerminalCanvas()),
    ensureI18nNamespaces(["terminals"]),
  ]);
  return mod;
});

export const preloadTerminalCanvas = TerminalCanvas.preload;
