import path from "node:path";
import { stateDirOf } from "../server/layout.ts";
import { syncApp } from "../server/up.ts";

const stateDir = stateDirOf(process.env);
const sourceDir = process.argv[2];
if (!sourceDir) throw new Error("usage: publish-app <sourceDir>");
await syncApp(sourceDir, path.join(stateDir, "app"), stateDir);
