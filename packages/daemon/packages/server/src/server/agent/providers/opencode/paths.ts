import path from "node:path";

import { resolveRenHome } from "../../../ren-home.js";

const OPENCODE_HOME_DIRNAME = "opencode-home";

export function resolveOpenCodeHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveRenHome(env), OPENCODE_HOME_DIRNAME);
}
