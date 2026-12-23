import path from "node:path";
import { stateDirOf } from "../server/layout.ts";
import { syncApp } from "../server/up.ts";

const stateDir = stateDirOf(process.env);
await syncApp(process.argv[2], path.join(stateDir, "app"), stateDir);
