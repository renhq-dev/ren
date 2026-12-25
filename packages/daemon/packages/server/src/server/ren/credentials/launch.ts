import type { PluginSessionOpenRequest } from "@ren/plugin/server";
import type { AgentLaunchContext } from "../../agent/agent-sdk-types.js";
import { ANTIGRAVITY_API_CLI_DIR, useGeminiForApiKey } from "./antigravity-settings.js";
import { readStoredKey } from "./key-store.js";

export interface CredentialOpen extends Pick<
  PluginSessionOpenRequest,
  "provider" | "reason" | "purpose" | "background" | "internal"
> {
  wrapped: boolean;
}

export interface LaunchCredentials {
  env?: Record<string, string>;
  args?: readonly string[];
  resumeArgs?: readonly string[];
}

export type LaunchCredentialSource = (open: CredentialOpen) => Promise<LaunchCredentials | null>;

const RESUME_ON_OTHER_ACCOUNT = ["--allow-account-switch"];

async function claudeCredentials(open: CredentialOpen): Promise<LaunchCredentials | null> {
  const { mode, key } = await readStoredKey("claude");
  if (mode === "key" && !open.wrapped) {
    return key ? { env: { ANTHROPIC_API_KEY: key }, resumeArgs: RESUME_ON_OTHER_ACCOUNT } : null;
  }
  const reopened = open.reason === "resume" || open.reason === "refresh";
  return reopened ? { resumeArgs: RESUME_ON_OTHER_ACCOUNT } : null;
}

async function antigravityCredentials(open: CredentialOpen): Promise<LaunchCredentials | null> {
  if (open.wrapped) return null;
  const { mode, key } = await readStoredKey("antigravity");
  if (mode !== "key" || !key) return null;
  await useGeminiForApiKey().catch((error) =>
    console.error("[ren-credentials] Couldn't prepare Antigravity's API key settings:", error),
  );
  return { env: { GEMINI_API_KEY: key }, args: ["--cli_dir_name", ANTIGRAVITY_API_CLI_DIR] };
}

export const launchCredentials: LaunchCredentialSource = async (open) => {
  if (open.background || open.internal || open.purpose !== "interactive") return null;
  try {
    if (open.provider === "claude") return await claudeCredentials(open);
    if (open.provider === "antigravity") return await antigravityCredentials(open);
  } catch (error) {
    console.error(`[ren-credentials] Skipped the ${open.provider} API key:`, error);
  }
  return null;
};

export async function addLaunchCredentials(
  source: LaunchCredentialSource | undefined,
  context: AgentLaunchContext,
  provider: string,
  opening: Partial<Omit<CredentialOpen, "provider" | "wrapped">> | undefined,
): Promise<void> {
  const credentials = await source?.({
    provider,
    reason: opening?.reason ?? "resume",
    purpose: opening?.purpose ?? "interactive",
    background: opening?.background === true,
    internal: opening?.internal === true,
    wrapped: context.wrap !== undefined,
  });
  Object.assign(context, {
    args: credentials?.args,
    resumeArgs: credentials?.resumeArgs,
  });
  if (credentials?.env) {
    context.usesSavedKey = true;
    context.env = { ...context.env, ...credentials.env };
  }
}

export function withResumeArgs(args: string[], resumeArgs: readonly string[] = []): string[] {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  if (!options.some((arg) => arg === "--resume" || arg.startsWith("--resume="))) return args;
  const missing = resumeArgs.filter((arg) => !options.includes(arg));
  return [...options, ...missing, ...args.slice(options.length)];
}
