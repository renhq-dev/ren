import { createContext, useContext } from "solid-js";
import { t } from "../i18n/runtime";
import type { createShellRuntime } from "./shellRuntime";

export type ShellRuntime = ReturnType<typeof createShellRuntime>;
export const ShellContext = createContext<ShellRuntime | null>(null);

export function useShell() {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error(t("startup.somethingWentWrong"));
  return shell;
}
