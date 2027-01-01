import { createContext, useContext } from "solid-js";
import type { createShellRuntime } from "./shellRuntime";

export type ShellRuntime = ReturnType<typeof createShellRuntime>;
export const ShellContext = createContext<ShellRuntime | null>(null);

export function useShell() {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("Missing app runtime");
  return shell;
}
