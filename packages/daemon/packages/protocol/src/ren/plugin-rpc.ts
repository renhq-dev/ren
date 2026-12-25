import type { AutoPick } from "./auto-model.js";
import type {
  ApiKeyHarness,
  HarnessKeyChange,
  HarnessKeyMode,
  HarnessKeyView,
} from "./credentials.js";
import type { AppliedOpen, InstructionsChange, InstructionsFile } from "./instructions.js";
import type { WatchView } from "./pr-watch.js";
import type { SidebarSaveResult, SidebarState } from "./sidebar.js";
import type { HostSkills, HostSkillsChange } from "./skills.js";

export type EmptyRpcInput = Record<string, never>;

export interface AutoModelRpcMethods {
  auto: {
    input: EmptyRpcInput;
    output: AutoPick;
  };
}

export interface RenPluginRpcMap {
  "ren-pr-watch": {
    stop: {
      input: { watchId: string; pr?: string };
      output: WatchView | null;
    };
  };
  "ren-auto-model": AutoModelRpcMethods;
  "ren-thread-titles": AutoModelRpcMethods;
  "ren-prompt-predictions": AutoModelRpcMethods;
  "ren-skills": {
    list: {
      input: EmptyRpcInput;
      output: HostSkills;
    };
    read: {
      input: { name: string };
      output: { body: string };
    };
    set: {
      input: { names: readonly string[]; on: boolean; confirmed: readonly string[] };
      output: HostSkillsChange;
    };
  };
  "ren-instructions": {
    get: {
      input: EmptyRpcInput;
      output: InstructionsFile;
    };
    update: {
      input: InstructionsChange;
      output: InstructionsFile;
    };
    applied: {
      input: { threadId: string };
      output: AppliedOpen | null;
    };
  };
  "ren-sidebar": {
    save: {
      input: SidebarState;
      output: SidebarSaveResult;
    };
  };
  "ren-credentials": {
    view: {
      input: { harness: ApiKeyHarness };
      output: HarnessKeyView;
    };
    save: {
      input: { harness: ApiKeyHarness; apiKey: string };
      output: HarnessKeyView;
    };
    remove: {
      input: { harness: ApiKeyHarness };
      output: HarnessKeyChange;
    };
    mode: {
      input: { harness: ApiKeyHarness; mode: HarnessKeyMode };
      output: HarnessKeyChange;
    };
  };
}

export type RenPluginId = keyof RenPluginRpcMap;

export type RenPluginRpcMethod<P extends RenPluginId> = keyof RenPluginRpcMap[P] & string;

export type RenPluginRpcInput<P extends RenPluginId, M extends RenPluginRpcMethod<P>> = (
  P extends unknown
    ? M extends keyof RenPluginRpcMap[P]
      ? (input: RenPluginRpcMap[P][M] extends { input: infer Input } ? Input : never) => void
      : never
    : never
) extends (input: infer Input) => void
  ? Input
  : never;

export type RenPluginRpcOutput<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
> = RenPluginRpcMap[P][M] extends { output: infer Output } ? Output : never;
