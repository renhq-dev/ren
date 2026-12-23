import { lazy } from "solid-js";

export const TerminalCanvas = lazy(() =>
  import("./TerminalCanvas").then((mod) => mod.loadTerminalCanvas()),
);

export const preloadTerminalCanvas = TerminalCanvas.preload;
