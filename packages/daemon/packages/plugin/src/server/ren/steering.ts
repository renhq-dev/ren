import type { ContentBlock } from "@agentclientprotocol/sdk";

export interface AcceptedPrompt {
  prompt: ContentBlock[];
  clientMessageId: string;
  text: string;
}

export function nextSteer(
  active: {
    waitingSteers: AcceptedPrompt[];
    compactSteer?: string;
    deferred: unknown;
    wirePromptsInFlight: number;
  },
  isCompaction?: (text: string) => boolean,
): AcceptedPrompt | undefined {
  const next = active.waitingSteers.at(0);
  if (!next || active.compactSteer !== undefined) return undefined;
  if (isCompaction?.(next.text)) {
    if (active.deferred && active.wirePromptsInFlight > 0) return undefined;
    active.compactSteer = next.clientMessageId;
  }
  return active.waitingSteers.shift();
}
