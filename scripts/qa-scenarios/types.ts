import type { Page } from "playwright-core";
import type { PresetName, SandboxManifest } from "../sandbox/types.ts";

export interface QaViewport {
  width: number;
  height: number;
  deviceScaleFactor: number;
  hasTouch?: boolean;
  isMobile?: boolean;
}

interface QaScenarioContext {
  page: Page;
  outDir: string;
  viewport: QaViewport;
  name: string;
  sandbox: SandboxManifest | null;
}

export interface QaScenario {
  name: string;
  description: string;
  preset: PresetName;
  run: (ctx: QaScenarioContext) => Promise<void>;
}
