import { expandTilde } from "../../utils/path.js";
import { renBuild, renBuiltAt } from "./build.js";

export function renServerInfo() {
  return { renBuild, renBuiltAt, homeDir: expandTilde("~") };
}
