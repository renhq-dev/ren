import { homedir } from "node:os";
import { join } from "node:path";

export function renStateDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const explicit = env.REN_STATE_DIR?.trim();
  if (explicit) return explicit;
  const xdg = env.XDG_STATE_HOME?.trim();
  return xdg ? join(xdg, "ren") : join(home, ".local/state/ren");
}
